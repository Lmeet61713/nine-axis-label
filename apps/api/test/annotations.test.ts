/**
 * 模块：姿态窗口标注写入与列表标注投影测试（基础姿态标注 · 2026-12-31）
 * 职责：覆盖权限（未登录 401 / admin 无 can_label 403）、首次写入 + 计件 +1、本人改标签不重复计数、他人已标 409、非法标签/编号与无 data_pose 的 404，以及列表按角色投影标注内容。
 * 边界：使用真实 PostgreSQL 与临时 data_video / data_pose / 临时账号；结束时按外键顺序清理自建数据，不动现有用户与窗口。
 * 关联：routes/pose-annotations.ts、routes/pose-clips.ts、split/txt.ts、docs/数据模型对齐.md §5/§6。
 */
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { POSE_LABELS } from '../src/split/txt.ts'

interface PoseAnnotationView {
  label: string | null
  annotatedAt: string
  mine: boolean
  annotatorDisplayName: string | null
}

interface PoseClipsResponse {
  labels: string[]
  items: Array<{ videoId: number; annotation: PoseAnnotationView | null }>
}

const GROUP_SECONDS = 10
const GROUP_PET_SIZE = 'small'
const prefix = `pose_annotation_test_${randomUUID().replaceAll('-', '').slice(0, 10)}`

let app: FastifyInstance
let windowAnnotated = 0
let windowWithoutPose = 0
let annotatorAId = ''
let annotatorBId = ''
let displayNameA = ''
const createdUserIds: string[] = []
const createdVideoIds: number[] = []
const createdTxtIds: string[] = []
const cookies: Record<'a' | 'b' | 'admin' | 'super_admin', string> = {
  a: '',
  b: '',
  admin: '',
  super_admin: '',
}

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function put(cookie: string, videoId: number | string, label: unknown) {
  return app.inject({
    method: 'PUT',
    url: `/api/pose/clips/${videoId}/annotation`,
    headers: cookie ? { cookie } : {},
    payload: { label },
  })
}

