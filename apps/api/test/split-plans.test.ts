/**
 * 模块：CSV 切分计划 HTTP 全流程测试（CSV 切分计划 · 2026-12-28；姿态小集群 2027-01-02）
 * 职责：覆盖权限、multipart 扫描→待审→窗口分页→确认→txt/data_pose/data_video/pose_cluster 写入（每 5 窗一组、cluster_seq 1..5、追加单窗短尾）；同时验证两种 CSV 时间格式和重复执行拒绝。
 * 边界：使用真实 PostgreSQL、临时 30 秒合成视频与临时计划根/输出目录；不启动监听端口、不访问真实视频；结束后清理本测试自己的 pose_cluster/data_pose/data_video 行与目录。
 * 关联：routes/split-plans.ts、split/planRunner.ts、split/executor.ts、split/planner.ts、media/poseClusters.ts。
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { seedDevAccounts } from '../src/auth/seed-dev-accounts.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { resolveFfmpeg } from '../src/media/ffmpegTools.ts'
import { CST_OFFSET_MS } from '../src/split/time.ts'
import type { PublicPlan, WindowRecord } from '../src/split/types.ts'

const AXES = ['ax', 'ay', 'az', 'gx', 'gy', 'gz', 'mx', 'my', 'mz']
const BASE_MS = Date.UTC(2026, 11, 28, 12, 30, 22) - CST_OFFSET_MS
const VIDEO_NAME = 'qiqi_small_20261228123022.mp4'
const VIDEO_NAME_LARGE = 'qiqi_large_20261228123022.mp4'
const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const sourceTables: string[] = []

let app: FastifyInstance
let tempRoot = ''
let planRoot = ''
let videoDir = ''
let videoDirLarge = ''
let videoDirLong = ''
let videoDirMixed = ''
let superadminCookie = ''
let superadminId = ''
let adminCookie = ''
let annotatorCookie = ''

/** 组名来自 CSV 文件名：{宠物名}_{体型}_{14位时间}[_标签].csv。 */
function sourceName(size: 'small' | 'large', tag: string): string {
  return `qiqi_${size}_20261228123022_${tag}${suffix}.csv`
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

function compactHundredths(ms: number): string {
  const date = new Date(ms + CST_OFFSET_MS)
  const hundredths = pad(Math.floor(date.getUTCMilliseconds() / 10))
  return `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}.${hundredths}`
}

function ddMmYyyy(ms: number): string {
  const date = new Date(ms + CST_OFFSET_MS)
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`
}

function makeFirstCsv(): string {
  const lines = ['序列号,时序']
  for (let index = 0; index < 1800; index += 1) {
    const timeMs = BASE_MS + Math.round(index * (1000 / 60) / 10) * 10
    lines.push(`${index},${compactHundredths(timeMs)}`)
  }
  return `${lines.join('\n')}\n`
}

function makeSecondCsv(): string {
  const header = [
    'id',
    'device_id',
    'imei',
    'sample_time',
    ...AXES,
    'svm',
    'gyro_mag',
    'classified_state',
    'activity_id',
    'created_at',
    'source_protocol',
  ]
  const lines = [header.join(',')]
  for (let index = 0; index < 1800; index += 1) {
    const timeMs = BASE_MS + Math.round(index * (1000 / 60))
    lines.push(
      [
        String(10000001 + index),
        '2192',
        '868264078432351',
        ddMmYyyy(timeMs),
        ...AXES.map((_, axisIndex) => String(1000 + axisIndex + index)),
        '4185.327466',
        '2004.699978',
        '',
        '',
        '28/12/2026 12:33:22',
        '240',
      ].join(','),
    )
  }
  return `${lines.join('\n')}\n`
}

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

async function login(username: string, password: string): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  return cookieOf(response)
}

function makeMultipart(fields: Record<string, string>, file: { name: string; content: Buffer } | null): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----nineAxisSplitTest${randomUUID().replaceAll('-', '')}`
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
    )
    chunks.push(file.content)
    chunks.push(Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

async function submitPlan(cookie: string | null, fields: Record<string, string>, fileName: string, content: Buffer) {
  const multipart = makeMultipart(fields, { name: fileName, content })
  return app.inject({
    method: 'POST',
    url: '/api/split-plans',
    payload: multipart.payload,
    headers: { ...multipart.headers, ...(cookie ? { cookie } : {}) },
  })
}

async function currentPlan(cookie: string): Promise<PublicPlan | null> {
  const response = await app.inject({ method: 'GET', url: '/api/split-plans/current', headers: { cookie } })
  expect(response.statusCode).toBe(200)
  return (response.json() as { plan: PublicPlan | null }).plan
}

async function waitForStatus(status: PublicPlan['status'], timeoutMs = 15_000): Promise<PublicPlan> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const plan = await currentPlan(superadminCookie)
    if (plan && plan.status === status) return plan
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 60))
  }
  const last = await currentPlan(superadminCookie)
  throw new Error(`计划未进入 ${status}，当前：${last?.status ?? 'null'} ${last?.error?.message ?? ''}`)
}

