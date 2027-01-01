/**
 * 模块：切分执行 manifest 与逐窗进度纯文件测试（CSV 切分可靠性 · 2027-01-02）
 * 职责：验证 manifest 原子读写/损坏识别、逐窗进度标记往返与 staging 确定性路径；不访问数据库、不启动 API、不生成视频。
 * 边界：只使用仓库外的临时计划根；读取/写入均经由 executionState/planStore 的真实函数。
 * 关联：apps/api/src/split/executionState.ts、split/planStore.ts、split/executor.ts、ADR-0021。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  executionManifestPath,
  readExecutionManifest,
  readWindowProgress,
  stagingDirectory,
  windowProgressPath,
  writeExecutionManifest,
  writeWindowProgress,
  type ExecutionManifest,
  type WindowHashes,
} from '../src/split/executionState.ts'
import { ensurePlanDirectory, getPlanRoot } from '../src/split/planStore.ts'

const PLAN_ID = 'sp-20270102010101-abcdef12'
let tempRoot = ''
let previousRoot: string | undefined

const hashes: WindowHashes = { txt: 'a'.repeat(64), clip: 'b'.repeat(64), poster: 'c'.repeat(64) }

function manifest(): ExecutionManifest {
  const now = '2027-01-02T00:00:00.000Z'
  return {
    schemaVersion: 1,
    planId: PLAN_ID,
    planHash: 'f'.repeat(64),
    groupName: 'qiqi_small',
    groupDir: 'D:\\tmp\\out\\qiqi_small',
    stagingDir: 'D:\\tmp\\out.staging-' + PLAN_ID,
    phase: 'staged',
    createdAt: now,
    updatedAt: now,
    windows: [
      {
        winId: 0,
        txtId: 'sp-20270102010101-abcdef12_win_000000',
        txtName: 'win_000000.txt',
        clipName: 'win_000000.mp4',
        posterName: 'win_000000.jpg',
        hashes,
      },
    ],
  }
}

beforeAll(async () => {
  tempRoot = await ensureTempRoot()
  previousRoot = process.env.SPLIT_PLAN_ROOT
  process.env.SPLIT_PLAN_ROOT = tempRoot
});

async function ensureTempRoot(): Promise<string> {
  const { mkdtemp } = await import('node:fs/promises')
  return await mkdtemp(join(tmpdir(), 'nine-axis-split-state-'))
}

afterAll(async () => {
  if (previousRoot === undefined) delete process.env.SPLIT_PLAN_ROOT
  else process.env.SPLIT_PLAN_ROOT = previousRoot
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
});

describe('execution manifest', () => {
  it('写入后可读回，phase/窗口哈希与更新时间被保留', async () => {
    expect(getPlanRoot()).toBe(tempRoot)
    await ensurePlanDirectory(PLAN_ID)
    const input = manifest()
    await writeExecutionManifest(input)
    const read = await readExecutionManifest(PLAN_ID)
    expect(read).toMatchObject({
      planId: PLAN_ID,
      phase: 'staged',
      groupName: 'qiqi_small',
      windows: [{ winId: 0, txtName: 'win_000000.txt', hashes }],
    })
    expect(read?.updatedAt).not.toBe('2027-01-02T00:00:00.000Z')
  })

  it('缺少 manifest 返回 null，损坏 JSON 明确标记 EXECUTION_STATE_INVALID', async () => {
    const missingId = 'sp-20270102010102-abcdef12'
    expect(await readExecutionManifest(missingId)).toBeNull()
    await ensurePlanDirectory(PLAN_ID)
    await writeFile(executionManifestPath(PLAN_ID), '{broken', 'utf8')
    await expect(readExecutionManifest(PLAN_ID)).rejects.toMatchObject({ code: 'EXECUTION_STATE_INVALID' })
    await writeExecutionManifest(manifest())
  })
})

describe('逐窗进度与 staging 路径', () => {
  it('进度标记按 winId 写读，临时目录不依赖输出组内部', async () => {
    const staging = stagingDirectory(join(tempRoot, 'out'), PLAN_ID)
    expect(staging.endsWith(`out.staging-${PLAN_ID}`)).toBe(true)
    await writeWindowProgress(staging, 3, hashes)
    expect(await readWindowProgress(staging, 3)).toEqual(hashes)
    const marker = windowProgressPath(staging, 3)
    const raw = JSON.parse(await readFile(marker, 'utf8')) as { winId: number; txt: string }
    expect(raw).toMatchObject({ winId: 3, txt: hashes.txt })
  })

  it('损坏的进度标记返回 null，由执行器重做该窗口', async () => {
    const staging = stagingDirectory(join(tempRoot, 'out'), PLAN_ID)
    const marker = windowProgressPath(staging, 9)
    await mkdir(join(staging, '.progress'), { recursive: true })
    await writeFile(marker, 'not-json', 'utf8')
    expect(await readWindowProgress(staging, 9)).toBeNull()
  })
})
