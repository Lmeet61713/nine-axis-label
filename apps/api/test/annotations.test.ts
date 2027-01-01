/**
 * 模块：五人标注并发/冻结/众数写入与列表投影测试（五人众数抄送 · 2027-01-02）
 * 职责：覆盖所有 can_label 账号可标注、动态最小空列、首次占列计件、改标签不重复计数、old token 409 与并发改标签、同账号并发不双占、满五票冻结、众数≤2抄送/≥3多数定稿、列表按 user_id 投影、查看他人结果权限对 otherAnnotations 的控制与活动统计。
 * 边界：使用真实 PostgreSQL 与 seed 的 labeler_1..5 / annotator / admin / superadmin 账号；只创建临时 data_video/data_pose 窗口并在结束后清理，快照恢复 salary_counter，不动真实 227 条窗口与已有标注；审计只增、不清理。
 * 关联：routes/pose-annotations.ts、routes/pose-clips.ts、auth/annotationState.ts、auth/labelerSlot.ts、auth/activity.ts、split/txt.ts；ADR-0019、ADR-0022、ADR-0025。
 */
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { seedDevAccounts } from '../src/auth/seed-dev-accounts.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { POSE_LABELS } from '../src/split/txt.ts'

interface PoseClipsResponse {
  labels: string[]
  items: Array<{
    videoId: number
  annotation: {
    label: string | null
    annotatedAt: string
    updatedAt: string
    mine: boolean
      slotNo: number
      annotatorDisplayName: string | null
    } | null
    nextSlot: number | null
    filledSlots: number
    isConfuse: boolean
    voteState: 'collecting' | 'final' | 'confused' | 'resolved'
    finalLabel: string | null
    finalizedBy: 'majority' | 'admin' | null
    otherAnnotations: Array<{
      slotNo: number
      label: string
      annotatedAt: string
      annotatorDisplayName: string
    }>
  }>
}

const GROUP_SECONDS = 10
const GROUP_PET_SIZE = 'small'
const prefix = `pose_annotation_test_${randomUUID().replaceAll('-', '').slice(0, 10)}`
const LABELER_NAMES = ['labeler_1', 'labeler_2', 'labeler_3', 'labeler_4', 'labeler_5'] as const
const COUNTER_ACCOUNTS = [...LABELER_NAMES, 'annotator', 'admin'] as const
type CounterAccount = (typeof COUNTER_ACCOUNTS)[number]

let app: FastifyInstance
let windowAnnotated = 0
let windowRace = 0
let windowEmpty = 0
let windowWithoutPose = 0
let windowAdmin = 0
let windowMajority = 0
let windowSameUserRace = 0
const createdVideoIds: number[] = []
const createdTxtIds: string[] = []
const userIds: Record<CounterAccount | 'superadmin', string> = {
  labeler_1: '',
  labeler_2: '',
  labeler_3: '',
  labeler_4: '',
  labeler_5: '',
  annotator: '',
  admin: '',
  superadmin: '',
}
const countersBefore: Record<CounterAccount, number | null> = {
  labeler_1: null,
  labeler_2: null,
  labeler_3: null,
  labeler_4: null,
  labeler_5: null,
  annotator: null,
  admin: null,
}
const cookies: Record<CounterAccount | 'superadmin', string> = {
  labeler_1: '',
  labeler_2: '',
  labeler_3: '',
  labeler_4: '',
  labeler_5: '',
  annotator: '',
  admin: '',
  superadmin: '',
}
let activityBaseline = 0

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function put(cookie: string, videoId: number | string, label: unknown, slotNo?: unknown, expectedUpdatedAt?: unknown) {
  const payload: Record<string, unknown> = { label }
  if (slotNo !== undefined) payload.slotNo = slotNo
  if (expectedUpdatedAt !== undefined) payload.expectedUpdatedAt = expectedUpdatedAt
  return app.inject({
    method: 'PUT',
    url: `/api/pose/clips/${videoId}/annotation`,
    headers: cookie ? { cookie } : {},
    payload,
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

async function activityTotal(cookie: string): Promise<number> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/auth/me/activity',
    headers: { cookie },
  })
  expect(res.statusCode).toBe(200)
  return (res.json() as { total: number }).total
}

