/**
 * 模块：启动对账状态机测试（CSV 切分可靠性 · 2027-01-02）
 * 职责：验证启动对账（scanning 标记失败、旧 executing/坏清单保留阻塞）与创建计划生命周期互斥（并发创建只成功一个）；使用临时计划根，不执行会访问业务数据库的分支。
 * 边界：不调用 seedDevAccounts、不写角色/用户/标注；不启动 API。由于模块 import Prisma，本文件仅在后续获得测试批准后由主流程运行。
 * 关联：apps/api/src/split/planRunner.ts、apps/api/test/split-recovery-db.test.ts、ADR-0021。
 */
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executionManifestPath } from '../src/split/executionState.ts'
import { ensurePlanDirectory, readState, removePlanDirectory, writeState } from '../src/split/planStore.ts'
import {
  createSplitPlan,
  isPlanJobActive,
  reconcileInterruptedPlans,
} from '../src/split/planRunner.ts'
import type { PlanState } from '../src/split/types.ts'

let planRoot = ''
let tempRoot = ''
let previousPlanRoot: string | undefined

function planId(): string {
  return `sp-20270102010202-${randomBytes(4).toString('hex')}`
}

function state(id: string, status: PlanState['status']): PlanState {
  const now = '2027-01-02T00:00:00.000Z'
  return {
    schemaVersion: 1,
    planId: id,
    status,
    originalFilename: 'qiqi_small_20261228123022.csv',
    videoDir: 'D:\\tmp\\videos',
    outputDir: 'D:\\tmp\\output',
    petSize: 'small',
    group: { name: 'qiqi_small', pet: 'qiqi', size: 'small' },
    createdBy: 'reconcile-test',
    createdAt: now,
    updatedAt: now,
    progress: { stage: status === 'scanning' ? 'scanning' : 'executing', current: 0, total: 0, message: 'test' },
    error: null,
    result: null,
  }
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-split-reconcile-'))
  planRoot = join(tempRoot, 'plans')
  await mkdir(planRoot, { recursive: true })
  previousPlanRoot = process.env.SPLIT_PLAN_ROOT
  process.env.SPLIT_PLAN_ROOT = planRoot
})

afterAll(async () => {
  if (previousPlanRoot === undefined) delete process.env.SPLIT_PLAN_ROOT
  else process.env.SPLIT_PLAN_ROOT = previousPlanRoot
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('reconcileInterruptedPlans', () => {
  it('scanning 无执行产物标记失败；旧 executing 无 manifest 保持阻塞并提示', async () => {
    const scanningId = planId()
    await ensurePlanDirectory(scanningId)
    await writeState(state(scanningId, 'scanning'))
    const legacyId = planId()
    await ensurePlanDirectory(legacyId)
    await writeState(state(legacyId, 'executing'))

    await reconcileInterruptedPlans()

    const scanning = await readState(scanningId)
    expect(scanning?.status).toBe('failed')
    expect(scanning?.error?.code).toBe('INTERRUPTED')
    const legacy = await readState(legacyId)
    expect(legacy?.status).toBe('executing')
    expect(legacy?.error?.code).toBe('LEGACY_RECOVERY_REQUIRED')
    // 这两个计划都会阻塞后续创建；本用例验证完后移除以隔离下一个用例。
    await removePlanDirectory(scanningId)
    await removePlanDirectory(legacyId)
  })

  it('executing 的执行清单损坏时保持阻塞，不猜测清理或失败', async () => {
    const id = planId()
    await ensurePlanDirectory(id)
    await mkdir(join(planRoot, id), { recursive: true })
    await writeFile(executionManifestPath(id), '{broken', 'utf8')
    await writeState(state(id, 'executing'))

    await reconcileInterruptedPlans()

    const after = await readState(id)
    expect(after?.status).toBe('executing')
    expect(after?.error?.code).toBe('RECOVERY_PENDING')
    await removePlanDirectory(id)
  })

  it('并发创建只入库一个 scanning 计划，另一个得到 SPLIT_BUSY', async () => {
    const videoDir = join(tempRoot, 'videos')
    await mkdir(videoDir, { recursive: true })
    const sourceTempFile = join(tempRoot, 'invalid-source.csv')
    await writeFile(sourceTempFile, 'not-a-valid-event-csv\n', 'utf8')
    const base = {
      sourceTempFile,
      originalFilename: 'qiqi_small_20261228123022.csv',
      videoDir,
      outputDir: join(tempRoot, 'out-concurrency'),
      group: { name: 'qiqi_small', pet: 'qiqi', size: 'small' as const },
      windowSeconds: 2,
      ignoreMismatchedVideos: false,
      createdBy: 'reconcile-test',
    }
    const results = await Promise.allSettled([createSplitPlan(base), createSplitPlan(base)])
    const fulfilled = results.filter((item): item is PromiseFulfilledResult<{ planId: string; status: 'scanning' }> => item.status === 'fulfilled')
    const rejected = results.filter((item): item is PromiseRejectedResult => item.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({ code: 'SPLIT_BUSY' })
    const created = fulfilled[0]!.value

    const deadline = Date.now() + 5_000
    while (isPlanJobActive(created.planId) && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
    }
    expect(isPlanJobActive(created.planId)).toBe(false)
    const finished = await readState(created.planId)
    expect(['failed', 'pending_review']).toContain(finished?.status)
  })
})
