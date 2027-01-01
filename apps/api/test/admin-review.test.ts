/**
 * 模块：五人抄送管理员终判与只增审计接口测试（五人众数抄送 · 2027-01-02）
 * 职责：覆盖管理员权限、待办/已处理列表、终判独立落表且五票不变、重复/并发裁决只成功一次、非抄送行拒绝、无多数值标签校验、共享审计 actor/直改旧新值与审计不可改删，以及冻结票/管理员终判账号注销保护。
 * 边界：使用真实 PostgreSQL 与开发账号会话，不调用 seedDevAccounts（不重置密码）；只创建临时窗口/标注/管理员终判/临时账号并清理，审计只增不删除，不触碰真实 227 条窗口。
 * 关联：routes/admin-annotations.ts、auth/annotationState.ts、db/audit.ts、routes/auth.ts、routes/pose-annotations.ts、prisma/migrations/20270102000000_annotation_confuse_admin_review_audit；ADR-0022、ADR-0023。
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { POSE_LABELS } from '../src/split/txt.ts'

interface ReviewCase {
  sourceId: string
  labelType: number
  labelTypeName: string
  filledSlots: number
  votes: Array<{ slotNo: number; label: string }>
  voteSummary: Array<{ label: string; count: number }>
  adminResult: null | {
    adminResultId: string
    finalLabel: string
    handledBy: { displayName: string; username: string }
  }
}

interface ReviewListResponse {
  labels: string[]
  total: number
  items: ReviewCase[]
}

interface WindowCreated { videoId: number; txtId: string }

const GROUP_SECONDS = 10
const GROUP_SIZE = 'small'
const prefix = `admin_review_test_${randomUUID().replaceAll('-', '').slice(0, 10)}`
const LABELER_NAMES = ['labeler_1', 'labeler_2', 'labeler_3', 'labeler_4', 'labeler_5'] as const
const COUNTER_NAMES = [...LABELER_NAMES, 'admin'] as const

let app: FastifyInstance
const userIds: Record<string, string> = {}
const cookies: Record<string, string> = {}
const createdVideos: number[] = []
const createdTxtIds: string[] = []
const extraAdminSources: string[] = []
const tempUserIds: string[] = []
const countersBefore = new Map<string, number | null>()
let windowResolve: WindowCreated
let windowConcurrent: WindowCreated
let windowDirect: WindowCreated
let windowFreezeDelete: WindowCreated

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function auth(cookie: string) {
  return cookie ? { cookie } : {}
}

function votes(account: string, videoId: number, label: string) {
  return app.inject({
    method: 'PUT',
    url: `/api/pose/clips/${videoId}/annotation`,
    headers: auth(cookies[account] ?? ''),
    payload: { label },
  })
}

async function createWindow(tag: string): Promise<WindowCreated> {
  const start = 0
  const video = await prisma.dataVideo.create({
    data: {
      rawVideo: `${prefix}_${tag}.mp4`,
      startSeconds: start,
      endSeconds: start + GROUP_SECONDS,
      filePath: `C:\\admin-review-test\\${prefix}_${tag}.mp4`,
      url: `test://admin-review/${prefix}/${tag}`,
      petSize: GROUP_SIZE,
      segmentSeconds: GROUP_SECONDS,
      materialized: false,
    },
    select: { videoId: true },
  })
  createdVideos.push(video.videoId)
  const txtId = `${prefix}_${tag}`
  createdTxtIds.push(txtId)
  await prisma.dataPose.create({
    data: {
      txtId,
      sourceTable: `${prefix}.csv`,
      startMs: 0n,
      endMs: BigInt(GROUP_SECONDS * 1000),
      videoUrl: `test://admin-review/${prefix}/${tag}`,
      videoId: video.videoId,
    },
  })
  return { videoId: video.videoId, txtId }
}

/** 用五个不同账号投五票全不同标签 → 最高众数 1，触发抄送。 */
async function fillConfusion(window: WindowCreated): Promise<void> {
  for (const [index, name] of LABELER_NAMES.entries()) {
    const res = await votes(name, window.videoId, POSE_LABELS[index]!)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ voteState: index === 4 ? 'confused' : 'collecting' })
  }
}