async function counterOf(name: CounterAccount): Promise<number | null> {
  const counter = await prisma.salaryCounter.findUnique({
    where: { userId: userIds[name] },
    select: { annotatedCount: true },
  })
  return counter?.annotatedCount ?? null
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  await seedDevAccounts()

  const accounts = await prisma.user.findMany({
    where: { username: { in: [...COUNTER_ACCOUNTS, 'superadmin'] } },
    select: { userId: true, username: true },
  })
  const userIdOf = (username: string): string => {
    const user = accounts.find((item) => item.username === username)
    if (!user) throw new Error(`缺少开发账号 ${username}`)
    return user.userId
  }
  for (const name of [...COUNTER_ACCOUNTS, 'superadmin'] as const) {
    userIds[name] = userIdOf(name)
    cookies[name] = cookieFor(userIds[name])
    if ((COUNTER_ACCOUNTS as readonly string[]).includes(name)) {
      const counter = await prisma.salaryCounter.findUnique({
        where: { userId: userIds[name] },
        select: { annotatedCount: true },
      })
      countersBefore[name as CounterAccount] = counter?.annotatedCount ?? null
    }
  }
  activityBaseline = await activityTotal(cookies.labeler_1)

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
  const createPose = async (videoId: number, tag: string) => {
    const txtId = `${prefix}_${tag}`
    createdTxtIds.push(txtId)
    await prisma.dataPose.create({
      data: {
        txtId,
        sourceTable: `${prefix}.csv`,
        startMs: 0n,
        endMs: BigInt(GROUP_SECONDS * 1000),
        videoUrl: `C:\\pose-annotation-test\\${prefix}_${tag}.mp4`,
        videoId,
      },
    })
  }

  windowAnnotated = await createVideo(0)
  windowRace = await createVideo(GROUP_SECONDS)
  windowEmpty = await createVideo(GROUP_SECONDS * 2)
  windowWithoutPose = await createVideo(GROUP_SECONDS * 3)
  windowAdmin = await createVideo(GROUP_SECONDS * 4)
  windowMajority = await createVideo(GROUP_SECONDS * 5)
  windowSameUserRace = await createVideo(GROUP_SECONDS * 6)
  await createPose(windowAnnotated, 'w0')
  await createPose(windowRace, 'w1')
  await createPose(windowEmpty, 'w2')
  await createPose(windowAdmin, 'w3')
  await createPose(windowMajority, 'w4')
  await createPose(windowSameUserRace, 'w5')
})