async function cleanupSourceTable(sourceTable: string): Promise<void> {
  const poses = await prisma.dataPose.findMany({ where: { sourceTable }, select: { txtId: true, videoId: true, clusterId: true } })
  const ids = poses.map((pose) => pose.txtId)
  const videoIds = poses.map((pose) => pose.videoId)
  const clusterIds = [...new Set(poses.map((pose) => pose.clusterId).filter((id): id is string => typeof id === 'string'))]
  if (ids.length > 0) await prisma.annotationResult.deleteMany({ where: { dataId: { in: ids } } })
  if (ids.length > 0) await prisma.dataPose.deleteMany({ where: { txtId: { in: ids } } })
  if (videoIds.length > 0) await prisma.dataVideo.deleteMany({ where: { videoId: { in: videoIds } } })
  // 只删本测试窗口所属且已无窗口引用的集群；其他测试/历史集群不动。
  if (clusterIds.length > 0) {
    await prisma.poseCluster.deleteMany({ where: { clusterId: { in: clusterIds }, dataPoses: { none: {} } } })
  }
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-split-api-'))
  planRoot = join(tempRoot, 'plans')
  videoDir = join(tempRoot, 'videos')
  videoDirLarge = join(tempRoot, 'videos-large')
  videoDirLong = join(tempRoot, 'videos-long')
  videoDirMixed = join(tempRoot, 'videos-mixed')
  await mkdir(videoDir, { recursive: true })
  await mkdir(videoDirLarge, { recursive: true })
  await mkdir(videoDirLong, { recursive: true })
  await mkdir(videoDirMixed, { recursive: true })
  process.env.SPLIT_PLAN_ROOT = planRoot
  const makeVideo = (path: string, seconds: number) => {
    const generated = spawnSync(
      resolveFfmpeg(),
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=gray:s=320x180:r=30',
        '-t',
        String(seconds),
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-an',
        path,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
    if (generated.status !== 0) throw new Error(`fixture ffmpeg failed: ${generated.stderr}`)
  }
  makeVideo(join(videoDir, VIDEO_NAME), 30)
  makeVideo(join(videoDirLarge, VIDEO_NAME_LARGE), 30)
  makeVideo(join(videoDirLong, VIDEO_NAME), 40)
  makeVideo(join(videoDirMixed, VIDEO_NAME), 30)
  makeVideo(join(videoDirMixed, VIDEO_NAME_LARGE), 30)
  app = buildApp()
  await app.ready()
  await seedDevAccounts()
  superadminId = (await prisma.user.findUniqueOrThrow({ where: { username: 'superadmin' } })).userId
  superadminCookie = await login('superadmin', '123456')
  adminCookie = await login('admin', '123456')
  annotatorCookie = await login('annotator', '123456')
})