function listAdmin(cookie: string, status: 'pending' | 'handled' = 'pending') {
  return app.inject({
    method: 'GET',
    url: `/api/admin/annotations?labelType=0&status=${status}`,
    headers: auth(cookie),
  })
}

function decide(cookie: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/api/admin/annotations', headers: auth(cookie), payload })
}

async function salaryOf(account: string): Promise<number | null> {
  const counter = await prisma.salaryCounter.findUnique({
    where: { userId: userIds[account]! },
    select: { annotatedCount: true },
  })
  return counter?.annotatedCount ?? null
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  const users = await prisma.user.findMany({
    where: { username: { in: [...LABELER_NAMES, 'admin', 'superadmin', 'annotator'] } },
    select: { userId: true, username: true },
  })
  for (const name of [...LABELER_NAMES, 'admin', 'superadmin', 'annotator']) {
    const user = users.find((item) => item.username === name)
    if (!user) throw new Error(`缺少开发账号 ${name}`)
    userIds[name] = user.userId
    cookies[name] = cookieFor(user.userId)
  }
  for (const name of COUNTER_NAMES) {
    countersBefore.set(name, await salaryOf(name))
  }

  windowResolve = await createWindow('resolve')
  windowConcurrent = await createWindow('concurrent')
  windowDirect = await createWindow('direct')
  windowFreezeDelete = await createWindow('freeze-delete')
  await fillConfusion(windowResolve)
  await fillConfusion(windowConcurrent)
  const directVote = await votes('labeler_1', windowDirect.videoId, POSE_LABELS[0])
  expect(directVote.statusCode).toBe(200)
})

afterAll(async () => {
  if (extraAdminSources.length > 0) {
    await prisma.adminAnnotationResult.deleteMany({ where: { sourceId: { in: extraAdminSources } } })
  }
  if (createdTxtIds.length > 0) {
    await prisma.adminAnnotationResult.deleteMany({
      where: { sourceId: { in: createdTxtIds }, labelType: 0 },
    })
    await prisma.annotationResult.deleteMany({ where: { dataId: { in: createdTxtIds } } })
  }
  if (tempUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: tempUserIds } } })
  }
  for (const name of COUNTER_NAMES) {
    const userId = userIds[name]!
    const before = countersBefore.get(name) ?? null
    if (before === null) {
      await prisma.salaryCounter.deleteMany({ where: { userId } })
    } else {
      await prisma.salaryCounter.upsert({
        where: { userId },
        create: { userId, annotatedCount: before },
        update: { annotatedCount: before },
      })
    }
  }
  if (createdTxtIds.length > 0) await prisma.dataPose.deleteMany({ where: { txtId: { in: createdTxtIds } } })
  if (createdVideos.length > 0) await prisma.dataVideo.deleteMany({ where: { videoId: { in: createdVideos } } })
  await app.close()
  await disconnectDatabase()
})