async function listGroup(cookie: string): Promise<PoseClipsResponse> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/pose/clips?segmentSeconds=${GROUP_SECONDS}&petSize=${GROUP_PET_SIZE}`,
    headers: { cookie },
  })
  expect(res.statusCode).toBe(200)
  return res.json() as PoseClipsResponse
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  for (const roleCode of ['annotator', 'admin', 'super_admin'] as const) {
    const role = await prisma.role.findUniqueOrThrow({ where: { roleCode } })
    const name = `${prefix}_${roleCode}`
    const user = await prisma.user.create({
      data: {
        username: `pose_anno_${suffix}_${roleCode}`,
        passwordHash: 'pose-annotation-test-not-a-real-hash',
        displayName: name,
        roleId: role.roleId,
      },
      select: { userId: true },
    })
    createdUserIds.push(user.userId)
    if (roleCode === 'annotator') {
      cookies.a = cookieFor(user.userId)
      annotatorAId = user.userId
      displayNameA = name
    } else {
      cookies[roleCode] = cookieFor(user.userId)
    }
  }
  // 第二个标注员用于验证“他人已标注不可覆盖”。
  const annotatorRole = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
  const annotatorB = await prisma.user.create({
    data: {
      username: `pose_anno_${suffix}_b`,
      passwordHash: 'pose-annotation-test-not-a-real-hash',
      displayName: `${prefix}_annotator_b`,
      roleId: annotatorRole.roleId,
    },
    select: { userId: true },
  })
  createdUserIds.push(annotatorB.userId)
  annotatorBId = annotatorB.userId
  cookies.b = cookieFor(annotatorB.userId)

  const createVideo = async (startSeconds: number) => {
    const row = await prisma.dataVideo.create({
      data: {
        rawVideo: `${prefix}.mp4`,
        startSeconds,
        endSeconds: startSeconds + GROUP_SECONDS,
        filePath: `C:\\pose-annotation-test\\${prefix}_${startSeconds}.mp4`,
        url: pathToFileURL(`C:\\pose-annotation-test\\${prefix}_${startSeconds}.mp4`).href,
        petSize: GROUP_PET_SIZE,
        segmentSeconds: GROUP_SECONDS,
        materialized: false,
      },
      select: { videoId: true },
    })
    createdVideoIds.push(row.videoId)
    return row.videoId
  }

  windowAnnotated = await createVideo(0)
  windowWithoutPose = await createVideo(GROUP_SECONDS)

  const txtId = `${prefix}_w0`
  createdTxtIds.push(txtId)
  await prisma.dataPose.create({
    data: {
      txtId,
      sourceTable: `${prefix}.csv`,
      startMs: 0n,
      endMs: BigInt(GROUP_SECONDS * 1000),
      videoUrl: `C:\\pose-annotation-test\\${prefix}_w0.mp4`,
      videoId: windowAnnotated,
    },
  })
})

afterAll(async () => {
  if (createdTxtIds.length > 0) {
    await prisma.annotationResult.deleteMany({ where: { dataId: { in: createdTxtIds } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.salaryCounter.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  if (createdTxtIds.length > 0) {
    await prisma.dataPose.deleteMany({ where: { txtId: { in: createdTxtIds } } })
  }
  if (createdVideoIds.length > 0) {
    await prisma.dataVideo.deleteMany({ where: { videoId: { in: createdVideoIds } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  await app.close()
  await disconnectDatabase()
})

describe('PUT /api/pose/clips/:videoId/annotation 权限', () => {
  it('未登录返回 401，admin 无 can_label 返回 403', async () => {
    const anonymous = await put('', windowAnnotated, '站')
    expect(anonymous.statusCode).toBe(401)

    const admin = await put(cookies.admin, windowAnnotated, '站')
    expect(admin.statusCode).toBe(403)
    expect(admin.json()).toMatchObject({ error: 'FORBIDDEN' })

    const rows = await prisma.annotationResult.count({ where: { dataId: createdTxtIds[0]! } })
    expect(rows).toBe(0)
  })
})

describe('PUT /api/pose/clips/:videoId/annotation 写入', () => {
  it('标注员首次提交写入 annotation_result 并让 salary_counter +1', async () => {
    const res = await put(cookies.a, windowAnnotated, ` ${POSE_LABELS[0]} `)
    expect(res.statusCode).toBe(200)
    const body = res.json() as { videoId: number; label: string; mine: boolean }
    expect(body).toMatchObject({ videoId: windowAnnotated, label: POSE_LABELS[0], mine: true })

    const result = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { label: true, annotatorId: true },
    })
    expect(result.label).toBe(POSE_LABELS[0])
    expect(result.annotatorId).toBe(annotatorAId)
    const counterA = await prisma.salaryCounter.findUnique({
      where: { userId: annotatorAId },
      select: { annotatedCount: true },
    })
    expect(counterA?.annotatedCount).toBe(1)
  })

  it('本人改标签只更新 label，不重复计数；重复提交同一标签也是 200', async () => {
    const changed = await put(cookies.a, windowAnnotated, POSE_LABELS[2])
    expect(changed.statusCode).toBe(200)
    expect((changed.json() as { label: string }).label).toBe(POSE_LABELS[2])

    const repeated = await put(cookies.a, windowAnnotated, POSE_LABELS[2])
    expect(repeated.statusCode).toBe(200)

    const annotatorA = await prisma.user.findUniqueOrThrow({
      where: { userId: annotatorAId },
      select: { salaryCounter: { select: { annotatedCount: true } } },
    })
    expect(annotatorA.salaryCounter?.annotatedCount).toBe(1)
    const result = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { label: true },
    })
    expect(result.label).toBe(POSE_LABELS[2])
  })

  it('他人（含超管）对已被标注的窗口提交返回 409，原标签不变', async () => {
    const other = await put(cookies.b, windowAnnotated, POSE_LABELS[1])
    expect(other.statusCode).toBe(409)
    expect(other.json()).toMatchObject({ error: 'ALREADY_ANNOTATED' })

    const superAdmin = await put(cookies.super_admin, windowAnnotated, POSE_LABELS[1])
    expect(superAdmin.statusCode).toBe(409)

    const result = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { label: true },
    })
    expect(result.label).toBe(POSE_LABELS[2])
    const counterB = await prisma.salaryCounter.findUnique({ where: { userId: annotatorBId } })
    expect(counterB).toBeNull()
  })

  it('非法标签 400、非法编号 400、没有 data_pose 的窗口 404', async () => {
    const badLabel = await put(cookies.a, windowAnnotated, '飞行')
    expect(badLabel.statusCode).toBe(400)
    expect(badLabel.json()).toMatchObject({ error: 'INVALID_LABEL' })

    const blankLabel = await put(cookies.a, windowAnnotated, '   ')
    expect(blankLabel.statusCode).toBe(400)

    const badId = await put(cookies.a, 'abc', POSE_LABELS[0])
    expect(badId.statusCode).toBe(400)
    expect(badId.json()).toMatchObject({ error: 'INVALID_VIDEO_ID' })

    const noPose = await put(cookies.a, windowWithoutPose, POSE_LABELS[0])
    expect(noPose.statusCode).toBe(404)
    expect(noPose.json()).toMatchObject({ error: 'CLIP_NOT_FOUND' })
  })
})

describe('GET /api/pose/clips 标注投影', () => {
  it('列表下发 9 个标签，本人可见自己的标签', async () => {
    const body = await listGroup(cookies.a)
    expect(body.labels).toEqual([...POSE_LABELS])
    const own = body.items.find((item) => item.videoId === windowAnnotated)
    expect(own?.annotation).toMatchObject({ label: POSE_LABELS[2], mine: true, annotatorDisplayName: null })
    const untouched = body.items.find((item) => item.videoId === windowWithoutPose)
    expect(untouched?.annotation).toBeNull()
  })

  it('admin 只看到“已标注”，看不到标签与姓名', async () => {
    const body = await listGroup(cookies.admin)
    const row = body.items.find((item) => item.videoId === windowAnnotated)
    expect(row?.annotation).toMatchObject({ label: null, mine: false, annotatorDisplayName: null })
    expect(row?.annotation?.annotatedAt).toBeTruthy()
  })

  it('super_admin 能看到他人标签与标注人姓名', async () => {
    const body = await listGroup(cookies.super_admin)
    const row = body.items.find((item) => item.videoId === windowAnnotated)
    expect(row?.annotation).toMatchObject({
      label: POSE_LABELS[2],
      mine: false,
      annotatorDisplayName: displayNameA,
    })
  })
})
