/**
 * 模块：共享审计扩展测试（审计扩展 · 2027-01-02）
 * 职责：覆盖 role 权限触发器审计（接口 actor、直改库 actor 为空）、登录失败/停用/成功、改密、建号、自助注销的白名单审计；超管 GET /api/audit-logs 的权限、实体/动作/操作者/日期过滤、分页、参数校验与已注销操作者投影。
 * 边界：使用真实 PostgreSQL 与临时账号，不调用 seedDevAccounts（不重置开发账号密码）；审计表只增，测试事件保留在测试库；不覆盖切分计划审计（见 split-plans.test.ts）与标注审计（见 admin-review.test.ts）；不打印密码或哈希。
 * 关联：routes/audit-logs.ts、routes/auth.ts、routes/roles.ts、db/audit.ts、migrations/20270102034000_audit_reserved_permissions；ADR-0026、ADR-0027。
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { hashPassword } from '../src/auth/password.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

interface AuditItem {
  auditId: string
  entityType: string
  entityId: string
  action: string
  oldRow: unknown
  newRow: Record<string, unknown> | null
  actorUserId: string | null
  actor: { userId: string; username: string; displayName: string } | null
  dbUser: string
  changedAt: string
}

interface AuditListResponse {
  page: number
  pageSize: number
  total: number
  items: AuditItem[]
}

const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const prefix = `audit_test_${suffix}`
const loginInitialPassword = `AuditInit-${suffix}-A`
const loginNewPassword = `AuditNext-${suffix}-B`
const createUserPassword = `AuditCreate-${suffix}-C`
const createdUserIds: string[] = []

let app: FastifyInstance
let superadminId = ''
let superadminCookie = ''
let adminCookie = ''
let annotatorCookie = ''
let loginUser: { userId: string; username: string }
let disabledUser: { userId: string; username: string }
let loginUserCookie = ''
let annotatorVisionBefore = true

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

async function createTempUser(
  tag: string,
  roleId: number,
  status: 'active' | 'disabled' = 'active',
  password = loginInitialPassword,
) {
  const username = `${prefix}_${tag}`
  const user = await prisma.user.create({
    data: {
      username,
      passwordHash: await hashPassword(password),
      displayName: `${prefix}_${tag}`,
      roleId,
      status,
    },
    select: { userId: true, username: true },
  })
  createdUserIds.push(user.userId)
  return user
}

function auditList(cookie: string, query = '') {
  return app.inject({
    method: 'GET',
    url: `/api/audit-logs${query}`,
    headers: cookie ? { cookie } : {},
  })
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  const roles = await prisma.role.findMany()
  const roleId = (code: string) => {
    const role = roles.find((item) => item.roleCode === code)
    if (!role) throw new Error(`缺少角色 ${code}`)
    return role.roleId
  }
  annotatorVisionBefore = roles.find((item) => item.roleCode === 'annotator')!.visionData
  const superadmin = await createTempUser('super', roleId('super_admin'))
  const admin = await createTempUser('admin', roleId('admin'))
  const annotator = await createTempUser('annotator', roleId('annotator'))
  superadminId = superadmin.userId
  superadminCookie = cookieFor(superadmin.userId)
  adminCookie = cookieFor(admin.userId)
  annotatorCookie = cookieFor(annotator.userId)
  loginUser = await createTempUser('login', roleId('annotator'))
  disabledUser = await createTempUser('disabled', roleId('annotator'), 'disabled')
})

afterAll(async () => {
  const role = await prisma.role.findUnique({ where: { roleCode: 'annotator' } })
  if (role && role.visionData !== annotatorVisionBefore) {
    await prisma.role.update({ where: { roleCode: 'annotator' }, data: { visionData: annotatorVisionBefore } })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  await app?.close()
  await disconnectDatabase()
})

describe('共享审计扩展', () => {
  it('审计查询只允许超级管理员：未登录 401，管理员/标注员 403，超管 200', async () => {
    expect((await auditList('')).statusCode).toBe(401)
    for (const cookie of [adminCookie, annotatorCookie]) {
      const denied = await auditList(cookie)
      expect(denied.statusCode).toBe(403)
      expect(denied.json()).toMatchObject({ error: 'FORBIDDEN' })
    }
    const allowed = await auditList(superadminCookie)
    expect(allowed.statusCode).toBe(200)
    const body = allowed.json() as AuditListResponse
    expect(body).toMatchObject({ page: 1, pageSize: 20 })
    expect(Array.isArray(body.items)).toBe(true)
    expect(typeof body.total).toBe('number')
  })

  it('账号列表与建号接口按 canManageUsers 校验：管理员/标注员 403，超管 200 且不返回哈希', async () => {
    for (const cookie of [adminCookie, annotatorCookie]) {
      const list = await app.inject({ method: 'GET', url: '/api/auth/users', headers: { cookie } })
      expect(list.statusCode).toBe(403)
      const create = await app.inject({
        method: 'POST',
        url: '/api/auth/users',
        headers: { cookie },
        payload: { username: `${prefix}_blocked`, displayName: '越权创建', roleCode: 'annotator', password: createUserPassword },
      })
      expect(create.statusCode).toBe(403)
    }
    const list = await app.inject({ method: 'GET', url: '/api/auth/users', headers: { cookie: superadminCookie } })
    expect(list.statusCode).toBe(200)
    expect(JSON.stringify(list.json())).not.toContain('passwordHash')
  })

  it('超管通过接口修改角色权限：同事务 actor 进入 role 审计；直接改库 actor 为空但 db_user 有值', async () => {
    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/roles/annotator/permissions',
      headers: { cookie: superadminCookie },
      payload: { visionData: false },
    })
    expect(patched.statusCode).toBe(200)
    const apiAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'role', entityId: 'annotator', action: 'UPDATE' },
      orderBy: { auditId: 'desc' },
    })
    expect(apiAudit?.actorUserId).toBe(superadminId)
    expect(apiAudit?.dbUser.length).toBeGreaterThan(0)
    expect((apiAudit?.oldRow as { vision_data?: boolean } | null)?.vision_data).toBe(annotatorVisionBefore)
    expect((apiAudit?.newRow as { vision_data?: boolean } | null)?.vision_data).toBe(false)

    await prisma.role.update({ where: { roleCode: 'annotator' }, data: { visionData: true } })
    const directAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'role', entityId: 'annotator', action: 'UPDATE' },
      orderBy: { auditId: 'desc' },
    })
    expect(directAudit).not.toBeNull()
    expect(directAudit!.auditId > apiAudit!.auditId).toBe(true)
    expect(directAudit?.actorUserId).toBeNull()
    expect(directAudit?.dbUser.length).toBeGreaterThan(0)
    expect((directAudit?.newRow as { vision_data?: boolean } | null)?.vision_data).toBe(true)
  })

  it('登录失败/停用/成功写审计：失败 actor 为空，成功 actor 为本人，均不记录提交密码或哈希', async () => {
    const ghostUsername = `${prefix}_ghost`
    const sentinel = `NeverStore-${suffix}`
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: ghostUsername, password: sentinel },
    })
    expect(wrong.statusCode).toBe(401)
    const failedAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'auth', entityId: ghostUsername, action: 'LOGIN_FAILED' },
      orderBy: { auditId: 'desc' },
    })
    expect(failedAudit?.actorUserId).toBeNull()
    expect(failedAudit?.dbUser.length).toBeGreaterThan(0)
    expect(failedAudit?.newRow).toMatchObject({ username: ghostUsername, reason: 'invalid_credentials' })
    expect(JSON.stringify(failedAudit?.newRow)).not.toContain(sentinel)

    const disabledLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: disabledUser.username, password: loginInitialPassword },
    })
    expect(disabledLogin.statusCode).toBe(403)
    const disabledAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'auth', entityId: disabledUser.username, action: 'LOGIN_FAILED' },
      orderBy: { auditId: 'desc' },
    })
    expect(disabledAudit?.newRow).toMatchObject({ username: disabledUser.username, reason: 'account_disabled' })
    expect(JSON.stringify(disabledAudit?.newRow)).not.toContain(loginInitialPassword)

    const success = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: loginUser.username, password: loginInitialPassword },
    })
    expect(success.statusCode).toBe(200)
    loginUserCookie = cookieOf(success)
    expect(loginUserCookie).toContain(`${SESSION_COOKIE}=`)
    const successAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'auth', entityId: loginUser.username, action: 'LOGIN_OK' },
      orderBy: { auditId: 'desc' },
    })
    expect(successAudit?.actorUserId).toBe(loginUser.userId)
    expect(successAudit?.newRow).toMatchObject({ username: loginUser.username })
    const serialized = JSON.stringify(successAudit?.newRow)
    expect(serialized).not.toContain(loginInitialPassword)
    expect(serialized).not.toContain('scrypt$')
    expect(serialized).not.toContain('password_hash')
  })

  it('改动密码事务写 PASSWORD_CHANGE：actor 为本人、无新旧密码或哈希；新密码可重新登录', async () => {
    const changed = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { cookie: loginUserCookie },
      payload: { currentPassword: loginInitialPassword, newPassword: loginNewPassword },
    })
    expect(changed.statusCode).toBe(200)
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'auth', entityId: loginUser.username, action: 'PASSWORD_CHANGE' },
      orderBy: { auditId: 'desc' },
    })
    expect(audit?.actorUserId).toBe(loginUser.userId)
    expect(audit?.newRow).toMatchObject({ username: loginUser.username, changed: true })
    const serialized = JSON.stringify(audit?.newRow)
    for (const secret of [loginInitialPassword, loginNewPassword, 'scrypt$', 'password_hash']) {
      expect(serialized).not.toContain(secret)
    }
    const relogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: loginUser.username, password: loginNewPassword },
    })
    expect(relogin.statusCode).toBe(200)
    loginUserCookie = cookieOf(relogin)
  })

  it('超管建号写 user/CREATE 审计：actor 为超管，仅记录安全字段，不记录密码或哈希', async () => {
    const username = `${prefix}_u`
    const created = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superadminCookie },
      payload: { username, displayName: '审计临时用户', roleCode: 'annotator', password: createUserPassword },
    })
    expect(created.statusCode).toBe(201)
    const user = (created.json() as { user: { userId: string } }).user
    createdUserIds.push(user.userId)
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'user', entityId: user.userId, action: 'CREATE' },
      orderBy: { auditId: 'desc' },
    })
    expect(audit?.actorUserId).toBe(superadminId)
    expect(audit?.newRow).toMatchObject({
      userId: user.userId,
      username,
      displayName: '审计临时用户',
      roleCode: 'annotator',
      status: 'active',
    })
    const serialized = JSON.stringify(audit?.newRow)
    for (const secret of [createUserPassword, 'scrypt$', 'password_hash', 'passwordHash']) {
      expect(serialized).not.toContain(secret)
    }
  })

  it('自助注销写 user/DELETE 审计：记录安全旧值，审计保留且查询时已注销 actor 为 null', async () => {
    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/auth/me',
      headers: { cookie: loginUserCookie },
    })
    expect(deleted.statusCode).toBe(200)
    expect(await prisma.user.findUnique({ where: { userId: loginUser.userId } })).toBeNull()
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'user', entityId: loginUser.userId, action: 'DELETE' },
      orderBy: { auditId: 'desc' },
    })
    expect(audit?.actorUserId).toBe(loginUser.userId)
    expect(audit?.oldRow).toMatchObject({
      userId: loginUser.userId,
      username: loginUser.username,
      roleCode: 'annotator',
      status: 'active',
    })
    const serialized = JSON.stringify(audit?.oldRow)
    for (const secret of [loginInitialPassword, loginNewPassword, 'scrypt$', 'password_hash', 'passwordHash']) {
      expect(serialized).not.toContain(secret)
    }

    const query = await auditList(
      superadminCookie,
      `?entityType=auth&action=LOGIN_OK&actorUserId=${loginUser.userId}&pageSize=100`,
    )
    expect(query.statusCode).toBe(200)
    const body = query.json() as AuditListResponse
    expect(body.items.length).toBeGreaterThan(0)
    for (const item of body.items) {
      expect(item.entityType).toBe('auth')
      expect(item.action).toBe('LOGIN_OK')
      expect(item.actorUserId).toBe(loginUser.userId)
      expect(item.actor).toBeNull()
    }
  })

  it('超管查询支持实体/动作/操作者/日期过滤与分页，auditId 为字符串', async () => {
    const filtered = await auditList(
      superadminCookie,
      `?entityType=user&action=CREATE&actorUserId=${superadminId}&pageSize=100`,
    )
    expect(filtered.statusCode).toBe(200)
    const list = filtered.json() as AuditListResponse
    expect(list.items.length).toBeGreaterThan(0)
    expect(list.total).toBeGreaterThanOrEqual(list.items.length)
    for (const item of list.items) {
      expect(item.entityType).toBe('user')
      expect(item.action).toBe('CREATE')
      expect(item.actorUserId).toBe(superadminId)
      expect(item.actor).toMatchObject({ userId: superadminId })
      expect(typeof item.auditId).toBe('string')
      expect(item.dbUser.length).toBeGreaterThan(0)
      expect(Number.isNaN(Date.parse(item.changedAt))).toBe(false)
    }
    expect(list.items.some((item) => item.newRow?.username === `${prefix}_u`)).toBe(true)

    const first = await auditList(superadminCookie, '?entityType=auth&action=LOGIN_FAILED&pageSize=1&page=1')
    const second = await auditList(superadminCookie, '?entityType=auth&action=LOGIN_FAILED&pageSize=1&page=2')
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    const firstBody = first.json() as AuditListResponse
    const secondBody = second.json() as AuditListResponse
    expect(firstBody.total).toBeGreaterThanOrEqual(2)
    expect(firstBody.total).toBe(secondBody.total)
    expect(firstBody.items).toHaveLength(1)
    expect(secondBody.items).toHaveLength(1)
    expect(firstBody.items[0]?.auditId).not.toBe(secondBody.items[0]?.auditId)

    const now = Date.now()
    const inRange = await auditList(
      superadminCookie,
      `?action=PASSWORD_CHANGE&from=${encodeURIComponent(new Date(now - 3600_000).toISOString())}&to=${encodeURIComponent(new Date(now + 3600_000).toISOString())}`,
    )
    expect(inRange.statusCode).toBe(200)
    const inRangeBody = inRange.json() as AuditListResponse
    expect(inRangeBody.items.length).toBeGreaterThan(0)
    for (const item of inRangeBody.items) {
      expect(item.action).toBe('PASSWORD_CHANGE')
      // 回归：连接会话固定 UTC 后，API 返回的时间应为真实 instant（与当前时间相差不超过 10 分钟），而非快 8 小时。
      expect(Math.abs(Date.parse(item.changedAt) - Date.now())).toBeLessThan(10 * 60_000)
    }
    const future = await auditList(
      superadminCookie,
      `?from=${encodeURIComponent(new Date(now + 3600_000).toISOString())}`,
    )
    expect(future.statusCode).toBe(200)
    expect(future.json()).toMatchObject({ total: 0, items: [] })
    const past = await auditList(
      superadminCookie,
      `?to=${encodeURIComponent(new Date(now - 24 * 3600_000).toISOString())}`,
    )
    expect(past.statusCode).toBe(200)
    expect(past.json()).toMatchObject({ total: 0, items: [] })
  })

  it('查询参数非法时返回 400：页码/页大小越界、操作者非 UUID、日期非法或起点晚于终点', async () => {
    for (const query of [
      '?page=0',
      '?pageSize=101',
      '?actorUserId=not-a-uuid',
      '?from=not-a-date',
      '?to=not-a-date',
      '?from=2027-06-01T00:00:00Z&to=2027-01-01T00:00:00Z',
    ]) {
      const res = await auditList(superadminCookie, query)
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: 'INVALID_QUERY' })
    }
  })
})
