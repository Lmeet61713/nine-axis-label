/**
 * 模块：音频候选工作台 API 与队列测试（音频框架 · 2027-01-02）
 * 职责：覆盖仅超管访问、受管文件夹扫描/路径边界、参数校验、data_audio 候选列表/按源 Range 预览、audio_result 导出 join、内存队列串行写库/替换/冲突保护/审计/报告。
 * 边界：使用真实 PostgreSQL（隔离测试库）与临时文件夹；队列使用注入的假 runner，不调用真实 Python/GPU；不触碰业务库数据，自建用户与音频行结束后清理；审计表只增，测试事件保留在测试库。
 * 关联：routes/audio.ts、audio/paths.ts、audio/analysisJobs.ts、audio/segmentCli.ts；ADR-0031。
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { AudioAnalysisQueue } from '../src/audio/analysisJobs.ts'
import type { AudioScanFile, AudioSegmentRunResult } from '../src/audio/types.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const createdUserIds: string[] = []
const createdAudioIds: string[] = []
const createdQueueSources: string[] = []
let app: FastifyInstance
let tempRoot = ''
let previousAllowedRoots: string | undefined
let superId = ''
let superCookie = ''
let adminCookie = ''
let annotatorCookie = ''
let mediaBytes: Buffer
let mediaFile = ''
let queueFile = ''
let exportSource = ''
let outsideExistingDir = ''

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

async function createUser(tag: string, roleCode: string): Promise<{ userId: string; cookie: string }> {
  const role = await prisma.role.findUniqueOrThrow({ where: { roleCode } })
  const user = await prisma.user.create({
    data: {
      username: `audio_test_${suffix}_${tag}`,
      passwordHash: 'audio-test-not-a-real-hash',
      displayName: `音频测试-${tag}`,
      roleId: role.roleId,
    },
    select: { userId: true },
  })
  createdUserIds.push(user.userId)
  return { userId: user.userId, cookie: cookieFor(user.userId) }
}

async function createCandidate(input: { source: string; space: 'base' | 'tuned'; startMs: number; endMs: number; score: number }, label = false) {
  const row = await prisma.dataAudio.create({
    data: {
      source: input.source,
      embeddingSpace: input.space,
      startMs: input.startMs,
      endMs: input.endMs,
      score: input.score,
    },
  })
  createdAudioIds.push(row.audioId)
  if (label) {
    await prisma.audioResult.create({
      data: {
        audioId: row.audioId,
        labeler1: '犬吠',
        labeler1UserId: superId,
        label: '犬吠',
      },
    })
  }
  return row
}

async function waitJob(queue: AudioAnalysisQueue, jobId: string) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    const job = queue.get(jobId)
    if (job && job.status !== 'queued' && job.status !== 'running') return job
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('音频队列测试任务超时未完成')
}

function fakeRun(files: AudioScanFile[], candidates: Array<{ startMs: number; endMs: number; score: number }>): AudioSegmentRunResult {
  return {
    candidates: candidates.map((candidate) => ({
      source: files[0]!.path,
      embeddingSpace: 'tuned',
      startMs: candidate.startMs,
      endMs: candidate.endMs,
      score: candidate.score,
    })),
    succeededPairs: files.map((file) => ({
      source: file.path,
      embeddingSpace: 'tuned',
      durationMs: 9000,
      windowCount: 5,
      cacheHit: false,
    })),
    errors: [],
    warnings: ['测试队列警告'],
    actualDevice: 'cuda',
    referenceSet: {
      status: 'temporary',
      isOfficialReferenceSet: false,
      label: 'temporary-cc0-3-v1',
      count: 3,
      warning: '临时参考集仅用于测试',
    },
    elapsedSeconds: 0.25,
    scoreCache: { hits: 0, misses: 1 },
    raw: { ok: true, command: 'segment', sources: [] },
  }
}

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-audio-api-'))
  outsideExistingDir = dirname(tempRoot)
  previousAllowedRoots = process.env.AUDIO_ALLOWED_ROOTS
  process.env.AUDIO_ALLOWED_ROOTS = tempRoot
  const mediaDir = join(tempRoot, 'media')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(mediaDir, 'nested'), { recursive: true })
  mediaBytes = Buffer.from(Array.from({ length: 64 }, (_, index) => index))
  mediaFile = join(mediaDir, 'scan-a.mp4')
  await writeFile(mediaFile, mediaBytes)
  await writeFile(join(mediaDir, 'scan-b.MP3'), Buffer.from('mp3-fixture'))
  await writeFile(join(mediaDir, 'ignore.txt'), Buffer.from('not media'))
  await writeFile(join(mediaDir, 'nested', 'scan-c.wav'), Buffer.from('wav-fixture'))
  queueFile = join(mediaDir, 'job.m4a')
  await writeFile(queueFile, Buffer.from('queue-fixture'))
  exportSource = join(mediaDir, 'export.m4a')
  await writeFile(exportSource, Buffer.from('export-fixture'))

  app = buildApp()
  await app.ready()
  const superUser = await createUser('super', 'super_admin')
  superId = superUser.userId
  superCookie = superUser.cookie
  adminCookie = (await createUser('admin', 'admin')).cookie
  annotatorCookie = (await createUser('annotator', 'annotator')).cookie
})

afterAll(async () => {
  const queueRows = await prisma.dataAudio.findMany({ where: { source: { in: createdQueueSources } }, select: { audioId: true } })
  const allAudioIds = [...createdAudioIds, ...queueRows.map((row) => row.audioId)]
  await prisma.audioResult.deleteMany({ where: { audioId: { in: allAudioIds } } })
  await prisma.dataAudio.deleteMany({ where: { audioId: { in: allAudioIds } } })
  if (createdUserIds.length > 0) await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  if (previousAllowedRoots === undefined) delete process.env.AUDIO_ALLOWED_ROOTS
  else process.env.AUDIO_ALLOWED_ROOTS = previousAllowedRoots
  await app?.close()
  await disconnectDatabase()
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('音频候选工作台 API', () => {
  it('配置接口只允许超级管理员，返回 GPU 默认、base/tuned 与临时参考集', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/audio/config' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/audio/config', headers: { cookie: adminCookie } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: '/api/audio/config', headers: { cookie: annotatorCookie } })).statusCode).toBe(403)
    const res = await app.inject({ method: 'GET', url: '/api/audio/config', headers: { cookie: superCookie } })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.defaultDevice).toBe('cuda')
    expect(body.defaults).toMatchObject({ spaces: ['base', 'tuned'], lowThreshold: 0.4, highThreshold: 0.7, minIntervalMs: 3000, maxIntervalMs: 30000 })
    expect(body.supportedExtensions).toEqual(expect.arrayContaining(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac']))
    expect(body.allowedRoots).toContain(tempRoot)
    expect(body.referenceSet).toMatchObject({ status: 'temporary', isOfficialReferenceSet: false, count: 3 })
    expect(body.queue.concurrency).toBe(1)
  })

  it('扫描文件夹递归识别音视频并忽略 CSV/其他后缀，路径越界或不存在的错误明确', async () => {
    const scan = (folder: string, cookie = superCookie) =>
      app.inject({ method: 'POST', url: '/api/audio/scan', headers: { cookie }, payload: { folder } })
    const res = await scan(tempRoot)
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.total).toBe(5)
    expect(body.files.map((file: { name: string }) => file.name).sort()).toEqual([
      'export.m4a',
      'job.m4a',
      'scan-a.mp4',
      'scan-b.MP3',
      'scan-c.wav',
    ])
    const mp3 = body.files.find((file: { name: string }) => file.name === 'scan-b.MP3')
    expect(mp3.kind).toBe('audio')
    expect(mp3.extension).toBe('.mp3')
    expect(body.files.find((file: { name: string }) => file.name === 'scan-a.mp4').kind).toBe('video')
    expect((await scan(outsideExistingDir)).statusCode).toBe(403)
    expect((await scan(join(tempRoot, 'missing'))).statusCode).toBe(404)
    expect((await scan(mediaFile)).statusCode).toBe(400)
    expect((await scan(tempRoot, adminCookie)).statusCode).toBe(403)
    expect((await scan('')).statusCode).toBe(400)
  })

  it('分析提交校验：至少一文件、空间非空、阈值有序、区间范围合法，非法/不存在路径不入队', async () => {
    const analyze = (payload: unknown, cookie = superCookie) =>
      app.inject({ method: 'POST', url: '/api/audio/analyze', headers: { cookie }, payload: payload as object })
    const base = { files: [mediaFile], spaces: ['base'], lowThreshold: 0.4, highThreshold: 0.7, minIntervalMs: 3000, maxIntervalMs: 30000, device: 'cuda' }
    expect((await analyze({ ...base, files: [] })).statusCode).toBe(400)
    expect((await analyze({ ...base, spaces: [] })).statusCode).toBe(400)
    expect((await analyze({ ...base, lowThreshold: 0.8, highThreshold: 0.7 })).statusCode).toBe(400)
    expect((await analyze({ ...base, minIntervalMs: 5000, maxIntervalMs: 3000 })).statusCode).toBe(400)
    expect((await analyze({ ...base, maxIntervalMs: 2000 })).statusCode).toBe(400)
    expect((await analyze({ ...base, extra: true })).statusCode).toBe(400)
    expect((await analyze({ ...base, files: [join(tempRoot, 'missing.mp4')] })).statusCode).toBe(404)
    expect((await analyze({ ...base, files: [join(tempRoot, 'media', 'ignore.txt')] })).statusCode).toBe(400)
    expect((await analyze(base, adminCookie)).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: '/api/audio/analyze', payload: base })).statusCode).toBe(401)
  })

  it('候选列表按空间筛选并只返回展示路径/预览地址；非超管拒绝', async () => {
    const baseRow = await createCandidate({ source: mediaFile, space: 'base', startMs: 0, endMs: 3000, score: 0.42 })
    const tunedRow = await createCandidate({ source: mediaFile, space: 'tuned', startMs: 1500, endMs: 4500, score: 0.88 })
    const all = await app.inject({ method: 'GET', url: '/api/audio/candidates', headers: { cookie: superCookie } })
    expect(all.statusCode).toBe(200)
    const allBody = all.json()
    expect(allBody.candidates.map((item: { audioId: string }) => item.audioId)).toEqual([baseRow.audioId, tunedRow.audioId])
    expect(allBody.counts).toEqual({ base: 1, tuned: 1 })
    expect(allBody.candidates[0].previewUrl).toBe(`/api/audio/candidates/${baseRow.audioId}/source`)
    expect(allBody.candidates[0].mediaKind).toBe('video')
    expect(allBody.candidates[0]).not.toHaveProperty('source')
    const filtered = await app.inject({ method: 'GET', url: '/api/audio/candidates?space=tuned', headers: { cookie: superCookie } })
    expect(filtered.json().total).toBe(1)
    expect(filtered.json().candidates[0].audioId).toBe(tunedRow.audioId)
    expect((await app.inject({ method: 'GET', url: '/api/audio/candidates?space=other', headers: { cookie: superCookie } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/audio/candidates?limit=0', headers: { cookie: superCookie } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/audio/candidates', headers: { cookie: adminCookie } })).statusCode).toBe(403)
  })

  it('源文件预览支持全文/Range/HEAD/416，越界源路径 403，缺失源 404', async () => {
    const row = await createCandidate({ source: mediaFile, space: 'base', startMs: 3000, endMs: 6000, score: 0.5 })
    const url = `/api/audio/candidates/${row.audioId}/source`
    const full = await app.inject({ method: 'GET', url, headers: { cookie: superCookie } })
    expect(full.statusCode).toBe(200)
    expect(full.headers['content-type']).toContain('video/mp4')
    expect(Number(full.headers['content-length'])).toBe(mediaBytes.length)
    expect(Buffer.compare(full.rawPayload, mediaBytes)).toBe(0)
    const ranged = await app.inject({ method: 'GET', url, headers: { cookie: superCookie, range: 'bytes=2-5' } })
    expect(ranged.statusCode).toBe(206)
    expect(ranged.headers['content-range']).toBe(`bytes 2-5/${mediaBytes.length}`)
    expect(Buffer.compare(ranged.rawPayload, mediaBytes.subarray(2, 6))).toBe(0)
    const head = await app.inject({ method: 'HEAD', url, headers: { cookie: superCookie, range: 'bytes=2-5' } })
    expect(head.statusCode).toBe(206)
    expect(head.headers['content-length']).toBe('4')
    expect(head.body).toBe('')
    const badRange = await app.inject({ method: 'GET', url, headers: { cookie: superCookie, range: 'bytes=999-' } })
    expect(badRange.statusCode).toBe(416)
    expect(badRange.headers['content-range']).toBe(`bytes */${mediaBytes.length}`)
    const outside = await createCandidate({ source: join(process.cwd(), 'README.md'), space: 'tuned', startMs: 0, endMs: 3000, score: 0.5 })
    const outsideRes = await app.inject({ method: 'GET', url: `/api/audio/candidates/${outside.audioId}/source`, headers: { cookie: superCookie } })
    expect(outsideRes.statusCode).toBe(403)
    const missing = await createCandidate({ source: join(tempRoot, 'media', 'missing-preview.mp4'), space: 'base', startMs: 0, endMs: 3000, score: 0.5 })
    expect((await app.inject({ method: 'GET', url: `/api/audio/candidates/${missing.audioId}/source`, headers: { cookie: superCookie } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url, headers: { cookie: adminCookie } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401)
  })

  it('audio_result 导出 CSV 只含已定稿行并 join data_audio 时间字段', async () => {
    const finalized = await createCandidate({ source: exportSource, space: 'tuned', startMs: 1200, endMs: 4200, score: 0.77 }, true)
    const unlabeled = await createCandidate({ source: exportSource, space: 'base', startMs: 0, endMs: 3000, score: 0.6 })
    const res = await app.inject({ method: 'GET', url: '/api/audio/results/export', headers: { cookie: superCookie } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    const lines = res.body.trim().split(/\r?\n/)
    expect(lines[0]).toBe('audio_id,label,segment_at,segment_end,source,embedding_space,labeler_1,labeler_2,labeler_3,labeler_4,labeler_5')
    const match = lines.find((line) => line.startsWith(finalized.audioId + ','))
    expect(match).toBeDefined()
    expect(match).toContain(',犬吠,1200,4200,')
    expect(match).toContain(',tuned,犬吠,,,,')
    expect(lines.some((line) => line.startsWith(unlabeled.audioId + ','))).toBe(false)
    expect((await app.inject({ method: 'GET', url: '/api/audio/results/export', headers: { cookie: adminCookie } })).statusCode).toBe(403)
  })

  it('内存队列用假 runner 写候选、替换旧候选、写审计与报告；有标注票时拒绝覆盖', async () => {
    const file: AudioScanFile = { path: queueFile, displayPath: queueFile, name: 'job.m4a', extension: '.m4a', kind: 'audio', sizeBytes: 13 }
    createdQueueSources.push(queueFile)
    const testEnv = { ...loadEnv(), AUDIO_REPORT_DIR: join(tempRoot, 'reports') }
    let nextCandidates = [{ startMs: 0, endMs: 3000, score: 0.56 }]
    const queue = new AudioAnalysisQueue({ runner: async ({ files }) => fakeRun(files, nextCandidates), env: testEnv })
    const options = { spaces: ['tuned' as const], lowThreshold: 0.4, highThreshold: 0.7, minIntervalMs: 3000, maxIntervalMs: 30000, device: 'cuda' as const }
    const first = queue.enqueue({ files: [file], options, actorUserId: superId })
    expect(await queue.get(first.jobId)).not.toBeNull()
    const done = await waitJob(queue, first.jobId)
    expect(done.status).toBe('completed')
    expect(done.progress).toEqual({ completedFiles: 1, totalFiles: 1 })
    expect(done.result).toMatchObject({ candidateCount: 1, removedCandidateCount: 0, actualDevice: 'cuda', fileCount: 1 })
    expect(done.result?.warnings).toContain('测试队列警告')
    expect(done.result?.reportPath).toBeTruthy()
    expect(existsSync(done.result!.reportPath!)).toBe(true)
    const report = JSON.parse(await readFile(done.result!.reportPath!, 'utf8'))
    expect(report.schema).toBe('audio-workbench-job.v1')
    expect(report.cliOutput.command).toBe('segment')
    const firstRows = await prisma.dataAudio.findMany({ where: { source: queueFile } })
    expect(firstRows).toHaveLength(1)
    expect(firstRows[0]).toMatchObject({ startMs: 0, endMs: 3000, embeddingSpace: 'tuned' })
    const audit = await prisma.auditLog.findFirst({ where: { entityType: 'audio_analysis', entityId: first.jobId, action: 'CREATE' } })
    expect(audit?.actorUserId).toBe(superId)
    expect((audit?.newRow as Record<string, unknown>).candidateCount).toBe(1)
    expect(JSON.stringify(audit?.newRow)).not.toContain('test-hash-not-real')

    nextCandidates = [{ startMs: 1500, endMs: 4500, score: 0.81 }]
    const second = queue.enqueue({ files: [file], options, actorUserId: superId })
    const replaced = await waitJob(queue, second.jobId)
    expect(replaced.status).toBe('completed')
    expect(replaced.result).toMatchObject({ candidateCount: 1, removedCandidateCount: 1 })
    const secondRows = await prisma.dataAudio.findMany({ where: { source: queueFile } })
    expect(secondRows).toHaveLength(1)
    expect(secondRows[0]).toMatchObject({ startMs: 1500, endMs: 4500 })

    await prisma.audioResult.create({
      data: { audioId: secondRows[0]!.audioId, labeler1: '犬吠', labeler1UserId: superId, label: '犬吠' },
    })
    nextCandidates = [{ startMs: 0, endMs: 3000, score: 0.5 }]
    const blockedJob = queue.enqueue({ files: [file], options, actorUserId: superId })
    const blocked = await waitJob(queue, blockedJob.jobId)
    expect(blocked.status).toBe('failed')
    expect(blocked.errorCode).toBe('AUDIO_ALREADY_LABELED')
    expect(blocked.error).toContain('已有标注结果')
    const afterBlocked = await prisma.dataAudio.findMany({ where: { source: queueFile } })
    expect(afterBlocked).toHaveLength(1)
    expect(afterBlocked[0]!.audioId).toBe(secondRows[0]!.audioId)
    expect(afterBlocked[0]).toMatchObject({ startMs: 1500, endMs: 4500 })
    await prisma.audioResult.deleteMany({ where: { audioId: secondRows[0]!.audioId } })
  })
})