describe('管理员抄送待办与终判', () => {
  it('无 canHandleConfuse 的标注员不能看待办；管理员能看到来源编号、类型、五票原始结果', async () => {
    const denied = await listAdmin(cookies.annotator!)
    expect(denied.statusCode).toBe(403)
    const res = await listAdmin(cookies.admin!)
    expect(res.statusCode).toBe(200)
    const body = res.json() as ReviewListResponse
    expect(body.labels).toEqual([...POSE_LABELS])
    const item = body.items.find((entry) => entry.sourceId === windowResolve.txtId)
    expect(item).toMatchObject({
      labelType: 0,
      labelTypeName: '姿态',
      filledSlots: 5,
      adminResult: null,
    })
    expect(item?.votes).toHaveLength(5)
    expect(item?.voteSummary).toHaveLength(5)
  })

  it('管理员终判写入独立表且原五票/计件不变；重复终判被拒绝，已处理列表显示结果', async () => {
    const before = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: windowResolve.txtId } })
    const adminSalaryBefore = await salaryOf('admin')
    const finalLabel = POSE_LABELS[8]!
    const saved = await decide(cookies.admin!, { labelType: 0, sourceId: windowResolve.txtId, finalLabel })
    expect(saved.statusCode).toBe(201)
    const adminResultId = (saved.json() as { adminResult: { adminResultId: string } }).adminResult.adminResultId
    const adminRow = await prisma.adminAnnotationResult.findUniqueOrThrow({ where: { adminResultId } })
    expect(adminRow).toMatchObject({ labelType: 0, sourceId: windowResolve.txtId, finalLabel, handledByUserId: userIds.admin })
    const after = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: windowResolve.txtId } })
    // 抄送等待终判时 label 为 NULL；管理员终判后同步到 annotation_result.label，作为当前最终标签快照。
    expect(before.label).toBeNull()
    expect(after.label).toBe(finalLabel)
    expect(after.labeler1).toBe(before.labeler1)
    expect(after.labeler2).toBe(before.labeler2)
    expect(after.labeler3).toBe(before.labeler3)
    expect(after.labeler4).toBe(before.labeler4)
    expect(after.labeler5).toBe(before.labeler5)
    expect(after.isConfuse).toBe(true)
    expect(after.confuseAt?.getTime()).toBe(before.confuseAt?.getTime())
    expect(await salaryOf('admin')).toBe(adminSalaryBefore)

    const pending = (await listAdmin(cookies.admin!)).json() as ReviewListResponse
    expect(pending.items.some((entry) => entry.sourceId === windowResolve.txtId)).toBe(false)
    const handled = (await listAdmin(cookies.admin!, 'handled')).json() as ReviewListResponse
    const item = handled.items.find((entry) => entry.sourceId === windowResolve.txtId)
    expect(item?.adminResult).toMatchObject({ finalLabel, handledBy: { username: 'admin' } })

    const duplicate = await decide(cookies.admin!, { labelType: 0, sourceId: windowResolve.txtId, finalLabel: POSE_LABELS[0] })
    expect(duplicate.statusCode).toBe(409)
    expect(duplicate.json()).toMatchObject({ error: 'CASE_ALREADY_HANDLED' })
    // 被拒绝的重复终判不能改写已生效的最终标签。
    expect((await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: windowResolve.txtId } })).label).toBe(finalLabel)

    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'admin_annotation_result', entityId: adminResultId, action: 'INSERT' },
    })
    expect(audit?.actorUserId).toBe(userIds.admin)
    expect((audit?.newRow as { final_label?: string } | null)?.final_label).toBe(finalLabel)
  })

  it('两个管理员并发终判同一案件只成功一人，另一人 409', async () => {
    const [adminRes, superRes] = await Promise.all([
      decide(cookies.admin!, { labelType: 0, sourceId: windowConcurrent.txtId, finalLabel: POSE_LABELS[6] }),
      decide(cookies.superadmin!, { labelType: 0, sourceId: windowConcurrent.txtId, finalLabel: POSE_LABELS[7] }),
    ])
    expect([adminRes.statusCode, superRes.statusCode].sort((a, b) => a - b)).toEqual([201, 409])
    const conflict = adminRes.statusCode === 409 ? adminRes : superRes
    expect(conflict.json()).toMatchObject({ error: 'CASE_ALREADY_HANDLED' })
    expect(await prisma.adminAnnotationResult.count({ where: { labelType: 0, sourceId: windowConcurrent.txtId } })).toBe(1)
  })

  it('没有抄送标记或未满 5 票的窗口不能终判；音频类型/非法标签拒绝', async () => {
    const notEligible = await decide(cookies.admin!, {
      labelType: 0,
      sourceId: windowDirect.txtId,
      finalLabel: POSE_LABELS[0],
    })
    expect(notEligible.statusCode).toBe(409)
    expect(notEligible.json()).toMatchObject({ error: 'CASE_NOT_ELIGIBLE' })
    const unknown = await decide(cookies.admin!, {
      labelType: 0,
      sourceId: windowResolve.txtId,
      finalLabel: '不是标签',
    })
    expect(unknown.statusCode).toBe(400)
    expect(unknown.json()).toMatchObject({ error: 'INVALID_LABEL' })
    const audio = await decide(cookies.admin!, {
      labelType: 1,
      sourceId: windowResolve.txtId,
      finalLabel: POSE_LABELS[0],
    })
    expect(audio.statusCode).toBe(400)
    expect(audio.json()).toMatchObject({ error: 'LABEL_TYPE_UNSUPPORTED' })
  })
})

