/**
 * 模块：姿态标注实验切片预览接口测试（姿态标注预览 · 2026-12-27）
 * 职责：覆盖三角色只读列表、切分方案分组/默认选择、参数与未知组错误、媒体全文/Range/HEAD/416/404，以及响应不泄露文件路径。
 * 边界：使用真实 PostgreSQL 与临时 data_video 行/临时文件；自建临时账号并用签名 Cookie，不修改现有用户、185 条 data_video 与 data 表；结束后清理自建数据。
 * 关联：routes/pose-clips.ts、media/byteRange.ts、media/poseGroups.ts、ADR-0014。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises'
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
import { poseSegmentCacheDir } from '../src/media/poseSegment.ts'
import type { PoseGroup } from '../src/media/poseGroups.ts'

interface PoseClipItem {
  videoId: number
  rawVideo: string
  startSeconds: number
  endSeconds: number
  segmentSeconds: number
  petSize: string
  playUrl: string
}

interface PoseClipsResponse {
  groups: PoseGroup[]
  selected: PoseGroup | null
  total: number
  items: PoseClipItem[]
}

let app: FastifyInstance
let tempRoot = ''
let mediaFileA = ''
let mediaFileB = ''
let missingFile = ''
let realVideoFile = ''
let mediaBytes: Buffer
let fixtureLargeA = 0
let fixtureLargeB = 0
let fixtureSmall = 0
let fixtureMissing = 0
let fixtureLogicalOnly = 0
const fixtureRawPrefix = `pose_preview_test_${randomUUID().slice(0, 8)}`
const createdVideoIds: number[] = []
const createdUserIds: string[] = []
const cookies: Record<'annotator' | 'admin' | 'super_admin', string> = {
  annotator: '',
  admin: '',
  super_admin: '',
}

function authHeaders(cookie: string): Record<string, string> {
  return { cookie }
}

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

async function listClips(cookie: string, query: string): Promise<{ statusCode: number; body: PoseClipsResponse; text: string }> {
  const res = await app.inject({ method: 'GET', url: `/api/pose/clips${query}`, headers: authHeaders(cookie) })
  return { statusCode: res.statusCode, body: res.json() as PoseClipsResponse, text: res.body }
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-pose-clips-'))
  mediaBytes = Buffer.from(Array.from({ length: 8192 }, (_, index) => (index * 31 + 7) % 251))
  mediaFileA = join(tempRoot, 'pose-test-a.mp4')
  mediaFileB = join(tempRoot, 'pose-test-b.mp4')
  missingFile = join(tempRoot, 'pose-test-missing.mp4')
  await writeFile(mediaFileA, mediaBytes)
  await writeFile(mediaFileB, Buffer.concat([mediaBytes, Buffer.from('tail')]))
  realVideoFile = join(tempRoot, 'pose-test-real.mp4')
  await new Promise<void>((done, fail) => {
    const child = spawn(resolveFfmpeg(), [
      '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30',
      '-t', '7', '-pix_fmt', 'yuv420p', realVideoFile,
    ], { windowsHide: true })
    child.on('error', fail)
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`ffmpeg fixture exit ${code}`))))
  })

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  for (const roleCode of ['annotator', 'admin', 'super_admin'] as const) {
    const role = await prisma.role.findUniqueOrThrow({ where: { roleCode } })
    const user = await prisma.user.create({
      data: {
        username: `pose_${suffix}_${roleCode}`,
        passwordHash: 'pose-preview-test-not-a-real-hash',
        displayName: `姿态预览测试-${roleCode}`,
        roleId: role.roleId,
      },
      select: { userId: true },
    })
    createdUserIds.push(user.userId)
    cookies[roleCode] = cookieFor(user.userId)
  }

  const createVideo = async (input: {
    rawVideo: string
    segmentSeconds: number
    petSize: 'small' | 'large'
    startSeconds: number
    endSeconds: number
    filePath: string
    materialized?: boolean
  }) => {
    const row = await prisma.dataVideo.create({
      data: {
        rawVideo: input.rawVideo,
        startSeconds: input.startSeconds,
        endSeconds: input.endSeconds,
        filePath: input.filePath,
        url: pathToFileURL(input.filePath).href,
        petSize: input.petSize,
        segmentSeconds: input.segmentSeconds,
        materialized: input.materialized ?? true,
      },
      select: { videoId: true },
    })
    createdVideoIds.push(row.videoId)
    return row.videoId
  }

  fixtureLargeA = await createVideo({
    rawVideo: `${fixtureRawPrefix}_a.mp4`,
    segmentSeconds: 7,
    petSize: 'large',
    startSeconds: 0,
    endSeconds: 7,
    filePath: mediaFileA,
  })
  fixtureLargeB = await createVideo({
    rawVideo: `${fixtureRawPrefix}_b.mp4`,
    segmentSeconds: 7,
    petSize: 'large',
    startSeconds: 7,
    endSeconds: 14,
    filePath: mediaFileA,
  })
  fixtureSmall = await createVideo({
    rawVideo: `${fixtureRawPrefix}_small.mp4`,
    segmentSeconds: 8,
    petSize: 'small',
    startSeconds: 0,
    endSeconds: 8,
    filePath: mediaFileB,
  })
  fixtureMissing = await createVideo({
    rawVideo: `${fixtureRawPrefix}_missing.mp4`,
    segmentSeconds: 9,
    petSize: 'small',
    startSeconds: 0,
    endSeconds: 9,
    filePath: missingFile,
  })
  fixtureLogicalOnly = await createVideo({
    rawVideo: `${fixtureRawPrefix}_logical.mp4`,
    segmentSeconds: 6,
    petSize: 'large',
    startSeconds: 1,
    endSeconds: 7,
    filePath: realVideoFile,
    materialized: false,
  })
})

afterAll(async () => {
  if (createdVideoIds.length > 0) {
    await prisma.dataVideo.deleteMany({ where: { videoId: { in: createdVideoIds } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  if (fixtureLogicalOnly) {
    const cached = await readdir(poseSegmentCacheDir).catch(() => [] as string[])
    await Promise.all(
      cached
        .filter((name) => name.startsWith(`${fixtureLogicalOnly}-`))
        .map((name) => unlink(join(poseSegmentCacheDir, name)).catch(() => undefined)),
    )
  }
  await app.close()
  await disconnectDatabase()
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('姿态预览列表接口 GET /api/pose/clips', () => {
  it('未登录访问列表和媒体均返回 401', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/pose/clips' })
    expect(list.statusCode).toBe(401)
    const video = await app.inject({ method: 'GET', url: `/api/pose/clips/${fixtureLargeA}/video` })
    expect(video.statusCode).toBe(401)
  })

  it('materialized=false 的逻辑窗口按窗口抽片下发，不暴露源视频', async () => {
    const logicalGroup = await listClips(cookies.super_admin, '?segmentSeconds=6&petSize=large')
    expect(logicalGroup.statusCode).toBe(200)
    const item = logicalGroup.body.items.find((row) => row.videoId === fixtureLogicalOnly)
    expect(item).toMatchObject({ materialized: false, segmentSeconds: 6 })

    const first = await app.inject({
      method: 'GET',
      url: `/api/pose/clips/${fixtureLogicalOnly}/video`,
      headers: authHeaders(cookies.super_admin),
    })
    expect(first.statusCode).toBe(200)
    expect(first.headers['content-type']).toBe('video/mp4')
    const clipBytes = Number(first.headers['content-length'])
    expect(clipBytes).toBeGreaterThan(0)

    const second = await app.inject({
      method: 'GET',
      url: `/api/pose/clips/${fixtureLogicalOnly}/video`,
      headers: authHeaders(cookies.super_admin),
    })
    expect(second.statusCode).toBe(200)
    expect(Number(second.headers['content-length'])).toBe(clipBytes)
  }, 30_000)

  it('annotator / admin / super_admin 三角色均可读取分组与切片，返回内容不含文件路径', async () => {
    for (const roleCode of ['annotator', 'admin', 'super_admin'] as const) {
      const result = await listClips(cookies[roleCode], '?segmentSeconds=7&petSize=large')
      expect(result.statusCode).toBe(200)
      const { groups, selected, items, total } = result.body
      const largeSeven = groups.find((item) => item.key === '7:large')
      expect(largeSeven, roleCode).toBeDefined()
      expect(largeSeven!.clipCount).toBeGreaterThanOrEqual(2)
      expect(selected).toMatchObject({ key: '7:large', segmentSeconds: 7, petSize: 'large' })
      expect(total).toBe(items.length)
      expect(items.every((item) => item.segmentSeconds === 7 && item.petSize === 'large')).toBe(true)
      expect(items.map((item) => item.videoId)).toEqual([...items.map((item) => item.videoId)].sort((a, b) => a - b))
      const own = items.filter((item) => [fixtureLargeA, fixtureLargeB].includes(item.videoId))
      expect(own).toHaveLength(2)
      expect(own[0]).toMatchObject({
        videoId: fixtureLargeA,
        rawVideo: `${fixtureRawPrefix}_a.mp4`,
        startSeconds: 0,
        endSeconds: 7,
        segmentSeconds: 7,
        petSize: 'large',
      })
      expect(own[0].playUrl).toMatch(new RegExp(`^/api/pose/clips/${fixtureLargeA}/video\\?v=\\d+-\\d+$`))
      expect(result.text).not.toContain(tempRoot)
      expect(result.text).not.toContain('file://')
      expect(result.text).not.toContain('filePath')
      expect(result.text).not.toContain('file_path')
    }
  })

  it('默认方案与排序：无参数返回默认组；groups 按秒数升序、small 优先', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/pose/clips', headers: authHeaders(cookies.annotator) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as PoseClipsResponse
    if (body.groups.length === 0) {
      expect(body).toMatchObject({ selected: null, total: 0, items: [] })
      return
    }
    for (let index = 1; index < body.groups.length; index += 1) {
      const previous = body.groups[index - 1]!
      const current = body.groups[index]!
      const order = previous.segmentSeconds - current.segmentSeconds || (previous.petSize === 'small' ? 0 : 1) - (current.petSize === 'small' ? 0 : 1)
      expect(order).toBeLessThanOrEqual(0)
    }
    const expectedDefault = body.groups.find((item) => item.key === '2:small') ?? body.groups[0]!
    expect(body.selected).toEqual(expectedDefault)
    expect(body.items.every((item) => item.segmentSeconds === body.selected!.segmentSeconds && item.petSize === body.selected!.petSize)).toBe(true)
  })

  it('参数必须成对且合法；不存在的方案返回 404', async () => {
    const invalidQueries = [
      '?segmentSeconds=2',
      '?petSize=small',
      '?segmentSeconds=0&petSize=small',
      '?segmentSeconds=11&petSize=small',
      '?segmentSeconds=2.5&petSize=small',
      '?segmentSeconds=abc&petSize=small',
      '?segmentSeconds=2&petSize=medium',
      '?segmentSeconds=2&segmentSeconds=3&petSize=small',
    ]
    for (const query of invalidQueries) {
      const result = await listClips(cookies.annotator, query)
      expect(result.statusCode, query).toBe(400)
      expect(result.body).toMatchObject({ error: 'INVALID_GROUP_FILTER' })
    }

    const existingRows = await prisma.dataVideo.findMany({ select: { segmentSeconds: true, petSize: true } })
    const existingKeys = new Set(existingRows.map((row) => `${row.segmentSeconds}:${row.petSize}`))
    let absent: { segmentSeconds: number; petSize: 'small' | 'large' } | null = null
    for (let seconds = 1; seconds <= 10 && !absent; seconds += 1) {
      for (const petSize of ['small', 'large'] as const) {
        if (!existingKeys.has(`${seconds}:${petSize}`)) {
          absent = { segmentSeconds: seconds, petSize }
          break
        }
      }
    }
    expect(absent).not.toBeNull()
    const missing = await listClips(cookies.annotator, `?segmentSeconds=${absent!.segmentSeconds}&petSize=${absent!.petSize}`)
    expect(missing.statusCode).toBe(404)
    expect(missing.body).toMatchObject({ error: 'POSE_CLIP_GROUP_NOT_FOUND' })
  })
})

describe('姿态预览媒体接口 GET /api/pose/clips/:videoId/video', () => {
  it('三种角色均能获取完整视频：200、正确长度与类型、字节一致', async () => {
    for (const roleCode of ['annotator', 'admin', 'super_admin'] as const) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/pose/clips/${fixtureLargeA}/video`,
        headers: authHeaders(cookies[roleCode]),
      })
      expect(res.statusCode, roleCode).toBe(200)
      expect(res.headers['content-type']).toBe('video/mp4')
      expect(res.headers['accept-ranges']).toBe('bytes')
      expect(res.headers['content-length']).toBe(String(mediaBytes.length))
      expect(res.headers['content-range']).toBeUndefined()
      expect(res.rawPayload.equals(mediaBytes)).toBe(true)
      expect(res.headers['x-content-type-options']).toBe('nosniff')
    }
  })

  it('支持 start-end / start- / -suffix 与超过文件尾的 Range，返回 206 与正确字节', async () => {
    const cases: Array<{ range: string; start: number; end: number }> = [
      { range: 'bytes=100-199', start: 100, end: 199 },
      { range: 'bytes=8000-', start: 8000, end: 8191 },
      { range: 'bytes=-32', start: 8160, end: 8191 },
      { range: 'bytes=0-999999', start: 0, end: 8191 },
    ]
    for (const item of cases) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/pose/clips/${fixtureLargeA}/video`,
        headers: { ...authHeaders(cookies.admin), range: item.range },
      })
      expect(res.statusCode, item.range).toBe(206)
      expect(res.headers['content-range'], item.range).toBe(`bytes ${item.start}-${item.end}/${mediaBytes.length}`)
      expect(res.headers['content-length'], item.range).toBe(String(item.end - item.start + 1))
      expect(res.headers['accept-ranges']).toBe('bytes')
      expect(res.rawPayload.equals(mediaBytes.subarray(item.start, item.end + 1)), item.range).toBe(true)
    }
  })

  it('HEAD 返回头部且无 body；Range HEAD 返回 206 头部', async () => {
    const full = await app.inject({
      method: 'HEAD',
      url: `/api/pose/clips/${fixtureLargeA}/video`,
      headers: authHeaders(cookies.annotator),
    })
    expect(full.statusCode).toBe(200)
    expect(full.headers['content-length']).toBe(String(mediaBytes.length))
    expect(full.headers['content-type']).toBe('video/mp4')
    expect(full.rawPayload.length).toBe(0)

    const ranged = await app.inject({
      method: 'HEAD',
      url: `/api/pose/clips/${fixtureLargeA}/video`,
      headers: { ...authHeaders(cookies.annotator), range: 'bytes=10-19' },
    })
    expect(ranged.statusCode).toBe(206)
    expect(ranged.headers['content-range']).toBe(`bytes 10-19/${mediaBytes.length}`)
    expect(ranged.headers['content-length']).toBe('10')
    expect(ranged.rawPayload.length).toBe(0)
  })

  it('非法/越界/多段 Range 返回 416，并带 Content-Range: bytes */size', async () => {
    for (const range of ['bytes=9000-', 'bytes=0-1,4-5', 'bytes=5-4', 'items=0-1']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/pose/clips/${fixtureLargeA}/video`,
        headers: { ...authHeaders(cookies.annotator), range },
      })
      expect(res.statusCode, range).toBe(416)
      expect(res.headers['content-range'], range).toBe(`bytes */${mediaBytes.length}`)
      expect(res.headers['accept-ranges']).toBe('bytes')
      expect(res.json()).toMatchObject({ error: 'RANGE_NOT_SATISFIABLE' })
    }
  })

  it('未知 videoId / 缺失文件返回安全 404；非法编号返回 400；不泄露路径', async () => {
    const maxRow = await prisma.dataVideo.findFirst({ orderBy: { videoId: 'desc' }, select: { videoId: true } })
    const unknownId = (maxRow?.videoId ?? 0) + 1_000_000
    const unknown = await app.inject({
      method: 'GET',
      url: `/api/pose/clips/${unknownId}/video`,
      headers: authHeaders(cookies.annotator),
    })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: 'MEDIA_NOT_FOUND' })

    const missing = await app.inject({
      method: 'GET',
      url: `/api/pose/clips/${fixtureMissing}/video`,
      headers: authHeaders(cookies.annotator),
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ error: 'MEDIA_NOT_FOUND' })
    expect(missing.body).not.toContain(missingFile)
    expect(missing.body).not.toContain(tempRoot)

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/pose/clips/not-a-number/video',
      headers: authHeaders(cookies.annotator),
    })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: 'INVALID_VIDEO_ID' })
  })
})