afterAll(async () => {
  if (createdTxtIds.length > 0) {
    await prisma.annotationResult.deleteMany({ where: { dataId: { in: createdTxtIds } } })
  }
  for (const name of COUNTER_ACCOUNTS) {
    const userId = userIds[name]
    if (!userId) continue
    const before = countersBefore[name]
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
  if (createdTxtIds.length > 0) {
    await prisma.dataPose.deleteMany({ where: { txtId: { in: createdTxtIds } } })
  }
  if (createdVideoIds.length > 0) {
    await prisma.dataVideo.deleteMany({ where: { videoId: { in: createdVideoIds } } })
  }
  await app.close()
  await disconnectDatabase()
})

describe('PUT /api/pose/clips/:videoId/annotation 动态空列写入', () => {
  it('未登录 401；普通管理员同样具备标注权限，可作为标注员动态占列写入', async () => {
    expect((await put('', windowAnnotated, '站')).statusCode).toBe(401)
    expect(await prisma.annotationResult.count({ where: { dataId: createdTxtIds[0]! } })).toBe(0)

    const adminRes = await put(cookies.admin, windowAdmin, POSE_LABELS[0])
    expect(adminRes.statusCode).toBe(200)
    expect(adminRes.json()).toMatchObject({ label: POSE_LABELS[0], slotNo: 1, mine: true })
    const adminRow = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[3]! },
    })
    expect(adminRow.labeler1).toBe(POSE_LABELS[0])
    expect(adminRow.labeler1UserId).toBe(userIds.admin)
    expect(await counterOf('admin')).toBe((countersBefore.admin ?? 0) + 1)
  })

  it('labeler_1 首次提交动态占最小空列 slot 1，并写 labeler_1_user_id 与 salary_counter +1', async () => {
    const res = await put(cookies.labeler_1, windowAnnotated, ` ${POSE_LABELS[0]} `)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ videoId: windowAnnotated, label: POSE_LABELS[0], mine: true, slotNo: 1 })

    const result = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[0]! } })
    expect(result.labeler1).toBe(POSE_LABELS[0])
    expect(result.labeler1At).toBeTruthy()
    expect(result.labeler1UserId).toBe(userIds.labeler_1)
    expect(result.labeler2).toBeNull()
    expect(await counterOf('labeler_1')).toBe((countersBefore.labeler_1 ?? 0) + 1)
  })

  it('labeler_1 改标签只更新自己的 slot 1，不重复计数；同标签幂等', async () => {
    const before = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { labeler1At: true, labeler1UpdatedAt: true },
    })
    const changed = await put(
      cookies.labeler_1,
      windowAnnotated,
      POSE_LABELS[2],
      undefined,
      before.labeler1UpdatedAt!.toISOString(),
    )
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ label: POSE_LABELS[2], slotNo: 1 })
    expect((await put(cookies.labeler_1, windowAnnotated, POSE_LABELS[2])).statusCode).toBe(200)
    expect(await counterOf('labeler_1')).toBe((countersBefore.labeler_1 ?? 0) + 1)
    const result = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { labeler1: true, labeler1At: true, labeler1UpdatedAt: true },
    })
    expect(result.labeler1).toBe(POSE_LABELS[2])
    // 改标签不改变首次完成时间，只推进最近修改 token。
    expect(result.labeler1At?.getTime()).toBe(before.labeler1At?.getTime())
    expect(result.labeler1UpdatedAt?.getTime()).toBeGreaterThan(before.labeler1UpdatedAt!.getTime())
  })

  it('旧 annotator 账号与 labeler 同身份，可写并动态占下一个空列 slot 2', async () => {
    const res = await put(cookies.annotator, windowAnnotated, POSE_LABELS[1])
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ label: POSE_LABELS[1], slotNo: 2 })
    const result = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[0]! } })
    expect(result.labeler2).toBe(POSE_LABELS[1])
    expect(result.labeler2UserId).toBe(userIds.annotator)
    expect(await counterOf('annotator')).toBe((countersBefore.annotator ?? 0) + 1)
  })

  it('labeler_2..4 依次占满 slot 3..5，第 6 个标注员 labeler_5 得到 409 WINDOW_FULL', async () => {
    const names = ['labeler_2', 'labeler_3', 'labeler_4'] as const
    const labels = [POSE_LABELS[3], POSE_LABELS[4], POSE_LABELS[5]] as const
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index]!
      const res = await put(cookies[name], windowAnnotated, labels[index]!)
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ label: labels[index], slotNo: index + 3 })
      if (index === names.length - 1) {
        expect(res.json()).toMatchObject({ isConfuse: true, voteState: 'confused', finalLabel: null })
      }
      expect(await counterOf(name)).toBe((countersBefore[name] ?? 0) + 1)
    }
    const result = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[0]! } })
    expect(result.labeler1).toBe(POSE_LABELS[2])
    expect(result.labeler2).toBe(POSE_LABELS[1])
    expect(result.labeler3).toBe(POSE_LABELS[3])
    expect(result.labeler4).toBe(POSE_LABELS[4])
    expect(result.labeler5).toBe(POSE_LABELS[5])
    expect(result.labeler1UserId).toBe(userIds.labeler_1)
    expect(result.labeler2UserId).toBe(userIds.annotator)
    expect(result.labeler3UserId).toBe(userIds.labeler_2)
    expect(result.labeler4UserId).toBe(userIds.labeler_3)
    expect(result.labeler5UserId).toBe(userIds.labeler_4)
    expect(result.isConfuse).toBe(true)
    expect(result.confuseAt).toBeTruthy()
    // 满五票最高众数只有 2：进入管理员抄送，导出用 label 保持 NULL，直到管理员终判。
    expect(result.label).toBeNull()

    const full = await put(cookies.labeler_5, windowAnnotated, POSE_LABELS[0])
    expect(full.statusCode).toBe(409)
    expect(full.json()).toMatchObject({ error: 'WINDOW_FULL' })
    expect(await counterOf('labeler_5')).toBe(countersBefore.labeler_5)
  })

  it('满 5 票后冻结：本人改标签返回 WINDOW_FROZEN，同标签幂等重试仍成功且不写库', async () => {
    const before = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[0]! },
      select: { labeler1: true, labeler1At: true, labeler1UpdatedAt: true, isConfuse: true },
    })
    const blocked = await put(
      cookies.labeler_1,
      windowAnnotated,
      POSE_LABELS[0],
      undefined,
      before.labeler1UpdatedAt!.toISOString(),
    )
    expect(blocked.statusCode).toBe(409)
    expect(blocked.json()).toMatchObject({ error: 'WINDOW_FROZEN' })
    const same = await put(cookies.labeler_1, windowAnnotated, POSE_LABELS[2])
    expect(same.statusCode).toBe(200)
    expect(same.json()).toMatchObject({ voteState: 'confused', isConfuse: true })
    const after = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[0]! } })
    expect(after.labeler1).toBe(before.labeler1)
    expect(after.labeler1At?.getTime()).toBe(before.labeler1At?.getTime())
    expect(after.labeler1UpdatedAt?.getTime()).toBe(before.labeler1UpdatedAt?.getTime())
    expect(await counterOf('labeler_1')).toBe((countersBefore.labeler_1 ?? 0) + 1)
  })

  it('非法标签/编号/槽位 400，没有 data_pose 的窗口 404', async () => {
    const badLabel = await put(cookies.labeler_1, windowAnnotated, '飞行')
    expect(badLabel.statusCode).toBe(400)
    expect(badLabel.json()).toMatchObject({ error: 'INVALID_LABEL' })
    expect((await put(cookies.labeler_1, windowAnnotated, '   ')).statusCode).toBe(400)

    const badId = await put(cookies.labeler_1, 'abc', POSE_LABELS[0])
    expect(badId.statusCode).toBe(400)
    expect(badId.json()).toMatchObject({ error: 'INVALID_VIDEO_ID' })

    for (const badSlot of [0, 6, 'two', 1.5]) {
      const res = await put(cookies.labeler_1, windowEmpty, POSE_LABELS[0], badSlot)
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: 'INVALID_SLOT' })
    }

    const noPose = await put(cookies.labeler_1, windowWithoutPose, POSE_LABELS[0])
    expect(noPose.statusCode).toBe(404)
    expect(noPose.json()).toMatchObject({ error: 'CLIP_NOT_FOUND' })
  })

  it('显式期望列被占返回 409 SLOT_LOCKED，不带槽位重试自动占下一个空列', async () => {
    const first = await put(cookies.labeler_1, windowRace, POSE_LABELS[6])
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ slotNo: 1 })

    const locked = await put(cookies.labeler_2, windowRace, POSE_LABELS[7], 1)
    expect(locked.statusCode).toBe(409)
    expect(locked.json()).toMatchObject({ error: 'SLOT_LOCKED' })

    const retry = await put(cookies.labeler_2, windowRace, POSE_LABELS[7])
    expect(retry.statusCode).toBe(200)
    expect(retry.json()).toMatchObject({ slotNo: 2, label: POSE_LABELS[7] })
  })

  it('改本人标签的旧 token 被拒绝为 409 且不覆盖；携带当前 token 才成功、不重复计件', async () => {
    const before = await prisma.annotationResult.findUniqueOrThrow({
      where: { dataId: createdTxtIds[1]! },
      select: { labeler1: true, labeler1UpdatedAt: true },
    })
    const counterBefore = await counterOf('labeler_1')
    const stale = await put(
      cookies.labeler_1,
      windowRace,
      POSE_LABELS[0],
      undefined,
      '2000-01-01T00:00:00.000Z',
    )
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({ error: 'ANNOTATION_OUT_OF_DATE' })
    const unchanged = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[1]! } })
    expect(unchanged.labeler1).toBe(before.labeler1)
    expect(unchanged.labeler1UpdatedAt?.getTime()).toBe(before.labeler1UpdatedAt?.getTime())
    const saved = await put(
      cookies.labeler_1,
      windowRace,
      POSE_LABELS[8],
      undefined,
      before.labeler1UpdatedAt!.toISOString(),
    )
    expect(saved.statusCode).toBe(200)
    expect(saved.json()).toMatchObject({ label: POSE_LABELS[8], slotNo: 1, filledSlots: 2 })
    expect(await counterOf('labeler_1')).toBe(counterBefore)
  })

  it('同一账号并发请求不同 slotNo/标签也只占一列，另一个请求 409', async () => {
    const [first, second] = await Promise.all([
      put(cookies.labeler_4, windowSameUserRace, POSE_LABELS[0], 1),
      put(cookies.labeler_4, windowSameUserRace, POSE_LABELS[1], 2),
    ])
    const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b)
    expect(statuses).toEqual([200, 409])
    const conflict = first.statusCode === 409 ? first : second
    expect(conflict.json()).toMatchObject({ error: 'ANNOTATION_OUT_OF_DATE' })
    const row = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[5]! } })
    const ownedSlots = [1, 2, 3, 4, 5].filter((slot) => {
      const key = `labeler${slot}UserId` as keyof typeof row
      return row[key] === userIds.labeler_4
    })
    expect(ownedSlots).toHaveLength(1)
  })

  it('不同标注员并发首次写同一新窗口时都成功，各自占不同列、各计一次', async () => {
    const [first, second] = await Promise.all([
      put(cookies.labeler_2, windowEmpty, POSE_LABELS[6]),
      put(cookies.labeler_3, windowEmpty, POSE_LABELS[7]),
    ])
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    const slots = [first.json().slotNo, second.json().slotNo].sort((a, b) => a - b)
    expect(slots).toEqual([1, 2])

    const result = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[2]! } })
    const filled = [result.labeler1, result.labeler2].filter((value) => value !== null)
    expect(filled.sort()).toEqual([POSE_LABELS[6], POSE_LABELS[7]].sort())
    expect([result.labeler1UserId, result.labeler2UserId].filter(Boolean).sort()).toEqual(
      [userIds.labeler_2, userIds.labeler_3].sort(),
    )
  })

  it('五人最高众数 3 直接多数定稿，不抄送、不写管理员表；列表返回终判标签', async () => {
    const submissions = [
      ['labeler_5', POSE_LABELS[0]],
      ['annotator', POSE_LABELS[0]],
      ['admin', POSE_LABELS[0]],
      ['labeler_2', POSE_LABELS[1]],
      ['labeler_3', POSE_LABELS[2]],
    ] as const
    for (const [name, label] of submissions) {
      const res = await put(cookies[name], windowMajority, label)
      expect(res.statusCode).toBe(200)
    }
    const row = await prisma.annotationResult.findUniqueOrThrow({ where: { dataId: createdTxtIds[4]! } })
    expect(row.isConfuse).toBe(false)
    expect(row.confuseAt).toBeNull()
    // 满五票最高众数 3：同一事务把多数标签写入 annotation_result.label，供后续导出直接使用。
    expect(row.label).toBe(POSE_LABELS[0])
    expect(await prisma.adminAnnotationResult.count({ where: { labelType: 0, sourceId: createdTxtIds[4]! } })).toBe(0)
    const body = await listGroup(cookies.labeler_5)
    const item = body.items.find((entry) => entry.videoId === windowMajority)
    expect(item).toMatchObject({ voteState: 'final', finalLabel: POSE_LABELS[0], finalizedBy: 'majority', filledSlots: 5 })
  })
})

