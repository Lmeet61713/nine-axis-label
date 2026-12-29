/**
 * 模块：个人主页月度标注活动接口测试（个人主页第一版）
 * 职责：覆盖 GET /api/auth/me/activity 的登录要求、按天计数、总数/活跃天数与仅统计当前用户本人。
 * 边界：使用真实 PostgreSQL 与临时账号/数据行，测试结束清理；不依赖具体是几月几日，按接口返回的当月日序列造数据。
 * 关联：apps/api/src/auth/activity.ts、apps/api/src/routes/auth.ts；个人主页第一版（2026-12-23）。
 */
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { hashPassword } from '../src/auth/password.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

let app: FastifyInstance
let sequence = 0
const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
const userIds: string[] = []
const dataIds: string[] = []
const videoIds: number[] = []

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

async function login(username: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
}

async function createUser(label: string, password: string) {
  const username = `activity_test_${label}_${suffix}`
  if (username.length > 64) throw new Error(`test username too long: ${username}`)
  const role = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
  const user = await prisma.user.create({
    data: { username, displayName: `活动测试${label}`, roleId: role.roleId, passwordHash: await hashPassword(password) },
  })
  userIds.push(user.userId)
  return user
}

async function addAnnotation(userId: string, date: string, label: string) {
  sequence += 1
  const video = await prisma.dataVideo.create({
    data: {
      rawVideo: `activity_test_${sequence}_${suffix}.mp4`,
      startSeconds: 0,
      endSeconds: 2,
      filePath: `test://profile-activity/${sequence}-${suffix}.mp4`,
      url: `test://profile-activity/${sequence}-${suffix}.mp4`,
      petSize: 'small',
      segmentSeconds: 2,
    },
  })
  videoIds.push(video.videoId)
  const data = await prisma.dataPose.create({
    data: {
      txtId: `activity_test_data_${sequence}_${suffix}`.slice(0, 64),
      sourceTable: 'profile_activity_test',
      startMs: 0n,
      endMs: 2000n,
      videoUrl: `test://profile-activity/${sequence}`,
      videoId: video.videoId,
    },
  })
  dataIds.push(data.txtId)
  await prisma.annotationResult.create({
    data: {
      dataId: data.txtId,
      annotatorId: userId,
      label,
      // 上海中午 = UTC 04:00，避免跨日边界。
      annotatedAt: new Date(`${date}T04:00:00.000Z`),
    },
  })
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
})

afterAll(async () => {
  if (dataIds.length > 0) await prisma.annotationResult.deleteMany({ where: { dataId: { in: dataIds } } })
  if (userIds.length > 0) {
    await prisma.annotationResult.deleteMany({ where: { annotatorId: { in: userIds } } })
    await prisma.salaryCounter.deleteMany({ where: { userId: { in: userIds } } })
  }
  if (dataIds.length > 0) await prisma.dataPose.deleteMany({ where: { txtId: { in: dataIds } } })
  if (videoIds.length > 0) await prisma.dataVideo.deleteMany({ where: { videoId: { in: videoIds } } })
  if (userIds.length > 0) await prisma.user.deleteMany({ where: { userId: { in: userIds } } })
  await app.close()
  await disconnectDatabase()
})

describe('个人主页月度标注活动', () => {
  it('未登录访问活动统计返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me/activity' })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toMatchObject({ error: 'UNAUTHENTICATED' })
  })

  it('返回本月截至今天每天的数量，只统计当前用户本人的本月标注', async () => {
    const password = 'ActivityPass_123'
    const user = await createUser('mine', password)
    const other = await createUser('other', password)
    const cookie = cookieOf(await login(user.username, password))
    const otherCookie = cookieOf(await login(other.username, password))

    const emptyRes = await app.inject({ method: 'GET', url: '/api/auth/me/activity', headers: { cookie } })
    expect(emptyRes.statusCode).toBe(200)
    const empty = emptyRes.json() as {
      month: string
      monthLabel: string
      today: string
      todayDay: number
      total: number
      activeDays: number
      days: { date: string; day: number; count: number }[]
    }
    expect(empty.month).toMatch(/^\d{4}-\d{2}$/)
    expect(empty.monthLabel).toContain('年')
    expect(empty.days).toHaveLength(empty.todayDay)
    expect(empty.days.map((day) => day.day)).toEqual(Array.from({ length: empty.todayDay }, (_, index) => index + 1))
    expect(empty.total).toBe(0)
    expect(empty.activeDays).toBe(0)
    expect(empty.days.every((day) => day.count === 0)).toBe(true)

    const firstDay = empty.days[0]!
    const secondDay = empty.days[1]
    await addAnnotation(user.userId, firstDay.date, '站')
    await addAnnotation(user.userId, firstDay.date, '走')
    if (secondDay) await addAnnotation(user.userId, secondDay.date, '跑')
    await addAnnotation(other.userId, firstDay.date, '站')

    // 上个月的标注不应进入本月折线。
    const [year, month] = empty.month.split('-').map(Number)
    const previousMonth = new Date(Date.UTC(year!, month! - 2, 1))
    const previousDate = `${previousMonth.getUTCFullYear()}-${String(previousMonth.getUTCMonth() + 1).padStart(2, '0')}-01`
    await addAnnotation(user.userId, previousDate, '上个月')

    const res = await app.inject({ method: 'GET', url: '/api/auth/me/activity', headers: { cookie } })
    expect(res.statusCode).toBe(200)
    const body = res.json() as typeof empty
    expect(body.days).toHaveLength(empty.todayDay)
    expect(body.days[0]).toMatchObject({ date: firstDay.date, day: 1, count: 2 })
    expect(body.days[1]?.count ?? 0).toBe(secondDay ? 1 : 0)
    expect(body.total).toBe(secondDay ? 3 : 2)
    expect(body.activeDays).toBe(secondDay ? 2 : 1)
    expect(body.days.reduce((sum, day) => sum + day.count, 0)).toBe(body.total)

    const otherRes = await app.inject({ method: 'GET', url: '/api/auth/me/activity', headers: { cookie: otherCookie } })
    expect(otherRes.statusCode).toBe(200)
    const otherBody = otherRes.json() as typeof empty
    expect(otherBody.total).toBe(1)
    expect(otherBody.days[0]?.count).toBe(1)
  })
})
