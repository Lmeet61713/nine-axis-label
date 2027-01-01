/**
 * 模块：开发登录与超管建号测试（T04）
 * 职责：覆盖密码哈希、三个开发账号 seed、登录/错误密码/me/退出 Cookie、超管建号权限与重名拒绝。
 * 边界：依赖本机 PostgreSQL 与 .env 的 AUTH_SECRET；测试创建的 auth_test_* 用户会在结束后清理，不测试短信/限流/改密。
 * 关联：apps/api/src/routes/auth.ts、src/auth/*；开发登录方案（2026-12-22）。
 */
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { hashPassword, verifyPassword } from '../src/auth/password.ts'
import { seedDevAccounts } from '../src/auth/seed-dev-accounts.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

let app: FastifyInstance
let superadminCookie = ''
let annotatorCookie = ''
const createdUsernames: string[] = []
const createUsername = `auth_test_${Date.now().toString(36)}`

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

async function login(username: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  await seedDevAccounts()
  superadminCookie = cookieOf(await login('superadmin', '123456'))
  annotatorCookie = cookieOf(await login('annotator', '123456'))
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { in: createdUsernames } } })
  await app.close()
  await disconnectDatabase()
})

describe('开发登录与超管建号', () => {
  it('scrypt 密码哈希不存明文，正确/错误密码校验正确', async () => {
    const hash = await hashPassword('123456')
    expect(hash).not.toContain('123456')
    expect(hash.startsWith('scrypt$')).toBe(true)
    expect(await verifyPassword('123456', hash)).toBe(true)
    expect(await verifyPassword('wrong', hash)).toBe(false)
    expect(await verifyPassword('123456', 'not-a-valid-hash')).toBe(false)
  })

  it('三个开发过渡账号与 labeler_1..5 已存在，角色与哈希正确', async () => {
    const users = await prisma.user.findMany({
      where: {
        username: {
          in: ['superadmin', 'admin', 'annotator', 'labeler_1', 'labeler_2', 'labeler_3', 'labeler_4', 'labeler_5'],
        },
      },
      include: { role: true },
    })
    expect(users.map((user) => `${user.username}:${user.role.roleCode}`).sort()).toEqual([
      'admin:admin',
      'annotator:annotator',
      'labeler_1:annotator',
      'labeler_2:annotator',
      'labeler_3:annotator',
      'labeler_4:annotator',
      'labeler_5:annotator',
      'superadmin:super_admin',
    ])
    for (const user of users) {
      expect(user.passwordHash.startsWith('scrypt$')).toBe(true)
      expect(await verifyPassword('123456', user.passwordHash)).toBe(true)
    }
  })

  it('superadmin 用开发初始密码登录成功并设置 HttpOnly Cookie', async () => {
    const res = await login('superadmin', '123456')
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.user).toMatchObject({ username: 'superadmin', roleCode: 'super_admin', roleName: '超级管理员' })
    expect(body.user.permissions).toEqual({
      canLabel: true,
      canViewProgress: true,
      canViewOthersResults: true,
      canImportSplit: true,
      visionData: true,
      canHandleConfuse: true,
      canExportData: true,
      canManageUsers: true,
    })
    expect(JSON.stringify(body)).not.toContain('passwordHash')
    const raw = res.headers['set-cookie']
    const setCookie = Array.isArray(raw) ? raw.join(';') : String(raw)
    expect(setCookie).toContain('nine_axis_session=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Max-Age=604800')
  })

  it('错误密码与不存在的账号都返回 401 且不泄露差异', async () => {
    const wrong = await login('superadmin', 'wrong-password')
    expect(wrong.statusCode).toBe(401)
    expect(wrong.json()).toMatchObject({ error: 'INVALID_CREDENTIALS' })
    const missing = await login('no_such_account_xyz', '123456')
    expect(missing.statusCode).toBe(401)
    expect(missing.json()).toMatchObject({ error: 'INVALID_CREDENTIALS' })
  })

  it('me 需要有效 Cookie；无 Cookie 或篡改 Cookie 返回 401', async () => {
    const withCookie = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: superadminCookie } })
    expect(withCookie.statusCode).toBe(200)
    expect(withCookie.json().user.username).toBe('superadmin')

    const without = await app.inject({ method: 'GET', url: '/api/auth/me' })
    expect(without.statusCode).toBe(401)
    expect(without.json()).toMatchObject({ error: 'UNAUTHENTICATED' })

    const tampered = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: superadminCookie.replace(/.$/, (char) => (char === 'A' ? 'B' : 'A')) },
    })
    expect(tampered.statusCode).toBe(401)
  })

  it('logout 返回清除 Cookie 的头', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: superadminCookie } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
    const raw = res.headers['set-cookie']
    const setCookie = Array.isArray(raw) ? raw.join(';') : String(raw)
    expect(setCookie).toContain('nine_axis_session=;')
    expect(setCookie).toContain('Max-Age=0')
  })

  it('未登录不能建号；普通标注员不能建号', async () => {
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      payload: { username: `${createUsername}_anon`, displayName: '匿名创建', roleCode: 'annotator', password: '123456' },
    })
    expect(anonymous.statusCode).toBe(401)

    const annotator = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: annotatorCookie },
      payload: { username: `${createUsername}_ann`, displayName: '越权创建', roleCode: 'annotator', password: '123456' },
    })
    expect(annotator.statusCode).toBe(403)
    expect(annotator.json()).toMatchObject({ error: 'FORBIDDEN' })
  })

  it('superadmin 可创建账号；新账号可登录且角色正确；重复用户名被拒绝', async () => {
    createdUsernames.push(createUsername)
    const created = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superadminCookie },
      payload: { username: createUsername, displayName: '测试标注员', roleCode: 'annotator', password: 'dev-pass-123456' },
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().user).toMatchObject({ username: createUsername, roleCode: 'annotator', roleName: '标注员' })
    expect(JSON.stringify(created.json())).not.toContain('passwordHash')

    const loginNew = await login(createUsername, 'dev-pass-123456')
    expect(loginNew.statusCode).toBe(200)
    expect(loginNew.json().user.roleCode).toBe('annotator')

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superadminCookie },
      payload: { username: createUsername.toUpperCase(), displayName: '重名测试', roleCode: 'admin', password: '123456' },
    })
    expect(duplicate.statusCode).toBe(409)
    expect(duplicate.json()).toMatchObject({ error: 'USERNAME_TAKEN' })

    const list = await app.inject({ method: 'GET', url: '/api/auth/users', headers: { cookie: superadminCookie } })
    expect(list.statusCode).toBe(200)
    expect(list.json().users.some((user: { username: string }) => user.username === createUsername)).toBe(true)
    expect(JSON.stringify(list.json())).not.toContain('passwordHash')
  })

  it('建号入参校验：过短密码/非法用户名返回 400', async () => {
    const badPassword = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superadminCookie },
      payload: { username: `${createUsername}_short`, displayName: '短密码', roleCode: 'annotator', password: '123' },
    })
    expect(badPassword.statusCode).toBe(400)
    expect(badPassword.json()).toMatchObject({ error: 'INVALID_INPUT' })

    const badUsername = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superadminCookie },
      payload: { username: 'ab', displayName: '短用户名', roleCode: 'annotator', password: '123456' },
    })
    expect(badUsername.statusCode).toBe(400)
    expect(badUsername.json()).toMatchObject({ error: 'INVALID_INPUT' })
  })
})