describe('GET /api/pose/clips 统一身份与 user_id 投影', () => {
  it('labeler_1 看到本人 slot 1 结果；已写窗口 nextSlot=null，未写窗口取最小空列', async () => {
    const body = await listGroup(cookies.labeler_1)
    expect(body.labels).toEqual([...POSE_LABELS])
    const own = body.items.find((item) => item.videoId === windowAnnotated)
    expect(own?.annotation).toMatchObject({
      label: POSE_LABELS[2],
      mine: true,
      slotNo: 1,
      annotatorDisplayName: null,
    })
    expect(own?.nextSlot).toBeNull()
    expect(own?.filledSlots).toBe(5)
    expect(own?.otherAnnotations).toEqual([])

    const empty = body.items.find((item) => item.videoId === windowEmpty)
    expect(empty?.annotation).toBeNull()
    expect(empty?.nextSlot).toBe(3)
    expect(empty?.filledSlots).toBe(2)
  })

  it('旧 annotator 账号按 user_id 找到自己 slot 2 的结果，看不到他人标签', async () => {
    const body = await listGroup(cookies.annotator)
    const row = body.items.find((item) => item.videoId === windowAnnotated)
    expect(row?.annotation).toMatchObject({ label: POSE_LABELS[1], mine: true, slotNo: 2 })
    expect(row?.nextSlot).toBeNull()
    expect(row?.otherAnnotations).toEqual([])
  })

  it('普通管理员默认可见其他列标签与账号显示名（查看他人结果默认开启）', async () => {
    const body = await listGroup(cookies.admin)
    const row = body.items.find((item) => item.videoId === windowAnnotated)
    expect(row?.annotation).toBeNull()
    expect(row?.nextSlot).toBeNull()
    expect(row?.filledSlots).toBe(5)
    expect(
      row?.otherAnnotations.map((item) => `${item.slotNo}:${item.label}:${item.annotatorDisplayName}`),
    ).toEqual([
      `1:${POSE_LABELS[2]}:标注员1`,
      `2:${POSE_LABELS[1]}:标注员`,
      `3:${POSE_LABELS[3]}:标注员2`,
      `4:${POSE_LABELS[4]}:标注员3`,
      `5:${POSE_LABELS[5]}:标注员4`,
    ])
  })

  it('super_admin 可见其他列标签与实际账号显示名；可写窗口给出最小空列', async () => {
    const body = await listGroup(cookies.superadmin)
    const row = body.items.find((item) => item.videoId === windowAnnotated)
    expect(row?.annotation).toBeNull()
    expect(row?.nextSlot).toBeNull()
    expect(row?.filledSlots).toBe(5)
    expect(
      row?.otherAnnotations.map((item) => `${item.slotNo}:${item.label}:${item.annotatorDisplayName}`),
    ).toEqual([
      `1:${POSE_LABELS[2]}:标注员1`,
      `2:${POSE_LABELS[1]}:标注员`,
      `3:${POSE_LABELS[3]}:标注员2`,
      `4:${POSE_LABELS[4]}:标注员3`,
      `5:${POSE_LABELS[5]}:标注员4`,
    ])
    const empty = body.items.find((item) => item.videoId === windowEmpty)
    expect(empty?.nextSlot).toBe(3)
  })

  it('查看他人结果权限即时控制 otherAnnotations：管理员关闭后隐藏，标注员开启后可看其他槽位', async () => {
    const [adminRole, annotatorRole] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'admin' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } }),
    ])
    try {
      await prisma.role.update({ where: { roleId: adminRole.roleId }, data: { canViewOthersResults: false } })
      const adminRow = (await listGroup(cookies.admin)).items.find((item) => item.videoId === windowAnnotated)
      expect(adminRow?.otherAnnotations).toEqual([])

      await prisma.role.update({ where: { roleId: annotatorRole.roleId }, data: { canViewOthersResults: true } })
      const annotatorRow = (await listGroup(cookies.annotator)).items.find((item) => item.videoId === windowAnnotated)
      expect(
        annotatorRow?.otherAnnotations.map((item) => `${item.slotNo}:${item.label}:${item.annotatorDisplayName}`),
      ).toEqual([
        `1:${POSE_LABELS[2]}:标注员1`,
        `3:${POSE_LABELS[3]}:标注员2`,
        `4:${POSE_LABELS[4]}:标注员3`,
        `5:${POSE_LABELS[5]}:标注员4`,
      ])
    } finally {
      await prisma.role.update({
        where: { roleId: adminRole.roleId },
        data: { canViewOthersResults: adminRole.canViewOthersResults },
      })
      await prisma.role.update({
        where: { roleId: annotatorRole.roleId },
        data: { canViewOthersResults: annotatorRole.canViewOthersResults },
      })
    }
  })

  it('labeler_1 月度活动统计把宽表 labeler_1 写入计入今天', async () => {
    const after = await activityTotal(cookies.labeler_1)
    // labeler_1 在 windowAnnotated 与 windowRace 各留下 1 条非空 labeler_1 结果。
    expect(after).toBe(activityBaseline + 2)
  })
})
