/**
 * 模块：离线视频上传/切分 HTTP 接口测试（离线视频切分 · 2026-12-23）
 * 职责：覆盖超管 multipart 上传 → 202 → 轮询完成 → data_video 行/文件；未登录/非超管/参数错误；坏视频失败；当前任务恢复。
 * 边界：使用真实 PostgreSQL 与临时 ffmpeg 小 MP4，任务状态在 API 进程内存；结束后清理 data_video 与临时文件；不启动监听端口，不测试浏览器。
 * 关联：routes/video-imports.ts、media/videoImportJobs.ts、media/videoSplit.ts、data_video 表。
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { seedDevAccounts } from '../src/auth/seed-dev-accounts.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { resolveFfmpeg } from '../src/media/ffmpegTools.ts'
import type { VideoImportJob } from '../src/media/videoImportJobs.ts'

let app: FastifyInstance
let tempRoot = ''
let inputFile = ''
let inputBuffer: Buffer
let inputHash12 = ''
const sourceFilename = 'DJI_20260102030405_upload_test.mp4'
let superadminCookie = ''
let adminCookie = ''
let annotatorCookie = ''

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
  const boundary = `----nineAxisTest${randomUUID().replaceAll('-', '')}`
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: video/mp4\r\n\r\n`,
      ),
    )
    chunks.push(file.content)
    chunks.push(Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

async function submitAs(cookie: string | null, fields: Record<string, string>, file: { name: string; content: Buffer } | null) {
  const multipart = makeMultipart(fields, file)
  return app.inject({
    method: 'POST',
    url: '/api/video-imports',
    payload: multipart.payload,
    headers: { ...multipart.headers, ...(cookie ? { cookie } : {}) },
  })
}

async function pollJob(jobId: string, cookie: string): Promise<VideoImportJob> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const response = await app.inject({ method: 'GET', url: `/api/video-imports/${jobId}`, headers: { cookie } })
    expect(response.statusCode).toBe(200)
    const job = (response.json() as { job: VideoImportJob }).job
    if (job.status !== 'queued' && job.status !== 'processing') return job
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
  }
  throw new Error('切分任务轮询超时')
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  await seedDevAccounts()
  superadminCookie = await login('superadmin', '123456')
  adminCookie = await login('admin', '123456')
  annotatorCookie = await login('annotator', '123456')
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-upload-test-'))
  inputFile = join(tempRoot, sourceFilename)
  const generated = spawnSync(
    resolveFfmpeg(),
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=176x120:rate=10', '-t', '2.3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', inputFile],
    { encoding: 'utf8', windowsHide: true },
  )
  if (generated.status !== 0) throw new Error(`test fixture ffmpeg failed: ${generated.stderr}`)
  inputBuffer = await readFile(inputFile)
  inputHash12 = createHash('sha256').update(inputBuffer).digest('hex').slice(0, 12)
})

afterAll(async () => {
  // 不使用 filePath startsWith：Windows 反斜杠在 Prisma LIKE 中是转义符，改用本测试唯一的 rawVideo 清理。
  await prisma.dataVideo.deleteMany({ where: { rawVideo: sourceFilename } })
  await app.close()
  await disconnectDatabase()
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('离线视频上传/切分 HTTP 接口', () => {
  it('未登录 401，admin/annotator 403；缺少文件或非法参数 400', async () => {
    const fields = { outputDir: join(tempRoot, 'out-auth'), segmentSeconds: '1', petSize: 'small' }
    const unauthenticated = await app.inject({ method: 'POST', url: '/api/video-imports' })
    expect(unauthenticated.statusCode).toBe(401)

    for (const cookie of [adminCookie, annotatorCookie]) {
      const forbidden = await submitAs(cookie, fields, { name: sourceFilename, content: inputBuffer })
      expect(forbidden.statusCode).toBe(403)
    }

    const missingFile = await submitAs(superadminCookie, fields, null)
    expect(missingFile.statusCode).toBe(400)

    const badSeconds = await submitAs(superadminCookie, { ...fields, segmentSeconds: '11' }, { name: sourceFilename, content: inputBuffer })
    expect(badSeconds.statusCode).toBe(400)

    const relativeOutput = await submitAs(superadminCookie, { ...fields, outputDir: 'relative/slices' }, { name: sourceFilename, content: inputBuffer })
    expect(relativeOutput.statusCode).toBe(400)

    const notMp4 = await submitAs(superadminCookie, fields, { name: 'not-video.mp4', content: Buffer.from('not a real mp4') })
    expect(notMp4.statusCode).toBe(202)
    const failedJob = await pollJob((notMp4.json() as { job: VideoImportJob }).job.jobId, superadminCookie)
    expect(failedJob.status).toBe('failed')
    expect(failedJob.errorMessage).toBeTruthy()
  }, 30000)

  it('超管 multipart 上传 → 202 → 轮询 completed，文件与 data_video 行正确', async () => {
    const outputDir = join(tempRoot, 'out-main')
    const fields = { outputDir, segmentSeconds: '1', petSize: 'small' }
    const response = await submitAs(superadminCookie, fields, { name: sourceFilename, content: inputBuffer })
    expect(response.statusCode).toBe(202)
    const created = (response.json() as { job: VideoImportJob }).job
    expect(['queued', 'processing']).toContain(created.status)

    const job = await pollJob(created.jobId, superadminCookie)
    expect(job.status).toBe('completed')
    expect(job.originalFilename).toBe(sourceFilename)
    expect(job.outputDir).toBe(outputDir)
    expect(job.segmentSeconds).toBe(1)
    expect(job.petSize).toBe('small')
    expect(job.errorMessage).toBeNull()

    const allRows = await prisma.dataVideo.findMany({ where: { rawVideo: sourceFilename }, orderBy: { videoId: 'asc' } })
    const rows = allRows.filter((row) => row.filePath.startsWith(outputDir))
    expect(rows).toHaveLength(job.totalClips)
    expect(job.processedClips).toBe(job.totalClips)
    expect(job.totalClips).toBeGreaterThanOrEqual(2)
    expect(rows[0]?.startSeconds).toBe(0)
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!
      const sequence = String(index + 1).padStart(4, '0')
      expect(row.rawVideo).toBe(sourceFilename)
      expect(row.petSize).toBe('small')
      expect(row.segmentSeconds).toBe(1)
      expect(row.endSeconds).toBeGreaterThan(row.startSeconds)
      expect(row.filePath).toBe(join(outputDir, `small_${inputHash12}_20260102030405_${sequence}.mp4`))
      expect(row.url).toBe(pathToFileURL(row.filePath).href)
      expect(existsSync(row.filePath)).toBe(true)
      if (index > 0) expect(row.startSeconds).toBe(rows[index - 1]?.endSeconds)
    }
    expect(basename(rows.at(-1)?.filePath ?? '')).toBe(`small_${inputHash12}_20260102030405_${String(rows.length).padStart(4, '0')}.mp4`)

    const current = await app.inject({ method: 'GET', url: '/api/video-imports/current', headers: { cookie: superadminCookie } })
    expect(current.statusCode).toBe(200)
    expect((current.json() as { job: VideoImportJob }).job.jobId).toBe(created.jobId)
    expect((current.json() as { job: VideoImportJob }).job.status).toBe('completed')

    // 去重键 = 源哈希 + pet_size + segment_seconds。换输出目录但同参数仍应 409，且不建新任务/文件。
    const duplicateOutputDir = join(tempRoot, 'out-duplicate')
    const duplicate = await submitAs(superadminCookie, { ...fields, outputDir: duplicateOutputDir }, { name: sourceFilename, content: inputBuffer })
    expect(duplicate.statusCode).toBe(409)
    const duplicateBody = duplicate.json() as { error: string; message: string; existing: { rawVideo: string; petSize: string; segmentSeconds: number; videoId: number } }
    expect(duplicateBody.error).toBe('VIDEO_ALREADY_SPLIT')
    expect(duplicateBody.message).toContain('1 秒')
    expect(duplicateBody.message).toContain('小体型')
    expect(duplicateBody.existing).toMatchObject({ rawVideo: sourceFilename, petSize: 'small', segmentSeconds: 1 })
    expect(existsSync(duplicateOutputDir)).toBe(false)
    expect(await prisma.dataVideo.count({ where: { rawVideo: sourceFilename, petSize: 'small', segmentSeconds: 1 } })).toBe(rows.length)

    // 同一源视频改秒数/体型应允许（不同于已切的 1 秒/小体型）。
    const secondOutputDir = join(tempRoot, 'out-second')
    const second = await submitAs(
      superadminCookie,
      { outputDir: secondOutputDir, segmentSeconds: '2', petSize: 'large' },
      { name: sourceFilename, content: inputBuffer },
    )
    expect(second.statusCode).toBe(202)
    const secondJob = await pollJob((second.json() as { job: VideoImportJob }).job.jobId, superadminCookie)
    expect(secondJob.status).toBe('completed')
    expect(secondJob.segmentSeconds).toBe(2)
    expect(secondJob.petSize).toBe('large')
    const allAfterSecond = await prisma.dataVideo.findMany({ where: { rawVideo: sourceFilename }, orderBy: { videoId: 'asc' } })
    const secondRows = allAfterSecond.filter((row) => row.filePath.startsWith(secondOutputDir))
    expect(secondRows).toHaveLength(secondJob.totalClips)
    expect(secondRows).toHaveLength(2)
    expect(secondRows[0]?.startSeconds).toBe(0)
    expect(secondRows[0]?.endSeconds).toBe(2)
    expect(secondRows[1]?.startSeconds).toBe(2)
    expect(secondRows[1]?.endSeconds).toBeCloseTo(2.3, 1)
    expect(secondRows.every((row) => row.petSize === 'large' && row.segmentSeconds === 2)).toBe(true)
    expect(secondRows.every((row) => basename(row.filePath).startsWith(`large_${inputHash12}_20260102030405_`))).toBe(true)

    const unknown = await app.inject({ method: 'GET', url: `/api/video-imports/${randomUUID()}`, headers: { cookie: superadminCookie } })
    expect(unknown.statusCode).toBe(404)
  }, 30000)
})
