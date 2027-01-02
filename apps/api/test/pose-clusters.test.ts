/**
 * 模块：姿态小集群测试（姿态小集群 · 2027-01-02）
 * 职责：覆盖纯分组/编号规则（N=5、startMs 升序稳定、同值保持计划顺序、短尾、追加集群号、范围汇总），GET /api/pose/clips 的 clusters 与每窗 clusterId/clusterSeq（含未分组 null 与 clusters=[]），以及 executePlan 真实事务写入（乱序/同值窗口建集群、追加只增新号、不重排旧集群、不补旧短尾）。
 * 边界：必须使用隔离测试库 nine_axis_label_test_20270102（禁止对业务库运行）；仅创建临时账号/临时视频/临时计划根与带随机后缀的行，不基于业务库行数断言；测试后清理自己创建的 pose_cluster/data_pose/data_video/user 与临时文件。
 * 关联：src/media/poseClusters.ts、src/split/executor.ts、src/routes/pose-clips.ts、web/src/views/AppPoseView.vue；ADR-0032。
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { resolveFfmpeg } from '../src/media/ffmpegTools.ts'
import {
  countPoseClusters,
  nextPoseClusterNo,
  POSE_CLUSTER_SIZE,
  planPoseClusterSlots,
  summarizePoseClusters,
} from '../src/media/poseClusters.ts'
import { executePlan } from '../src/split/executor.ts'
import { readGroupSnapshot, windowsSha } from '../src/split/groups.ts'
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
import type {
  PlanDocument,
  PlanDocumentWithoutHash,
  PlanGroupInfo,
  PlanState,
  WindowRecord,
} from '../src/split/types.ts'

interface ApiScheme {
  segmentSeconds: number
  petSize: 'small' | 'large'
}

interface ApiFixtureWindow {
  videoId: number
  txtId: string
}

interface PoseClipsBody {
  clusters: Array<{ clusterId: string; clusterNo: number; startSeconds: number; endSeconds: number; clipCount: number }>
  items: Array<{
    videoId: number
    clusterId: string | null
    clusterSeq: number | null
    filledSlots: number
    voteState: string
    otherAnnotations: unknown[]
  }>
}

const API_GROUPED_SCHEME: ApiScheme = { segmentSeconds: 9, petSize: 'large' }
const API_UNGROUPED_SCHEME: ApiScheme = { segmentSeconds: 8, petSize: 'large' }
const API_EPOCH_BASE = Date.UTC(2026, 11, 28, 12, 30, 22)

const INTEGRATION_GROUP: PlanGroupInfo = { name: 'qiqi_large', pet: 'qiqi', size: 'large' }
const INTEGRATION_WINDOW_SECONDS = 2
const INTEGRATION_WINDOW_MS = INTEGRATION_WINDOW_SECONDS * 1000
const INTEGRATION_BASE_MS = Date.UTC(2026, 11, 28, 12, 30, 22)
const INTEGRATION_VIDEO_NAME = 'qiqi_large_20261228123022.mp4'
const INTEGRATION_SCHEME = { segmentSeconds: INTEGRATION_WINDOW_SECONDS, petSize: 'large' as const }

let app: FastifyInstance
let tempRoot = ''
let apiMediaFile = ''
let apiCookie = ''
const apiSuffix = randomUUID().replaceAll('-', '').slice(0, 10)
const apiRawPrefix = 'pose_clusters_test_' + apiSuffix
const createdUserIds: string[] = []
const createdApiVideoIds: number[] = []
const createdApiPoseIds: string[] = []
const createdApiClusterIds: string[] = []
let clusterAId = ''
let clusterBId = ''
let clusterNoBase = 0
let apiA1: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiA2: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiA3: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiB1: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiB2: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiUngrouped: ApiFixtureWindow = { videoId: 0, txtId: '' }
let apiSolo: ApiFixtureWindow = { videoId: 0, txtId: '' }

let integrationVideoPath = ''
let integrationVideoDir = ''
let integrationPlanRoot = ''
let integrationOutputDir = ''
let previousPlanRoot: string | undefined
let integrationBaselineClusterIds: string[] = []
const integrationCreatedTxtIds: string[] = []

async function maxClusterNo(segmentSeconds: number, petSize: 'small' | 'large'): Promise<number> {
  const row = await prisma.poseCluster.aggregate({
    where: { segmentSeconds, petSize },
    _max: { clusterNo: true },
  })
  return row._max.clusterNo ?? 0
}

async function cleanupIntegrationFixtures(): Promise<void> {
  if (integrationCreatedTxtIds.length > 0) {
    await prisma.annotationResult.deleteMany({ where: { dataId: { in: integrationCreatedTxtIds } } }).catch(() => undefined)
    const poses = await prisma.dataPose
      .findMany({ where: { txtId: { in: integrationCreatedTxtIds } }, select: { videoId: true } })
      .catch(() => [] as Array<{ videoId: number }>)
    await prisma.dataPose.deleteMany({ where: { txtId: { in: integrationCreatedTxtIds } } }).catch(() => undefined)
    if (poses.length > 0) {
      await prisma.dataVideo
        .deleteMany({ where: { videoId: { in: poses.map((pose) => pose.videoId) } } })
        .catch(() => undefined)
    }
  }
  const clusterWhere =
    integrationBaselineClusterIds.length > 0
      ? { ...INTEGRATION_SCHEME, clusterId: { notIn: integrationBaselineClusterIds } }
      : { ...INTEGRATION_SCHEME }
  await prisma.poseCluster.deleteMany({ where: clusterWhere }).catch(() => undefined)
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-pose-clusters-'))
  app = buildApp()
  await app.ready()
  apiMediaFile = join(tempRoot, 'pose-cluster-media.mp4')
  await writeFile(apiMediaFile, Buffer.from(Array.from({ length: 2048 }, (_, index) => (index * 17 + 3) % 251)))

  const role = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
  const user = await prisma.user.create({
    data: {
      username: 'pose_cluster_' + apiSuffix,
      passwordHash: 'pose-cluster-test-not-a-real-hash',
      displayName: '姿态小集群测试',
      roleId: role.roleId,
    },
    select: { userId: true },
  })
  createdUserIds.push(user.userId)
  apiCookie = SESSION_COOKIE + '=' + createSessionToken(user.userId, loadEnv().AUTH_SECRET)

  clusterNoBase = await maxClusterNo(API_GROUPED_SCHEME.segmentSeconds, API_GROUPED_SCHEME.petSize)
  const createCluster = async (clusterNo: number): Promise<string> => {
    const row = await prisma.poseCluster.create({
      data: {
        segmentSeconds: API_GROUPED_SCHEME.segmentSeconds,
        petSize: API_GROUPED_SCHEME.petSize,
        clusterNo,
      },
      select: { clusterId: true },
    })
    createdApiClusterIds.push(row.clusterId)
    return row.clusterId
  }
  // 故意先建高编号集群再建低编号，验证 API 按 clusterNo 升序而不是创建顺序。
  clusterBId = await createCluster(clusterNoBase + 2)
  clusterAId = await createCluster(clusterNoBase + 1)

  const createWindow = async (input: {
    suffix: string
    scheme: ApiScheme
    startSeconds: number
    endSeconds: number
    clusterId?: string | null
    clusterSeq?: number | null
    epochOffsetSeconds?: number
  }): Promise<ApiFixtureWindow> => {
    const video = await prisma.dataVideo.create({
      data: {
        rawVideo: apiRawPrefix + '_' + input.suffix + '.mp4',
        startSeconds: input.startSeconds,
        endSeconds: input.endSeconds,
        filePath: apiMediaFile,
        url: pathToFileURL(apiMediaFile).href,
        petSize: input.scheme.petSize,
        segmentSeconds: input.scheme.segmentSeconds,
        materialized: true,
      },
      select: { videoId: true },
    })
    createdApiVideoIds.push(video.videoId)
    const txtId = 'pose-cluster-api-' + apiSuffix + '-' + input.suffix
    const epochStart = API_EPOCH_BASE + (input.epochOffsetSeconds ?? 0) * 1000
    await prisma.dataPose.create({
      data: {
        txtId,
        sourceTable: apiRawPrefix + '.csv',
        startMs: BigInt(epochStart),
        endMs: BigInt(epochStart + input.scheme.segmentSeconds * 1000),
        videoUrl: pathToFileURL(apiMediaFile).href,
        videoId: video.videoId,
        clusterId: input.clusterId ?? null,
        clusterSeq: input.clusterSeq ?? null,
      },
    })
    createdApiPoseIds.push(txtId)
    return { videoId: video.videoId, txtId }
  }

  // 9s/large 混合：集群 B（高编号，先建）含 2 窗（故意倒序创建 seq2→seq1）、集群 A 含 3 窗、另有 1 个未分组窗口。
  // data_pose.start_ms 故意用 2026 epoch，确保 clusters 起止只取 data_video 的播放秒。
  apiB2 = await createWindow({ suffix: 'b2', scheme: API_GROUPED_SCHEME, startSeconds: 20.5, endSeconds: 25.5, clusterId: clusterBId, clusterSeq: 2, epochOffsetSeconds: 20 })
  apiB1 = await createWindow({ suffix: 'b1', scheme: API_GROUPED_SCHEME, startSeconds: 15.5, endSeconds: 20.5, clusterId: clusterBId, clusterSeq: 1, epochOffsetSeconds: 15 })
  apiUngrouped = await createWindow({ suffix: 'u', scheme: API_GROUPED_SCHEME, startSeconds: 25.5, endSeconds: 30.5, epochOffsetSeconds: 25 })
  apiA1 = await createWindow({ suffix: 'a1', scheme: API_GROUPED_SCHEME, startSeconds: 0.5, endSeconds: 5.5, clusterId: clusterAId, clusterSeq: 1, epochOffsetSeconds: 0 })
  apiA2 = await createWindow({ suffix: 'a2', scheme: API_GROUPED_SCHEME, startSeconds: 5.5, endSeconds: 10.5, clusterId: clusterAId, clusterSeq: 2, epochOffsetSeconds: 5 })
  apiA3 = await createWindow({ suffix: 'a3', scheme: API_GROUPED_SCHEME, startSeconds: 10.5, endSeconds: 15.5, clusterId: clusterAId, clusterSeq: 3, epochOffsetSeconds: 10 })
  apiSolo = await createWindow({ suffix: 'solo', scheme: API_UNGROUPED_SCHEME, startSeconds: 0, endSeconds: 8 })

  integrationVideoDir = join(tempRoot, 'integration', 'videos')
  integrationPlanRoot = join(tempRoot, 'integration', 'plans')
  integrationOutputDir = join(tempRoot, 'integration', 'out')
  await mkdir(integrationVideoDir, { recursive: true })
  integrationVideoPath = join(integrationVideoDir, INTEGRATION_VIDEO_NAME)
  const generated = spawnSync(
    resolveFfmpeg(),
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=30',
      '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
      integrationVideoPath,
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  if (generated.status !== 0) throw new Error('fixture ffmpeg failed: ' + generated.stderr)
  previousPlanRoot = process.env.SPLIT_PLAN_ROOT
  process.env.SPLIT_PLAN_ROOT = integrationPlanRoot
  integrationBaselineClusterIds = (
    await prisma.poseCluster.findMany({
      where: { segmentSeconds: INTEGRATION_SCHEME.segmentSeconds, petSize: INTEGRATION_SCHEME.petSize },
      select: { clusterId: true },
    })
  ).map((row) => row.clusterId)
})

afterAll(async () => {
  try {
    if (createdApiPoseIds.length > 0) {
      await prisma.annotationResult.deleteMany({ where: { dataId: { in: createdApiPoseIds } } }).catch(() => undefined)
      await prisma.dataPose.deleteMany({ where: { txtId: { in: createdApiPoseIds } } }).catch(() => undefined)
    }
    if (createdApiVideoIds.length > 0) {
      await prisma.dataVideo.deleteMany({ where: { videoId: { in: createdApiVideoIds } } }).catch(() => undefined)
    }
    if (createdApiClusterIds.length > 0) {
      await prisma.poseCluster.deleteMany({ where: { clusterId: { in: createdApiClusterIds } } }).catch(() => undefined)
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => undefined)
    }
    await cleanupIntegrationFixtures()
  } finally {
    if (previousPlanRoot === undefined) delete process.env.SPLIT_PLAN_ROOT
    else process.env.SPLIT_PLAN_ROOT = previousPlanRoot
    if (app) await app.close().catch(() => undefined)
    await disconnectDatabase().catch(() => undefined)
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
  }
})

async function buildIntegrationPlan(input: {
  label: string
  planId: string
  specs: Array<{ winId: number; startMs: number; videoOffsetMs: number }>
  append: NonNullable<PlanDocument['append']>
  outputDir?: string
  videoName?: string
}): Promise<{ plan: PlanDocument; windows: WindowRecord[] }> {
  const outputDir = input.outputDir ?? integrationOutputDir
  const videoName = input.videoName ?? INTEGRATION_VIDEO_NAME
  await ensurePlanDirectory(input.planId)
  const sourceFile = sourceFilePath(input.planId)
  const sourceText = 'seq,time\n0,' + input.label + '\n'
  await writeFile(sourceFile, sourceText, 'utf8')
  const sourceSha = await sha256File(sourceFile)
  const filename = INTEGRATION_GROUP.name + '_20261228123022_' + input.label + '.csv'
  const windows: WindowRecord[] = input.specs.map((spec) => ({
    winId: spec.winId,
    txtId: input.planId + '_win_' + String(spec.winId).padStart(6, '0'),
    videoName,
    videoPath: integrationVideoPath,
    videoOffsetMs: spec.videoOffsetMs,
    startMs: spec.startMs,
    endMs: spec.startMs + INTEGRATION_WINDOW_MS,
    rowStart: spec.winId * 120,
    rowEnd: spec.winId * 120 + 119,
    nRows: 120,
    nFilled: 120,
    nMissing: 0,
    overflow: 0,
    quality: 'ok',
    note: '',
  }))
  const windowsSha256 = await writeWindows(input.planId, windows)
  const videoStat = await stat(integrationVideoPath)
  const started = new Date().toISOString()
  const planBase: PlanDocumentWithoutHash = {
    schemaVersion: 1,
    planId: input.planId,
    createdAt: started,
    createdBy: 'pose-clusters-test',
    source: {
      filename,
      sizeBytes: Buffer.byteLength(sourceText),
      sha256: sourceSha,
      encoding: 'utf8',
      delimiter: ',',
      timeColumn: 'time',
      timeFormat: 'test',
      sequenceColumn: 'seq',
      rowsRead: 1,
      rowsWithInvalidAxes: 0,
    },
    params: {
      windowSeconds: INTEGRATION_WINDOW_SECONDS,
      slotCount: INTEGRATION_WINDOW_SECONDS * 60,
      minValidRows: 100,
      petSize: 'large',
    },
    videoDir: integrationVideoDir,
    outputDir,
    videos: [
      {
        name: videoName,
        path: integrationVideoPath,
        size: videoStat.size,
        mtimeMs: Math.round(videoStat.mtimeMs),
        durationMs: 20_000,
        startMs: INTEGRATION_BASE_MS,
        endMs: INTEGRATION_BASE_MS + 20_000,
        startSource: 'none',
        creationMs: null,
        warnings: [],
        usable: true,
        error: null,
      },
    ],
    counts: {
      candidateWindows: windows.length,
      keptWindows: windows.length,
      emptyWindows: 0,
      rejectedInvalidRows: 0,
      rejectedLt100: 0,
      rejectedNoVideo: 0,
      rowsInRejectedWindows: 0,
    },
    rejections: [],
    warnings: [],
    windowCount: windows.length,
    windowsSha256,
    group: INTEGRATION_GROUP,
    append: input.append,
  }
  const plan: PlanDocument = { ...planBase, planHash: computePlanHash(planBase) }
  await writePlan(plan)
  const state: PlanState = {
    schemaVersion: 1,
    planId: input.planId,
    status: 'executing',
    originalFilename: filename,
    videoDir: integrationVideoDir,
    outputDir,
    petSize: 'large',
    windowSeconds: INTEGRATION_WINDOW_SECONDS,
    group: INTEGRATION_GROUP,
    createdBy: 'pose-clusters-test',
    createdAt: started,
    updatedAt: started,
    progress: { stage: 'executing', current: 0, total: windows.length, message: 'test' },
    error: null,
    result: null,
  }
  await writeState(state)
  return { plan, windows }
}

describe('姿态小集群纯分组与编号规则', () => {
  it('N=5：每 5 窗一组、短尾允许、集群数向上取整、0 窗不建集群', () => {
    expect(POSE_CLUSTER_SIZE).toBe(5)
    expect(countPoseClusters(0)).toBe(0)
    expect(countPoseClusters(1)).toBe(1)
    expect(countPoseClusters(5)).toBe(1)
    expect(countPoseClusters(6)).toBe(2)
    expect(countPoseClusters(12)).toBe(3)
    expect(planPoseClusterSlots([])).toEqual([])
    const slots = planPoseClusterSlots([0, 1, 2, 3, 4, 5, 6].map((index) => ({ startMs: index * 1000 })))
    expect(slots.map((slot) => slot.clusterOffset)).toEqual([0, 0, 0, 0, 0, 1, 1])
    expect(slots.map((slot) => slot.clusterSeq)).toEqual([1, 2, 3, 4, 5, 1, 2])
  })

  it('按 startMs 升序编号；startMs 相同保持计划顺序且不改变原数组', () => {
    const windows = [
      { startMs: 5000 },
      { startMs: 1000 },
      { startMs: 3000 },
      { startMs: 3000 },
      { startMs: 2000 },
      { startMs: 4000 },
    ]
    const before = windows.map((window) => window.startMs)
    expect(planPoseClusterSlots(windows)).toEqual([
      { clusterOffset: 1, clusterSeq: 1 },
      { clusterOffset: 0, clusterSeq: 1 },
      { clusterOffset: 0, clusterSeq: 3 },
      { clusterOffset: 0, clusterSeq: 4 },
      { clusterOffset: 0, clusterSeq: 2 },
      { clusterOffset: 0, clusterSeq: 5 },
    ])
    expect(windows.map((window) => window.startMs)).toEqual(before)
  })

  it('追加起始集群号只由当前方案 max(cluster_no) 决定', () => {
    expect(nextPoseClusterNo(null)).toBe(1)
    expect(nextPoseClusterNo(undefined)).toBe(1)
    expect(nextPoseClusterNo(0)).toBe(1)
    expect(nextPoseClusterNo(1)).toBe(2)
    expect(nextPoseClusterNo(18)).toBe(19)
  })

  it('集群范围汇总取播放时间 min/max 与窗口数，并按 clusterNo 升序', () => {
    const rows = [
      { clusterId: 'b', clusterNo: 2, startSeconds: 15.5, endSeconds: 20.5 },
      { clusterId: 'a', clusterNo: 1, startSeconds: 5.5, endSeconds: 10.5 },
      { clusterId: 'a', clusterNo: 1, startSeconds: 0.5, endSeconds: 5.5 },
      { clusterId: 'b', clusterNo: 2, startSeconds: 20.5, endSeconds: 25.5 },
      { clusterId: 'a', clusterNo: 1, startSeconds: 10.5, endSeconds: 15.5 },
    ]
    expect(summarizePoseClusters(rows)).toEqual([
      { clusterId: 'a', clusterNo: 1, startSeconds: 0.5, endSeconds: 15.5, clipCount: 3 },
      { clusterId: 'b', clusterNo: 2, startSeconds: 15.5, endSeconds: 25.5, clipCount: 2 },
    ])
    expect(summarizePoseClusters([])).toEqual([])
  })
})

describe('GET /api/pose/clips 小集群字段', () => {
  it('返回选中方案 clusters（clusterNo 升序、播放时间轴起止、窗口数）与每窗 clusterId/clusterSeq', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/pose/clips?segmentSeconds=9&petSize=large',
      headers: { cookie: apiCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as PoseClipsBody
    expect(body.clusters).toHaveLength(2)
    expect(body.clusters[0]).toMatchObject({
      clusterId: clusterAId,
      clusterNo: clusterNoBase + 1,
      startSeconds: 0.5,
      endSeconds: 15.5,
      clipCount: 3,
    })
    expect(body.clusters[1]).toMatchObject({
      clusterId: clusterBId,
      clusterNo: clusterNoBase + 2,
      startSeconds: 15.5,
      endSeconds: 25.5,
      clipCount: 2,
    })
    // 起止取 data_video 播放秒而非 data_pose 的 epoch 毫秒。
    expect(body.clusters.every((cluster) => cluster.startSeconds < 1000 && cluster.endSeconds < 1000)).toBe(true)
    const itemById = new Map(body.items.map((item) => [item.videoId, item]))
    expect(itemById.get(apiA1.videoId)).toMatchObject({ clusterId: clusterAId, clusterSeq: 1 })
    expect(itemById.get(apiA2.videoId)).toMatchObject({ clusterId: clusterAId, clusterSeq: 2 })
    expect(itemById.get(apiA3.videoId)).toMatchObject({ clusterId: clusterAId, clusterSeq: 3 })
    expect(itemById.get(apiB1.videoId)).toMatchObject({ clusterId: clusterBId, clusterSeq: 1 })
    expect(itemById.get(apiB2.videoId)).toMatchObject({ clusterId: clusterBId, clusterSeq: 2 })
    expect(itemById.get(apiUngrouped.videoId)).toMatchObject({ clusterId: null, clusterSeq: null })
    const ids = body.items.map((item) => item.videoId)
    expect(ids).toEqual([...ids].sort((left, right) => left - right))
    // 原有合并后的总数与项数保持不变。
    expect(body.items.filter((item) => item.clusterId !== null || item.clusterSeq !== null)).toHaveLength(5)
  })

  it('无集群的旧/测试数据 clusters=[]，items 的 clusterId/clusterSeq 为 null，原字段保持兼容', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/pose/clips?segmentSeconds=8&petSize=large',
      headers: { cookie: apiCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as PoseClipsBody
    expect(body.clusters).toEqual([])
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toMatchObject({
      videoId: apiSolo.videoId,
      clusterId: null,
      clusterSeq: null,
      filledSlots: 0,
      voteState: 'collecting',
      otherAnnotations: [],
    })
  })
})

describe('executePlan 小集群事务写入与追加', () => {
  it('乱序/同值窗口按 startMs 稳定编号建集群；追加只增新号、不重排旧集群、不补旧短尾', async () => {
    const baseClusterNo = await maxClusterNo(INTEGRATION_SCHEME.segmentSeconds, INTEGRATION_SCHEME.petSize)
    const baseClusterIds = new Set(
      (
        await prisma.poseCluster.findMany({
          where: { ...INTEGRATION_SCHEME },
          select: { clusterId: true },
        })
      ).map((row) => row.clusterId),
    )

    // 计划顺序：win0(2s), win1(0s), win2(4s), win3(2s, 与 win0 同值), win4(6s), win5(8s), win6(10s)
    // 稳定升序后：win1, win0, win3, win2, win4 | win5, win6；第一集群 5 窗，第二集群 2 窗短尾。
    const firstSpecs = [
      { winId: 0, startMs: INTEGRATION_BASE_MS + 2000, videoOffsetMs: 2000 },
      { winId: 1, startMs: INTEGRATION_BASE_MS + 0, videoOffsetMs: 0 },
      { winId: 2, startMs: INTEGRATION_BASE_MS + 4000, videoOffsetMs: 4000 },
      { winId: 3, startMs: INTEGRATION_BASE_MS + 2000, videoOffsetMs: 2000 },
      { winId: 4, startMs: INTEGRATION_BASE_MS + 6000, videoOffsetMs: 6000 },
      { winId: 5, startMs: INTEGRATION_BASE_MS + 8000, videoOffsetMs: 8000 },
      { winId: 6, startMs: INTEGRATION_BASE_MS + 10000, videoOffsetMs: 10000 },
    ]
    const planId1 = newPlanId()
    const plan1TxtIds = firstSpecs.map((spec) => planId1 + '_win_' + String(spec.winId).padStart(6, '0'))
    integrationCreatedTxtIds.push(...plan1TxtIds)
    await buildIntegrationPlan({
      label: 'first',
      planId: planId1,
      specs: firstSpecs,
      append: {
        groupDir: join(integrationOutputDir, INTEGRATION_GROUP.name),
        existingWindows: 0,
        existingLastEndMs: null,
        timeDeltaSeconds: null,
        skippedExistingWindows: 0,
        newWindows: firstSpecs.length,
        nextWinId: 0,
        windowsSha256: windowsSha([]),
      },
    })
    const firstResult = await executePlan(planId1)
    expect(firstResult).toMatchObject({ txtCount: 7, dataPoseCount: 7, dataVideoCount: 7 })

    const clustersAfterFirst = (
      await prisma.poseCluster.findMany({
        where: { ...INTEGRATION_SCHEME },
        orderBy: { clusterNo: 'asc' },
      })
    ).filter((cluster) => !baseClusterIds.has(cluster.clusterId))
    expect(clustersAfterFirst.map((cluster) => cluster.clusterNo)).toEqual([baseClusterNo + 1, baseClusterNo + 2])
    const firstCluster = clustersAfterFirst[0]!
    const secondCluster = clustersAfterFirst[1]!

    const posesFirst = await prisma.dataPose.findMany({
      where: { txtId: { in: plan1TxtIds } },
      include: { video: true, cluster: true },
    })
    const poseByWin = new Map(posesFirst.map((pose) => [Number(pose.txtId.slice(-6)), pose]))
    const expectedSlots = [
      { winId: 1, clusterId: firstCluster.clusterId, clusterSeq: 1 },
      { winId: 0, clusterId: firstCluster.clusterId, clusterSeq: 2 },
      { winId: 3, clusterId: firstCluster.clusterId, clusterSeq: 3 },
      { winId: 2, clusterId: firstCluster.clusterId, clusterSeq: 4 },
      { winId: 4, clusterId: firstCluster.clusterId, clusterSeq: 5 },
      { winId: 5, clusterId: secondCluster.clusterId, clusterSeq: 1 },
      { winId: 6, clusterId: secondCluster.clusterId, clusterSeq: 2 },
    ]
    for (const expected of expectedSlots) {
      const pose = poseByWin.get(expected.winId)
      expect(pose, 'win ' + expected.winId).toBeDefined()
      expect(pose?.clusterId).toBe(expected.clusterId)
      expect(pose?.clusterSeq).toBe(expected.clusterSeq)
      expect(pose?.cluster?.clusterNo).toBe(expected.clusterId === firstCluster.clusterId ? baseClusterNo + 1 : baseClusterNo + 2)
    }
    // data_video 仍按计划顺序创建（videoId 升序），播放时间轴取 videoOffsetMs/1000。
    expect(poseByWin.get(0)?.video.startSeconds).toBe(2)
    expect(poseByWin.get(0)?.video.endSeconds).toBe(4)
    expect(poseByWin.get(1)?.video.startSeconds).toBe(0)
    expect(await prisma.dataPose.count({ where: { clusterId: firstCluster.clusterId } })).toBe(5)
    expect(await prisma.dataPose.count({ where: { clusterId: secondCluster.clusterId } })).toBe(2)

    const oldPosesBefore = (
      await prisma.dataPose.findMany({
        where: { txtId: { in: plan1TxtIds } },
        orderBy: { txtId: 'asc' },
        select: { txtId: true, videoId: true, clusterId: true, clusterSeq: true, startMs: true },
      })
    ).map((pose) => ({ ...pose, startMs: pose.startMs.toString() }))
    const oldClustersBefore = await prisma.poseCluster.findMany({
      where: { clusterId: { in: [firstCluster.clusterId, secondCluster.clusterId] } },
      orderBy: { clusterNo: 'asc' },
      select: { clusterId: true, segmentSeconds: true, petSize: true, clusterNo: true, createdAt: true },
    })

    // 追加 3 窗（12s/14s/16s）：从当前方案 max+1 开新集群，旧短尾（2 窗）不补齐。
    const snapshot = await readGroupSnapshot(integrationOutputDir, INTEGRATION_GROUP, { requireArtifacts: true })
    expect(snapshot.windows).toHaveLength(7)
    expect(snapshot.nextWinId).toBe(7)
    const secondSpecs = [
      { winId: 7, startMs: INTEGRATION_BASE_MS + 12000, videoOffsetMs: 12000 },
      { winId: 8, startMs: INTEGRATION_BASE_MS + 14000, videoOffsetMs: 14000 },
      { winId: 9, startMs: INTEGRATION_BASE_MS + 16000, videoOffsetMs: 16000 },
    ]
    const planId2 = newPlanId()
    const plan2TxtIds = secondSpecs.map((spec) => planId2 + '_win_' + String(spec.winId).padStart(6, '0'))
    integrationCreatedTxtIds.push(...plan2TxtIds)
    await buildIntegrationPlan({
      label: 'append',
      planId: planId2,
      specs: secondSpecs,
      append: {
        groupDir: snapshot.groupDir,
        existingWindows: snapshot.windows.length,
        existingLastEndMs: snapshot.lastEndMs,
        timeDeltaSeconds: snapshot.lastEndMs === null ? null : (secondSpecs[0]!.startMs - snapshot.lastEndMs) / 1000,
        skippedExistingWindows: 0,
        newWindows: secondSpecs.length,
        nextWinId: snapshot.nextWinId,
        windowsSha256: snapshot.windowsSha256,
      },
    })
    const appendResult = await executePlan(planId2)
    expect(appendResult).toMatchObject({ txtCount: 3, dataPoseCount: 3, dataVideoCount: 3 })

    // 旧行与旧集群完全未被改写/重排。
    const oldPosesAfter = (
      await prisma.dataPose.findMany({
        where: { txtId: { in: plan1TxtIds } },
        orderBy: { txtId: 'asc' },
        select: { txtId: true, videoId: true, clusterId: true, clusterSeq: true, startMs: true },
      })
    ).map((pose) => ({ ...pose, startMs: pose.startMs.toString() }))
    expect(oldPosesAfter).toEqual(oldPosesBefore)
    const oldClustersAfter = await prisma.poseCluster.findMany({
      where: { clusterId: { in: [firstCluster.clusterId, secondCluster.clusterId] } },
      orderBy: { clusterNo: 'asc' },
      select: { clusterId: true, segmentSeconds: true, petSize: true, clusterNo: true, createdAt: true },
    })
    expect(oldClustersAfter).toEqual(oldClustersBefore)
    expect(await prisma.dataPose.count({ where: { clusterId: secondCluster.clusterId } })).toBe(2)

    const clustersAfterAppend = (
      await prisma.poseCluster.findMany({ where: { ...INTEGRATION_SCHEME }, orderBy: { clusterNo: 'asc' } })
    ).filter((cluster) => !baseClusterIds.has(cluster.clusterId))
    expect(clustersAfterAppend.map((cluster) => cluster.clusterNo)).toEqual([
      baseClusterNo + 1,
      baseClusterNo + 2,
      baseClusterNo + 3,
    ])
    const appendedCluster = clustersAfterAppend[2]!
    const appendedPoses = await prisma.dataPose.findMany({
      where: { txtId: { in: plan2TxtIds } },
      include: { video: true, cluster: true },
    })
    for (const pose of appendedPoses) {
      expect(pose.clusterId).toBe(appendedCluster.clusterId)
      expect(pose.clusterSeq).toBe(Number(pose.txtId.slice(-6)) - 6)
      expect(pose.cluster?.clusterNo).toBe(baseClusterNo + 3)
    }
    expect(await prisma.dataPose.count({ where: { clusterId: appendedCluster.clusterId } })).toBe(3)

    // 真实写库后，接口 clusters 的播放时间轴与窗口数同样正确（本测试方案内的三个集群）。
    const res = await app.inject({
      method: 'GET',
      url: '/api/pose/clips?segmentSeconds=2&petSize=large',
      headers: { cookie: apiCookie },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as PoseClipsBody
    const ourIds = new Set([firstCluster.clusterId, secondCluster.clusterId, appendedCluster.clusterId])
    const ourClusters = body.clusters.filter((cluster) => ourIds.has(cluster.clusterId))
    expect(ourClusters).toEqual([
      { clusterId: firstCluster.clusterId, clusterNo: baseClusterNo + 1, startSeconds: 0, endSeconds: 8, clipCount: 5 },
      { clusterId: secondCluster.clusterId, clusterNo: baseClusterNo + 2, startSeconds: 8, endSeconds: 12, clipCount: 2 },
      { clusterId: appendedCluster.clusterId, clusterNo: baseClusterNo + 3, startSeconds: 12, endSeconds: 18, clipCount: 3 },
    ])
  }, 120_000)

  it('事务内建集群后写入失败时整体回滚：不留下 pose_cluster/data_pose/data_video 残留', async () => {
    const clustersBefore = await prisma.poseCluster.findMany({
      where: { ...INTEGRATION_SCHEME },
      orderBy: { clusterNo: 'asc' },
      select: { clusterId: true, clusterNo: true },
    })
    const rollbackOutputDir = join(tempRoot, 'integration', 'out-rollback')
    // raw_video 超过 VarChar(255)：事务在创建新集群、准备写第一行 data_video 时失败。
    const longVideoName = 'rollback_' + 'x'.repeat(300) + '.mp4'
    const planId = newPlanId()
    const specs = [
      { winId: 0, startMs: INTEGRATION_BASE_MS, videoOffsetMs: 0 },
      { winId: 1, startMs: INTEGRATION_BASE_MS + 2000, videoOffsetMs: 2000 },
    ]
    const txtIds = specs.map((spec) => planId + '_win_' + String(spec.winId).padStart(6, '0'))
    integrationCreatedTxtIds.push(...txtIds)
    await buildIntegrationPlan({
      label: 'rollback',
      planId,
      specs,
      videoName: longVideoName,
      outputDir: rollbackOutputDir,
      append: {
        groupDir: join(rollbackOutputDir, INTEGRATION_GROUP.name),
        existingWindows: 0,
        existingLastEndMs: null,
        timeDeltaSeconds: null,
        skippedExistingWindows: 0,
        newWindows: specs.length,
        nextWinId: 0,
        windowsSha256: windowsSha([]),
      },
    })
    await expect(executePlan(planId)).rejects.toThrow()
    expect(await prisma.dataPose.count({ where: { txtId: { in: txtIds } } })).toBe(0)
    expect(await prisma.dataVideo.count({ where: { rawVideo: longVideoName } })).toBe(0)
    const clustersAfter = await prisma.poseCluster.findMany({
      where: { ...INTEGRATION_SCHEME },
      orderBy: { clusterNo: 'asc' },
      select: { clusterId: true, clusterNo: true },
    })
    expect(clustersAfter).toEqual(clustersBefore)
  }, 60_000)
})