afterAll(async () => {
  for (const table of sourceTables) await cleanupSourceTable(table).catch(() => undefined)
  await app?.close()
  await disconnectDatabase()
  delete process.env.SPLIT_PLAN_ROOT
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('CSV 切分计划 HTTP 全流程', () => {
  it('未登录 401，非超管 403', async () => {
    const current = await app.inject({ method: 'GET', url: '/api/split-plans/current' })
    expect(current.statusCode).toBe(401)
    const fields = { videoDir, outputDir: join(tempRoot, 'out-forbidden') }
    const csv = Buffer.from(makeFirstCsv(), 'utf8')
    for (const cookie of [adminCookie, annotatorCookie]) {
      const response = await submitPlan(cookie, fields, sourceName('small', 'forbidden'), csv)
      expect(response.statusCode).toBe(403)
    }
  })

  it('第一张格式：上传→扫出 15 窗→确认→txt/data_pose/data_video；完成后不能重复执行', async () => {
    const csvName = sourceName('small', 'first')
    const sourceTable = csvName
    sourceTables.push(sourceTable)
    const outputDir = join(tempRoot, 'out-first')
    const uploaded = await submitPlan(superadminCookie, { videoDir, outputDir }, csvName, Buffer.from(makeFirstCsv(), 'utf8'))
    expect(uploaded.statusCode).toBe(202)
    const { planId } = uploaded.json() as { planId: string }
    expect(planId).toMatch(/^sp-\d{14}-[0-9a-f]{8}$/)

    const pending = await waitForStatus('pending_review')
    expect(pending.planId).toBe(planId)
    expect(pending.plan).not.toBeNull()
    expect(pending.plan?.windowCount).toBe(15)
    expect(pending.plan?.warnings).toEqual([])
    expect(pending.plan?.group).toMatchObject({ name: 'qiqi_small', pet: 'qiqi', size: 'small' })
    expect(pending.plan?.append).toMatchObject({ existingWindows: 0, skippedExistingWindows: 0, newWindows: 15, nextWinId: 0 })
    expect(pending.plan?.source).toMatchObject({
      filename: csvName,
      timeColumn: '时序',
      timeFormat: 'YYMMDDHHmmss[.f]',
      sequenceColumn: '序列号',
      rowsRead: 1800,
    })

    const windowsResponse = await app.inject({
      method: 'GET',
      url: `/api/split-plans/${planId}/windows?page=1&pageSize=20`,
      headers: { cookie: superadminCookie },
    })
    expect(windowsResponse.statusCode).toBe(200)
    const windows = windowsResponse.json() as { total: number; items: WindowRecord[] }
    expect(windows.total).toBe(15)
    expect(windows.items).toHaveLength(15)
    expect(windows.items[0]).toMatchObject({ winId: 0, rowStart: 0, rowEnd: 119, nRows: 120, quality: 'ok' })
    expect(windows.items[14]).toMatchObject({ winId: 14, rowStart: 1680, rowEnd: 1799, nRows: 120 })
    // 计划创建成功后写入共享审计：创建人和计划摘要可追溯，审计不参与文件型计划的事务。
    const createAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'split_plan', entityId: planId, action: 'CREATE' },
    })
    expect(createAudit?.actorUserId).toBe(superadminId)
    // 审计记录的是 createSplitPlan 返回的初始状态（scanning）；扫描完成后由计划接口展示 pending_review。
    expect(createAudit?.newRow).toMatchObject({ planId, status: 'scanning', windowSeconds: 2, group: 'qiqi_small' })

    const confirm = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: true },
    })
    expect(confirm.statusCode).toBe(202)
    const completed = await waitForStatus('completed')
    expect(completed.planId).toBe(planId)
    expect(completed.result).toMatchObject({ txtCount: 15, dataPoseCount: 15, dataVideoCount: 15 })
    expect(completed.error).toBeNull()
    const confirmAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'split_plan', entityId: planId, action: 'CONFIRM' },
    })
    expect(confirmAudit?.actorUserId).toBe(superadminId)
    expect(confirmAudit?.newRow).toMatchObject({ planId, status: 'executing', acknowledgedWarnings: true })

    expect((await readdir(outputDir)).sort()).toEqual(['collections.txt', 'qiqi_small'])
    const labelsDir = join(outputDir, 'qiqi_small', 'labels_txt')
    const txtNames = (await readdir(labelsDir)).sort()
    expect(txtNames).toHaveLength(15)
    expect(txtNames[0]).toBe('win_000000.txt')
    const firstTxt = await readFile(join(labelsDir, 'win_000000.txt'), 'utf8')
    expect(firstTxt).toContain('win_id=0\n')
    expect(firstTxt).toContain(`video_name=${VIDEO_NAME}\n`)
    expect(firstTxt).toContain('row_start=0\nrow_end=119\n')
    expect(firstTxt).toContain('t_start=2026-12-28 12:30:22.000\n')
    expect(firstTxt).toContain('t_end=2026-12-28 12:30:24.000\n')
    expect(firstTxt).toContain('quality=ok\nn_rows=120\n')
    expect(firstTxt).toContain('mode=none\nsplit=-1\nsplit_sec=-1.000\n')
    expect(firstTxt).toContain('has_label=0\npartial=0\nhas_boundary=0\nboundary_class=120\n')
    expect(firstTxt).toContain('p_站=0.0000\n')
    expect(firstTxt).toMatch(/\nupdated=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\n$/)

    const poses = await prisma.dataPose.findMany({
      where: { sourceTable },
      orderBy: { startMs: 'asc' },
      include: { video: true },
    })
    expect(poses).toHaveLength(15)
    expect(poses.every((pose) => pose.video.materialized === true)).toBe(true)
    const clipsDir = join(outputDir, 'qiqi_small', 'clips')
    const postersDir = join(outputDir, 'qiqi_small', 'posters')
    const clipNames = (await readdir(clipsDir)).sort()
    expect(clipNames).toHaveLength(15)
    expect(clipNames[0]).toBe('win_000000.mp4')
    expect(clipNames[14]).toBe('win_000014.mp4')
    expect((await readdir(postersDir)).sort()).toEqual(
      Array.from({ length: 15 }, (_, index) => `win_${String(index).padStart(6, '0')}.jpg`),
    )
    expect(poses[0]?.video.filePath).toBe(join(clipsDir, 'win_000000.mp4'))
    expect(poses[0]).toMatchObject({
      sourceTable,
      video: {
        rawVideo: VIDEO_NAME,
        startSeconds: 0,
        endSeconds: 2,
        petSize: 'small',
        segmentSeconds: 2,
      },
    })
    expect(poses[14]?.video.startSeconds).toBe(28)
    expect(poses[14]?.video.endSeconds).toBe(30)
    expect(poses[0]?.videoId).toBe(poses[0]?.video.videoId)
    expect(Number(poses[0]?.startMs)).toBe(BASE_MS)
    expect(Number(poses[0]?.endMs)).toBe(BASE_MS + 2000)
    expect(poses.every((pose) => pose.txtId.startsWith(`${planId}_win_`))).toBe(true)
    // 15 个连续窗口在最终事务内每 5 个一组建 3 个集群，cluster_seq 依次 1..5；集群号从当前方案 max+1 起连续。
    expect(poses.map((pose) => pose.clusterSeq)).toEqual([1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5])
    expect(poses.every((pose) => pose.clusterId !== null)).toBe(true)
    const clusterIds = [...new Set(poses.map((pose) => pose.clusterId))]
    expect(clusterIds).toHaveLength(3)
    const clusters = await prisma.poseCluster.findMany({ where: { clusterId: { in: clusterIds } }, orderBy: { clusterNo: 'asc' } })
    expect(clusters).toHaveLength(3)
    expect(clusters.map((cluster) => cluster.clusterNo)).toEqual([clusters[0]!.clusterNo, clusters[0]!.clusterNo + 1, clusters[0]!.clusterNo + 2])
    expect(clusters.every((cluster) => cluster.segmentSeconds === 2 && cluster.petSize === 'small')).toBe(true)
    for (const cluster of clusters) {
      expect(poses.filter((pose) => pose.clusterId === cluster.clusterId)).toHaveLength(5)
    }

    const again = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: true },
    })
    expect(again.statusCode).toBe(409)
    expect(again.json()).toMatchObject({ error: 'PLAN_NOT_PENDING' })

    await cleanupSourceTable(sourceTable)
    expect(existsSync(outputDir)).toBe(true)
  }, 30_000)

  it('第二张格式：CSV 再次扫描/确认可跑通（sample_time/dd-MM-yyyy，空可选列不阻断）', async () => {
    const csvName = sourceName('large', 'second')
    const sourceTable = csvName
    sourceTables.push(sourceTable)
    const outputDir = join(tempRoot, 'out-second')
    const uploaded = await submitPlan(
      superadminCookie,
      { videoDir: videoDirLarge, outputDir },
      csvName,
      Buffer.from(makeSecondCsv(), 'utf8'),
    )
    expect(uploaded.statusCode).toBe(202)
    const pending = await waitForStatus('pending_review')
    expect(pending.plan?.windowCount).toBe(15)
    expect(pending.plan?.source).toMatchObject({
      timeColumn: 'sample_time',
      timeFormat: 'DD/MM/YYYY HH:mm:ss[.f]',
      sequenceColumn: null,
      rowsRead: 1800,
    })
    const confirm = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: true },
    })
    expect(confirm.statusCode).toBe(202)
    const completed = await waitForStatus('completed')
    expect(completed.planId).toBe(pending.planId)
    expect(completed.result).toMatchObject({ txtCount: 15, dataPoseCount: 15, dataVideoCount: 15 })
    const poses = await prisma.dataPose.findMany({ where: { sourceTable }, include: { video: true } })
    expect(poses).toHaveLength(15)
    expect(poses.every((pose) => pose.video.petSize === 'large')).toBe(true)
    expect((await readdir(join(outputDir, 'qiqi_large', 'labels_txt'))).length).toBe(15)
    await cleanupSourceTable(sourceTable)
  }, 30_000)

  it('有窗口被剔除时必须确认警告；确认后只写保留窗口', async () => {
    const csvName = sourceName('small', 'short')
    const sourceTable = csvName
    sourceTables.push(sourceTable)
    const outputDir = join(tempRoot, 'out-warning')
    const lines = makeFirstCsv().split('\n').filter((line) => line.length > 0)
    const shortCsv = `${[lines[0], ...lines.slice(1, 181)].join('\n')}\n`
    const uploaded = await submitPlan(superadminCookie, { videoDir, outputDir }, csvName, Buffer.from(shortCsv, 'utf8'))
    expect(uploaded.statusCode).toBe(202)
    const pending = await waitForStatus('pending_review')
    expect(pending.plan?.windowCount).toBe(1)
    expect(pending.plan?.warnings.length).toBeGreaterThan(0)
    expect(pending.plan?.counts).toMatchObject({ candidateWindows: 2, keptWindows: 1, rejectedLt100: 1 })

    const withoutAck = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: false },
    })
    expect(withoutAck.statusCode).toBe(409)
    expect(withoutAck.json()).toMatchObject({ error: 'WARNINGS_NOT_ACKNOWLEDGED' })
    expect((await currentPlan(superadminCookie))?.status).toBe('pending_review')

    const confirm = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: true },
    })
    expect(confirm.statusCode).toBe(202)
    const completed = await waitForStatus('completed')
    expect(completed.planId).toBe(pending.planId)
    expect(completed.result).toMatchObject({ txtCount: 1, dataPoseCount: 1, dataVideoCount: 1 })
    expect(await prisma.dataPose.count({ where: { sourceTable } })).toBe(1)
    expect((await readdir(join(outputDir, 'qiqi_small', 'labels_txt'))).sort()).toEqual(['win_000000.txt'])
    await cleanupSourceTable(sourceTable)
  }, 30_000)

  it('同一组重复提交：全部窗口已存在时拒绝追加', async () => {
    const csvName = sourceName('small', 'first')
    const outputDir = join(tempRoot, 'out-first')
    const uploaded = await submitPlan(superadminCookie, { videoDir, outputDir }, csvName, Buffer.from(makeFirstCsv(), 'utf8'))
    expect(uploaded.statusCode).toBe(202)
    const failed = await waitForStatus('failed')
    expect(failed.error).toMatchObject({ code: 'NOTHING_TO_APPEND' })
    expect(failed.error?.message).toContain('qiqi_small')
  }, 30_000)

  it('同组追加：起点后移 2 秒时跳过 14 个重复窗口，只新增 1 个并续号', async () => {
    const csvName = sourceName('small', 'append')
    const sourceTable = csvName
    sourceTables.push(sourceTable)
    const outputDir = join(tempRoot, 'out-first')
    const lines = makeFirstCsv().split('\n').filter((line) => line.length > 0)
    const shiftedLines = lines.map((line, index) => {
      if (index === 0) return line
      const cells = line.split(',')
      const timeMs = BASE_MS + 2000 + Math.round((index - 1) * (1000 / 60) / 10) * 10
      cells[1] = compactHundredths(timeMs)
      return cells.join(',')
    })
    const shiftedCsv = `${shiftedLines.join('\n')}\n`
    const uploaded = await submitPlan(superadminCookie, { videoDir: videoDirLong, outputDir }, csvName, Buffer.from(shiftedCsv, 'utf8'))
    expect(uploaded.statusCode).toBe(202)
    const pending = await waitForStatus('pending_review')
    expect(pending.plan?.windowCount).toBe(1)
    expect(pending.plan?.append).toMatchObject({ existingWindows: 15, skippedExistingWindows: 14, newWindows: 1, nextWinId: 15 })
    expect(pending.plan?.warnings.some((warning) => warning.includes('跳过重复 14 个'))).toBe(true)

    const confirm = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/confirm`,
      headers: { cookie: superadminCookie },
      payload: { planHash: pending.plan?.planHash, acknowledgedWarnings: true },
    })
    expect(confirm.statusCode).toBe(202)
    const completed = await waitForStatus('completed')
    expect(completed.result).toMatchObject({ txtCount: 1, groupName: 'qiqi_small', skippedWindows: 14 })
    const labelsDir = join(outputDir, 'qiqi_small', 'labels_txt')
    expect((await readdir(labelsDir)).sort()).toEqual(Array.from({ length: 16 }, (_, index) => `win_${String(index).padStart(6, '0')}.txt`).sort())
    expect((await readFile(join(labelsDir, 'win_000015.txt'), 'utf8')).startsWith('win_id=15\n')).toBe(true)
    expect(await prisma.dataPose.count({ where: { sourceTable } })).toBe(1)
    // 追加只有 1 个新窗口：单独开一个短尾集群（cluster_seq=1），不补旧集群、不改旧窗口。
    const appended = await prisma.dataPose.findFirst({ where: { sourceTable }, include: { cluster: { include: { dataPoses: true } } } })
    expect(appended?.clusterSeq).toBe(1)
    expect(appended?.cluster?.dataPoses).toHaveLength(1)
    expect(appended?.cluster?.segmentSeconds).toBe(2)
    expect(appended?.cluster?.petSize).toBe('small')
    const registry = await readFile(join(outputDir, 'collections.txt'), 'utf8')
    expect(registry).toContain('qiqi_small|qiqi|small')
    await cleanupSourceTable(sourceTable)
  }, 30_000)

  it('输出根含非本系统文件时拒绝扫描', async () => {
    const outputDir = join(tempRoot, 'out-managed')
    await mkdir(outputDir, { recursive: true })
    await writeFile(join(outputDir, 'readme.txt'), 'x', 'utf8')
    const uploaded = await submitPlan(superadminCookie, { videoDir, outputDir }, sourceName('small', 'managed'), Buffer.from(makeFirstCsv(), 'utf8'))
    expect(uploaded.statusCode).toBe(409)
    expect(uploaded.json()).toMatchObject({ error: 'OUTPUT_NOT_MANAGED' })
  })

  it('视频文件名与 CSV 组不一致时扫描失败', async () => {
    const outputDir = join(tempRoot, 'out-mismatch')
    const uploaded = await submitPlan(superadminCookie, { videoDir: videoDirLarge, outputDir }, sourceName('small', 'mismatch'), Buffer.from(makeFirstCsv(), 'utf8'))
    expect(uploaded.statusCode).toBe(202)
    const failed = await waitForStatus('failed')
    expect(failed.error).toMatchObject({ code: 'VIDEO_GROUP_MISMATCH' })
  }, 30_000)

  it('勾选跳过不一致视频时自动排除并写入警告', async () => {
    const outputDir = join(tempRoot, 'out-mixed')
    const uploaded = await submitPlan(
      superadminCookie,
      { videoDir: videoDirMixed, outputDir, ignoreMismatchedVideos: 'true' },
      sourceName('small', 'mixed'),
      Buffer.from(makeFirstCsv(), 'utf8'),
    )
    expect(uploaded.statusCode).toBe(202)
    const pending = await waitForStatus('pending_review')
    expect(pending.plan?.videos).toHaveLength(1)
    expect(pending.plan?.videos[0]?.name).toBe(VIDEO_NAME)
    expect(pending.plan?.warnings.some((warning) => warning.includes('已自动排除 1 个'))).toBe(true)
    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/cancel`,
      headers: { cookie: superadminCookie },
    })
    expect(cancelled.statusCode).toBe(200)
    const cancelAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'split_plan', entityId: pending.planId, action: 'CANCEL' },
    })
    expect(cancelAudit?.actorUserId).toBe(superadminId)
  }, 30_000)

  it('窗长可选 3 秒：槽位与最少行数按比例换算', async () => {
    const outputDir = join(tempRoot, 'out-three')
    const uploaded = await submitPlan(
      superadminCookie,
      { videoDir, outputDir, windowSeconds: '3' },
      sourceName('small', 'three'),
      Buffer.from(makeFirstCsv(), 'utf8'),
    )
    expect(uploaded.statusCode).toBe(202)
    const pending = await waitForStatus('pending_review')
    expect(pending.plan?.params).toMatchObject({ windowSeconds: 3, slotCount: 180, minValidRows: 150 })
    expect(pending.plan?.windowCount).toBe(10)
    await app.inject({
      method: 'POST',
      url: `/api/split-plans/${pending.planId}/cancel`,
      headers: { cookie: superadminCookie },
    })
  }, 30_000)

  it('窗长超出 1–10 时拒绝上传', async () => {
    const response = await submitPlan(
      superadminCookie,
      { videoDir, outputDir: join(tempRoot, 'out-bad-window'), windowSeconds: '11' },
      sourceName('small', 'badwindow'),
      Buffer.from(makeFirstCsv(), 'utf8'),
    )
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: 'INVALID_WINDOW_SECONDS' })
  })
})