describe('共享审计与注销保护', () => {
  it('应用写入带 actor；直接 SQL 改标注仍记录旧/新值且 actor 为空；审计表不可 UPDATE/DELETE', async () => {
    const resultRow = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: windowDirect.txtId } })
    const inserted = await prisma.auditLog.findFirst({
      where: { entityType: 'annotation_result', entityId: resultRow.resultId, action: 'INSERT' },
    })
    expect(inserted?.actorUserId).toBe(userIds.labeler_1)
    await prisma.$executeRaw`UPDATE annotation_result SET labeler_1 = ${POSE_LABELS[1]} WHERE data_id = ${windowDirect.txtId}`
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'annotation_result', entityId: resultRow.resultId, action: 'UPDATE' },
      orderBy: { auditId: 'desc' },
    })
    expect(audit?.actorUserId).toBeNull()
    const oldRow = audit?.oldRow as { labeler_1?: string } | null
    const newRow = audit?.newRow as { labeler_1?: string } | null
    expect(oldRow?.labeler_1).toBe(POSE_LABELS[0])
    expect(newRow?.labeler_1).toBe(POSE_LABELS[1])
    await expect(
      prisma.$executeRaw`UPDATE audit_log SET entity_id = 'tampered' WHERE audit_id = ${Number(audit!.auditId)}`,
    ).rejects.toThrow()
    await expect(
      prisma.$executeRaw`DELETE FROM audit_log WHERE audit_id = ${Number(audit!.auditId)}`,
    ).rejects.toThrow()
  })

  it('有冻结五人票或处理过管理员终判的账号拒绝注销，保留用户与证据', async () => {
    const annotatorRole = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
    const adminRole = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'admin' } })
    const frozenUser = await prisma.user.create({
      data: {
        username: `${prefix}_frozen`,
        displayName: '冻结票测试账号',
        passwordHash: 'test-not-a-real-password-hash',
        roleId: annotatorRole.roleId,
      },
      select: { userId: true },
    })
    const adminHandler = await prisma.user.create({
      data: {
        username: `${prefix}_handler`,
        displayName: '终判处理测试账号',
        passwordHash: 'test-not-a-real-password-hash',
        roleId: adminRole.roleId,
      },
      select: { userId: true },
    })
    tempUserIds.push(frozenUser.userId, adminHandler.userId)
    const now = new Date()
    await prisma.annotationResult.create({
      data: {
        dataId: windowFreezeDelete.txtId,
        labeler1: POSE_LABELS[0], labeler1At: now, labeler1UpdatedAt: now, labeler1UserId: frozenUser.userId,
        labeler2: POSE_LABELS[1], labeler2At: now, labeler2UpdatedAt: now, labeler2UserId: userIds.labeler_2!,
        labeler3: POSE_LABELS[2], labeler3At: now, labeler3UpdatedAt: now, labeler3UserId: userIds.labeler_3!,
        labeler4: POSE_LABELS[3], labeler4At: now, labeler4UpdatedAt: now, labeler4UserId: userIds.labeler_4!,
        labeler5: POSE_LABELS[4], labeler5At: now, labeler5UpdatedAt: now, labeler5UserId: userIds.labeler_5!,
        isConfuse: true,
        confuseAt: now,
      },
    })
    const frozenDelete = await app.inject({
      method: 'DELETE',
      url: '/api/auth/me',
      headers: auth(cookieFor(frozenUser.userId)),
    })
    expect(frozenDelete.statusCode).toBe(409)
    expect(frozenDelete.json()).toMatchObject({ error: 'ACCOUNT_HAS_FROZEN_VOTES' })
    expect(await prisma.user.findUnique({ where: { userId: frozenUser.userId } })).not.toBeNull()

    const handledSource = `${prefix}_handled-source`
    extraAdminSources.push(handledSource)
    await prisma.adminAnnotationResult.create({
      data: {
        labelType: 1,
        sourceId: handledSource,
        finalLabel: POSE_LABELS[0],
        handledByUserId: adminHandler.userId,
      },
    })
    const handledDelete = await app.inject({
      method: 'DELETE',
      url: '/api/auth/me',
      headers: auth(cookieFor(adminHandler.userId)),
    })
    expect(handledDelete.statusCode).toBe(409)
    expect(handledDelete.json()).toMatchObject({ error: 'ACCOUNT_HAS_ADMIN_DECISIONS' })
    expect(await prisma.user.findUnique({ where: { userId: adminHandler.userId } })).not.toBeNull()
  })
})
