/**
 * 模块：切分执行器恢复集成测试（CSV 切分可靠性 · 2027-01-02）
 * 职责：用真实 PostgreSQL + 本地 ffmpeg 直接调用 executePlan，覆盖正常执行/DB 已提交后重跑不重复、源快照改变安全失败、外来目标不被清理、部分数据库行保留现场并报 RECOVERY_PENDING；不经过 HTTP/登录，不调用 seedDevAccounts。
 * 边界：仅创建临时计划根、临时视频/输出与可识别 txtId 的 data_video/data_pose 行，测试后按 txtId 清理并删除本次执行新建的空 pose_cluster；不改 role/user/annotation_result；需先应用最新迁移。运行需用户确认，不在无确认时执行。
 * 关联：src/split/executor.ts、executionState.ts、planStore.ts、groups.ts、ADR-0021、ADR-0032。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { resolveFfmpeg } from '../src/media/ffmpegTools.ts'
import { readExecutionManifest } from '../src/split/executionState.ts'
import { executePlan } from '../src/split/executor.ts'
import { windowsSha } from '../src/split/groups.ts'
import {
  computePlanHash,
  ensurePlanDirectory,
  sha256File,
  sourceFilePath,
  writePlan,
  writeState,
  writeWindows,
} from '../src/split/planStore.ts'
import { newPlanId } from '../src/split/time.ts'
import {
  type PlanDocument,
  type PlanDocumentWithoutHash,
  type PlanGroupInfo,
  type PlanState,
  type WindowRecord,
} from '../src/split/types.ts'

const GROUP: PlanGroupInfo = { name: 'qiqi_small', pet: 'qiqi', size: 'small' }
const VIDEO_NAME = 'qiqi_small_20261228123022.mp4'
const BASE_MS = Date.UTC(2026, 11, 28, 12, 30, 22)
let tempRoot = ''
let planRoot = ''
let videoDir = ''
let videoPath = ''
let previousPlanRoot: string | undefined
const fixtures: Fixture[] = []

interface Fixture {
  planId: string
  plan: PlanDocument
  windows: WindowRecord[]
  txtIds: string[]
  outputDir: string
  groupDir: string
  stagingDir: string
}

async function cleanupFixture(fixture: Fixture): Promise<void> {
  await prisma.annotationResult.deleteMany({ where: { dataId: { in: fixture.txtIds } } }).catch(() => undefined)
  const poses = await prisma.dataPose.findMany({
    where: { txtId: { in: fixture.txtIds } },
    select: { videoId: true, clusterId: true },
  }).catch(() => [])
  const clusterIds = [...new Set(poses.map((pose) => pose.clusterId).filter((id): id is string => id !== null))]
  await prisma.dataPose.deleteMany({ where: { txtId: { in: fixture.txtIds } } }).catch(() => undefined)
  if (poses.length > 0) await prisma.dataVideo.deleteMany({ where: { videoId: { in: poses.map((pose) => pose.videoId) } } }).catch(() => undefined)
  if (clusterIds.length > 0) {
    const remaining = await prisma.dataPose.findMany({
      where: { clusterId: { in: clusterIds } },
      select: { clusterId: true },
      distinct: ['clusterId'],
    }).catch(() => [])
    const used = new Set(remaining.map((pose) => pose.clusterId))
    const emptyClusterIds = clusterIds.filter((id) => !used.has(id))
    if (emptyClusterIds.length > 0) await prisma.poseCluster.deleteMany({ where: { clusterId: { in: emptyClusterIds } } }).catch(() => undefined)
  }
  await rm(fixture.outputDir, { recursive: true, force: true }).catch(() => undefined)
  await rm(fixture.stagingDir, { recursive: true, force: true }).catch(() => undefined)
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-split-recovery-db-'))
  planRoot = join(tempRoot, 'plans')
  videoDir = join(tempRoot, 'videos')
  await mkdir(videoDir, { recursive: true })
  previousPlanRoot = process.env.SPLIT_PLAN_ROOT
  process.env.SPLIT_PLAN_ROOT = planRoot
  videoPath = join(videoDir, VIDEO_NAME)
  const generated = spawnSync(
    resolveFfmpeg(),
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=30', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', videoPath],
    { encoding: 'utf8', windowsHide: true },
  )
  if (generated.status !== 0) throw new Error(`fixture ffmpeg failed: ${generated.stderr}`)
})

afterEach(async () => {
  while (fixtures.length > 0) {
    const fixture = fixtures.pop()
    if (fixture) await cleanupFixture(fixture)
  }
})

afterAll(async () => {
  if (previousPlanRoot === undefined) delete process.env.SPLIT_PLAN_ROOT
  else process.env.SPLIT_PLAN_ROOT = previousPlanRoot
  await disconnectDatabase()
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
})

async function createFixture(label: string): Promise<Fixture> {
  const planId = newPlanId()
  const outputDir = join(tempRoot, `out-${label}`)
  const groupDir = join(outputDir, GROUP.name)
  const stagingDir = `${outputDir}.staging-${planId}`
  await ensurePlanDirectory(planId)
  const sourceFile = sourceFilePath(planId)
  await writeFile(sourceFile, `seq,time\n0,${label}\n`, 'utf8')
  const sourceInfo = await stat(sourceFile)
  const sourceSha = await sha256File(sourceFile)
  const media = await stat(videoPath)
  const started = new Date().toISOString()
  const filename = `qiqi_small_20261228123022_${label}.csv`
  const windows: WindowRecord[] = [0, 1].map((index) => ({
    winId: index,
    txtId: `${planId}_win_${String(index).padStart(6, '0')}`,
    videoName: VIDEO_NAME,
    videoPath,
    videoOffsetMs: index * 2000,
    startMs: BASE_MS + index * 2000,
    endMs: BASE_MS + index * 2000 + 2000,
    rowStart: index * 120,
    rowEnd: index * 120 + 119,
    nRows: 120,
    nFilled: 120,
    nMissing: 0,
    overflow: 0,
    quality: 'ok',
    note: '',
  }))
  const windowsSha256 = await writeWindows(planId, windows)
  const planBase: PlanDocumentWithoutHash = {
    schemaVersion: 1,
    planId,
    createdAt: started,
    createdBy: 'split-recovery-test',
    source: {
      filename,
      sizeBytes: sourceInfo.size,
      sha256: sourceSha,
      encoding: 'utf8',
      delimiter: ',',
      timeColumn: 'time',
      timeFormat: 'test',
      sequenceColumn: 'seq',
      rowsRead: 240,
      rowsWithInvalidAxes: 0,
    },
    params: { windowSeconds: 2, slotCount: 120, minValidRows: 100, petSize: 'small' },
    videoDir,
    outputDir,
    videos: [{
      name: VIDEO_NAME,
      path: videoPath,
      size: media.size,
      mtimeMs: Math.round(media.mtimeMs),
      durationMs: 6000,
      startMs: BASE_MS,
      endMs: BASE_MS + 6000,
      startSource: 'none',
      creationMs: null,
      warnings: [],
      usable: true,
      error: null,
    }],
    counts: {
      candidateWindows: 2,
      keptWindows: 2,
      emptyWindows: 0,
      rejectedInvalidRows: 0,
      rejectedLt100: 0,
      rejectedNoVideo: 0,
      rowsInRejectedWindows: 0,
    },
    rejections: [],
    warnings: [],
    windowCount: 2,
    windowsSha256,
    group: GROUP,
    append: {
      groupDir,
      existingWindows: 0,
      existingLastEndMs: null,
      timeDeltaSeconds: null,
      skippedExistingWindows: 0,
      newWindows: 2,
      nextWinId: 0,
      windowsSha256: windowsSha([]),
    },
  }
  const plan: PlanDocument = { ...planBase, planHash: computePlanHash(planBase) }
  await writePlan(plan)
  const state: PlanState = {
    schemaVersion: 1,
    planId,
    status: 'executing',
    originalFilename: filename,
    videoDir,
    outputDir,
    petSize: 'small',
    windowSeconds: 2,
    group: GROUP,
    createdBy: 'split-recovery-test',
    createdAt: started,
    updatedAt: started,
    progress: { stage: 'executing', current: 0, total: 2, message: 'test' },
    error: null,
    result: null,
  }
  await writeState(state)
  const fixture: Fixture = { planId, plan, windows, txtIds: windows.map((window) => window.txtId), outputDir, groupDir, stagingDir }
  fixtures.push(fixture)
  return fixture
}

async function insertCommittedPose(fixture: Fixture, index: number): Promise<void> {
  const window = fixture.windows[index]
  if (!window) throw new Error('missing window')
  const clipPath = join(fixture.groupDir, 'clips', `win_${String(window.winId).padStart(6, '0')}.mp4`)
  const video = await prisma.dataVideo.create({
    data: {
      rawVideo: window.videoName,
      startSeconds: window.videoOffsetMs / 1000,
      endSeconds: (window.videoOffsetMs + (window.endMs - window.startMs)) / 1000,
      filePath: clipPath,
      url: pathToFileURL(clipPath).href,
      petSize: 'small',
      segmentSeconds: 2,
      materialized: true,
    },
    select: { videoId: true },
  })
  await prisma.dataPose.create({
    data: {
      txtId: window.txtId,
      sourceTable: fixture.plan.source.filename,
      startMs: BigInt(window.startMs),
      endMs: BigInt(window.endMs),
      videoUrl: pathToFileURL(clipPath).href,
      videoId: video.videoId,
    },
  })
}

describe('executePlan 恢复语义', () => {
  it('正常执行并在 DB 已提交后重跑不重复插行/不重切', async () => {
    const fixture = await createFixture('idempotent')
    const first = await executePlan(fixture.planId)
    expect(first).toMatchObject({ txtCount: 2, dataPoseCount: 2, dataVideoCount: 2 })
    expect(await prisma.dataPose.count({ where: { txtId: { in: fixture.txtIds } } })).toBe(2)
    expect(existsSync(join(fixture.groupDir, 'labels_txt', 'win_000000.txt'))).toBe(true)
    expect(existsSync(fixture.stagingDir)).toBe(false)
    const manifest = await readExecutionManifest(fixture.planId)
    expect(manifest?.phase).toBe('committed')

    const second = await executePlan(fixture.planId)
    expect(second.dataPoseCount).toBe(2)
    expect(await prisma.dataPose.count({ where: { txtId: { in: fixture.txtIds } } })).toBe(2)
  }, 30_000)

  it('源 CSV 快照被改时在任何发布前安全失败', async () => {
    const fixture = await createFixture('source-changed')
    await writeFile(sourceFilePath(fixture.planId), 'changed', 'utf8')
    await expect(executePlan(fixture.planId)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' })
    expect(await prisma.dataPose.count({ where: { txtId: { in: fixture.txtIds } } })).toBe(0)
    expect(existsSync(fixture.groupDir)).toBe(false)
    expect(existsSync(fixture.stagingDir)).toBe(false)
  }, 30_000)

  it('外来目标文件不覆盖，清理后报 OUTPUT_CHANGED 且保留外来文件', async () => {
    const fixture = await createFixture('foreign-target')
    const labelsDir = join(fixture.groupDir, 'labels_txt')
    await mkdir(labelsDir, { recursive: true })
    const foreign = join(labelsDir, 'win_000000.txt')
    await writeFile(foreign, 'foreign-content', 'utf8')
    await expect(executePlan(fixture.planId)).rejects.toMatchObject({ code: 'OUTPUT_CHANGED' })
    expect(await prisma.dataPose.count({ where: { txtId: { in: fixture.txtIds } } })).toBe(0)
    expect(existsSync(foreign)).toBe(true)
    expect(existsSync(fixture.stagingDir)).toBe(false)
  }, 30_000)

  it('数据库只存在本计划部分行时保留文件/staging 并报 RECOVERY_PENDING', async () => {
    const fixture = await createFixture('partial-db')
    await insertCommittedPose(fixture, 0)
    await expect(executePlan(fixture.planId)).rejects.toMatchObject({ code: 'RECOVERY_PENDING' })
    expect(await prisma.dataPose.count({ where: { txtId: { in: fixture.txtIds } } })).toBe(1)
    expect(existsSync(join(fixture.groupDir, 'labels_txt', 'win_000000.txt'))).toBe(true)
    expect(existsSync(join(fixture.groupDir, 'labels_txt', 'win_000001.txt'))).toBe(true)
    expect(existsSync(fixture.stagingDir)).toBe(true)
    expect((await readExecutionManifest(fixture.planId))?.phase).toBe('files_ready')
  }, 30_000)
})
