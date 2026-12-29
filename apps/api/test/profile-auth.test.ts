/**
 * 模块：个人主页账户接口测试（个人主页第一版）
 * 职责：覆盖修改密码、注销账号的鉴权、输入校验、Cookie 清除，以及硬删除本人结果/计数/账号并保留 data_pose 与其他用户记录。
 * 边界：使用真实 PostgreSQL 与临时账号/临时数据行，不删除开发账号；不测试全局会话吊销或管理员注销他人。
 * 关联：apps/api/src/routes/auth.ts、apps/api/src/auth/password.ts；个人主页第一版（2026-12-23）。
 */
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { hashPassword, verifyPassword } from '../src/auth/password.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

let app: FastifyInstance
const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
const userIds: string[] = []
const dataIds: string[] = []
const videoIds: number[] = []

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

function setCookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  return Array.isArray(raw) ? raw.join(';') : String(raw ?? '')
}

async function login(username: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
}

async function createTestUser(label: string, password: string) {
  const username = `profile_test_${label}_${suffix}`
  if (username.length > 64) throw new Error(`test username too long: ${username}`)
  const role = await prisma.role.findUniqueOrThrow({ where: { roleCode: 'annotator' } })
  const user = await prisma.user.create({
    data: {
      username,
      displayName: `个人主页测试${label}`,
      roleId: role.roleId,
      passwordHash: await hashPassword(password),
    },
  })
  userIds.push(user.userId)
  return user
}

async function createTestData(label: string) {
  const txtId = `profile_test_data_${label}_${suffix}`
  if (txtId.length > 64) throw new Error(`test data id too long: ${txtId}`)
  const video = await prisma.dataVideo.create({
    data: {
      rawVideo: `profile_auth_${label}_${suffix}.mp4`,
      startSeconds: 0,
      endSeconds: 2,
      filePath: `test://profile-auth/${label}-${suffix}.mp4`,
      url: `test://profile-auth/${label}-${suffix}.mp4`,
      petSize: 'small',
      segmentSeconds: 2,
    },
  })
  videoIds.push(video.videoId)
  const data = await prisma.dataPose.create({
    data: {
      txtId,
      sourceTable: 'profile_auth_test',
      startMs: 0n,
      endMs: 2000n,
      videoUrl: `test://profile-auth/${label}`,
      videoId: video.videoId,
    },
  })
  dataIds.push(data.txtId)
  return data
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

describe('个人主页账户操作', () => {
  it('修改密码与注销账号都需要有效会话', async () => {
    const change = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      payload: { currentPassword: 'old-password', newPassword: 'new-password' },
    })
    expect(change.statusCode).toBe(401)
    expect(change.json()).toMatchObject({ error: 'UNAUTHENTICATED' })

    const remove = await app.inject({ method: 'DELETE', url: '/api/auth/me' })
    expect(remove.statusCode).toBe(401)
    expect(remove.json()).toMatchObject({ error: 'UNAUTHENTICATED' })
  })

  it('修改密码校验当前密码与新密码，成功后清当前 Cookie，旧密码失效、新密码可登录', async () => {
    const oldPassword = 'OldPass_12345'
    const newPassword = 'NewPass_67890'
    const user = await createTestUser('pw', oldPassword)
    const cookie = cookieOf(await login(user.username, oldPassword))
    expect(cookie).toContain('nine_axis_session=')

    const wrongCurrent = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie },
      payload: { currentPassword: 'wrong-current', newPassword },
    })
    expect(wrongCurrent.statusCode).toBe(400)
    expect(wrongCurrent.json()).toMatchObject({ error: 'INVALID_CURRENT_PASSWORD' })

    const tooShort = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie },
      payload: { currentPassword: oldPassword, newPassword: '123' },
    })
    expect(tooShort.statusCode).toBe(400)
    expect(tooShort.json()).toMatchObject({ error: 'INVALID_INPUT' })

    const samePassword = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie },
      payload: { currentPassword: oldPassword, newPassword: oldPassword },
    })
    expect(samePassword.statusCode).toBe(400)
    expect(samePassword.json()).toMatchObject({ error: 'NEW_PASSWORD_SAME' })

    const changed = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie },
      payload: { currentPassword: oldPassword, newPassword },
    })
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toEqual({ ok: true })
    expect(JSON.stringify(changed.json())).not.toContain('passwordHash')
    const setCookie = setCookieOf(changed)
    expect(setCookie).toContain('nine_axis_session=;')
    expect(setCookie).toContain('Max-Age=0')

    const updated = await prisma.user.findUniqueOrThrow({ where: { userId: user.userId } })
    expect(await verifyPassword(newPassword, updated.passwordHash)).toBe(true)
    expect(await verifyPassword(oldPassword, updated.passwordHash)).toBe(false)
    expect((await login(user.username, oldPassword)).statusCode).toBe(401)
    expect((await login(user.username, newPassword)).statusCode).toBe(200)
  })

  it('注销账号在事务中删除本人 user/annotation_result/salary_counter，保留 data 与其他用户记录', async () => {
    const password = 'DeletePass_123'
    const user = await createTestUser('del', password)
    const control = await createTestUser('keep', 'KeepPass_123')
    const cookie = cookieOf(await login(user.username, password))
    const dataMine = await createTestData('mine')
    const dataControl = await createTestData('control')

    await prisma.annotationResult.create({
      data: { dataId: dataMine.txtId, annotatorId: user.userId, label: '站' },
    })
    await prisma.annotationResult.create({
      data: { dataId: dataControl.txtId, annotatorId: control.userId, label: '走' },
    })
    await prisma.salaryCounter.create({ data: { userId: user.userId, annotatedCount: 1 } })
    await prisma.salaryCounter.create({ data: { userId: control.userId, annotatedCount: 1 } })

    const removed = await app.inject({ method: 'DELETE', url: '/api/auth/me', headers: { cookie } })
    expect(removed.statusCode).toBe(200)
    expect(removed.json()).toEqual({ ok: true })
    const setCookie = setCookieOf(removed)
    expect(setCookie).toContain('nine_axis_session=;')
    expect(setCookie).toContain('Max-Age=0')

    expect(await prisma.user.findUnique({ where: { userId: user.userId } })).toBeNull()
    expect(await prisma.annotationResult.findUnique({ where: { dataId: dataMine.txtId } })).toBeNull()
    expect(await prisma.salaryCounter.findUnique({ where: { userId: user.userId } })).toBeNull()

    // data 是公共待标/已标素材，不随用户删除；结果消失后该 data 回到未标注状态。
    expect(await prisma.dataPose.findUnique({ where: { txtId: dataMine.txtId } })).not.toBeNull()
    expect((await login(user.username, password)).statusCode).toBe(401)

    // 其他人的账号、标注结果、计数与 data 不受影响。
    expect(await prisma.user.findUnique({ where: { userId: control.userId } })).not.toBeNull()
    expect(await prisma.annotationResult.findUnique({ where: { dataId: dataControl.txtId } })).not.toBeNull()
    expect((await prisma.salaryCounter.findUnique({ where: { userId: control.userId } }))?.annotatedCount).toBe(1)
    expect(await prisma.dataPose.findUnique({ where: { txtId: dataControl.txtId } })).not.toBeNull()

    // 同一旧 Cookie 已找不到用户，再访问 /me 返回 401。
    const meAfterDelete = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
    expect(meAfterDelete.statusCode).toBe(401)
  })
})
