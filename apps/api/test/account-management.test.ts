/**
 * 模块：超管账号管理接口测试（账号管理 · 2027-01-02）
 * 职责：覆盖 PATCH /api/auth/users/:userId 的未登录/无权限、创建后列表安全字段、停用/启用与登录及旧 Cookie 关系、重置密码（只更新哈希、旧密码失效/新密码可登录、现有会话不吊销）、显示名更新、同事务安全审计（无密码/哈希、actor 为当前超管）、自停用与最后一位 active 超管保护、非法输入/404/不支持角色修改与删除；同时回归 GET/POST 建号与登录/me 既有返回结构。
 * 边界：使用真实 PostgreSQL（隔离测试库）与临时账号，不调用 seedDevAccounts（不重置开发账号）；只创建并清理本文件自建账号，绝不删除、停用或改动库中已有账号；最后一位超管 409 仅在库中没有其他 active 超管时通过接口构造，否则由纯函数 shouldBlockSuperAdminDisable 补充分支覆盖；需要临时打开 admin.canManageUsers 时在 finally 恢复；不打印密码或哈希；审计只增不清理。
 * 关联：apps/api/src/routes/auth.ts（PATCH/GET/POST /api/auth/users、shouldBlockSuperAdminDisable）、src/db/audit.ts、web AppAccountsView.vue；ADR-0026。
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { hashPassword, verifyPassword } from '../src/auth/password.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { shouldBlockSuperAdminDisable } from '../src/routes/auth.ts'

type RoleKey = 'annotator' | 'admin' | 'super_admin'
interface TempUser { userId: string; username: string; displayName: string }

const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
const prefix = `acct_test_${suffix}`
const createdUserIds: string[] = []
const PASSWORD_INITIAL = `AcctInit-${suffix}-A`
const PASSWORD_NEXT = `AcctNext-${suffix}-B`
const CREATE_API_PASSWORD = `AcctCreate-${suffix}-D`
const FORBIDDEN_AUDIT_TOKENS = ['passwordHash', 'password_hash', 'newPassword', 'scrypt$']
const SAFE_USER_AUDIT_KEYS = ['username', 'displayName', 'roleCode', 'status', 'passwordReset']

let app: FastifyInstance
let roleIdByCode: Record<RoleKey, number> = { annotator: 0, admin: 0, super_admin: 0 }
let adminCanManageUsersBefore = false
let superActor: TempUser
let superActorCookie = ''
let adminActorCookie = ''
let annotatorActorCookie = ''
let selfSuper: TempUser
let selfSuperCookie = ''
let peerSuper: TempUser
let lastSuper: TempUser
let resetTarget: TempUser
let resetTargetCookie = ''
let managedAccount: { userId: string; username: string } = { userId: '', username: '' }

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie']
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? (first.split(';')[0] ?? '') : ''
}

function login(username: string, password: string) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
}

function patchUser(userId: string, payload: Record<string, unknown>, cookie = superActorCookie) {
  return app.inject({
    method: 'PATCH',
    url: `/api/auth/users/${userId}`,
    headers: cookie ? { cookie } : {},
    payload,
  })
}

function listUsers(cookie = superActorCookie) {
  return app.inject({ method: 'GET', url: '/api/auth/users', headers: cookie ? { cookie } : {} })
}

function userUpdateAudits(userId: string) {
  return prisma.auditLog.findMany({
    where: { entityType: 'user', entityId: userId, action: 'UPDATE' },
    orderBy: { auditId: 'asc' },
  })
}

async function createTempUser(
  tag: string,
  roleId: number,
  status: 'active' | 'disabled' = 'active',
  password = PASSWORD_INITIAL,
): Promise<TempUser> {
  const username = `${prefix}_${tag}`
  const user = await prisma.user.create({
    data: {
      username,
      passwordHash: await hashPassword(password),
      displayName: `${prefix}_${tag}`,
      roleId,
      status,
    },
    select: { userId: true, username: true, displayName: true },
  })
  createdUserIds.push(user.userId)
  return user
}

/** 审计白名单校验：旧/新值只能是安全字段，且不出现密码、哈希或密码字段名。 */
function expectSafeAuditRow(row: unknown, secrets: string[] = []): void {
  expect(row).not.toBeNull()
  expect(row).not.toBeUndefined()
  const record = row as Record<string, unknown>
  expect(Object.keys(record).length).toBeGreaterThan(0)
  for (const key of Object.keys(record)) {
    expect(SAFE_USER_AUDIT_KEYS).toContain(key)
  }
  const serialized = JSON.stringify(record)
  for (const token of [...FORBIDDEN_AUDIT_TOKENS, ...secrets]) {
    expect(serialized).not.toContain(token)
  }
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  const roles = await prisma.role.findMany()
  const roleId = (code: RoleKey): number => {
    const role = roles.find((item) => item.roleCode === code)
    if (!role) throw new Error(`缺少角色 ${code}`)
    return role.roleId
  }
  roleIdByCode = { annotator: roleId('annotator'), admin: roleId('admin'), super_admin: roleId('super_admin') }
  adminCanManageUsersBefore = roles.find((item) => item.roleCode === 'admin')!.canManageUsers
  superActor = await createTempUser('actor_super', roleIdByCode.super_admin)
  superActorCookie = cookieFor(superActor.userId)
  const adminActor = await createTempUser('actor_admin', roleIdByCode.admin)
  adminActorCookie = cookieFor(adminActor.userId)
  const annotatorActor = await createTempUser('actor_annotator', roleIdByCode.annotator)
  annotatorActorCookie = cookieFor(annotatorActor.userId)
  selfSuper = await createTempUser('self_super', roleIdByCode.super_admin)
  selfSuperCookie = cookieFor(selfSuper.userId)
  peerSuper = await createTempUser('peer_super', roleIdByCode.super_admin)
  lastSuper = await createTempUser('last_super', roleIdByCode.super_admin)
  resetTarget = await createTempUser('reset_target', roleIdByCode.annotator)
  resetTargetCookie = cookieFor(resetTarget.userId)
})

afterAll(async () => {
  try {
    const adminRole = await prisma.role.findUnique({ where: { roleCode: 'admin' } })
    if (adminRole && adminRole.canManageUsers !== adminCanManageUsersBefore) {
      await prisma.role.update({ where: { roleCode: 'admin' }, data: { canManageUsers: adminCanManageUsersBefore } })
    }
  } finally {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
    }
    await app?.close()
    await disconnectDatabase()
  }
})

describe('超管账号管理', () => {
  it('最后一位超管判定纯函数：仅在停用 active 超管且 active 超管总数 ≤1 时阻止', () => {
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'active', nextStatus: 'disabled', activeSuperAdminCount: 1 }),
    ).toBe(true)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'active', nextStatus: 'disabled', activeSuperAdminCount: 0 }),
    ).toBe(true)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'active', nextStatus: 'disabled', activeSuperAdminCount: 2 }),
    ).toBe(false)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'disabled', nextStatus: 'disabled', activeSuperAdminCount: 1 }),
    ).toBe(false)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'active', nextStatus: 'active', activeSuperAdminCount: 1 }),
    ).toBe(false)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'super_admin', targetStatus: 'active', nextStatus: undefined, activeSuperAdminCount: 1 }),
    ).toBe(false)
    expect(
      shouldBlockSuperAdminDisable({ targetRoleCode: 'annotator', targetStatus: 'active', nextStatus: 'disabled', activeSuperAdminCount: 1 }),
    ).toBe(false)
  })

  it('PATCH 鉴权：未登录 401，管理员/标注员 403，停用账号 Cookie 401；目标不被修改且不写审计', async () => {
    const before = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    const anonymous = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${resetTarget.userId}`,
      payload: { status: 'disabled' },
    })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: 'UNAUTHENTICATED' })
    for (const cookie of [adminActorCookie, annotatorActorCookie]) {
      const denied = await patchUser(resetTarget.userId, { status: 'disabled' }, cookie)
      expect(denied.statusCode).toBe(403)
      expect(denied.json()).toMatchObject({ error: 'FORBIDDEN' })
    }
    // 鉴权先于入参校验：无权限账号提交空 body 仍是 403
    const deniedEmpty = await patchUser(resetTarget.userId, {}, annotatorActorCookie)
    expect(deniedEmpty.statusCode).toBe(403)
    // 被停用账号的旧 Cookie 不是 active 登录：401
    const disabledActor = await createTempUser('actor_disabled', roleIdByCode.super_admin, 'disabled')
    const disabledRes = await patchUser(resetTarget.userId, { status: 'disabled' }, cookieFor(disabledActor.userId))
    expect(disabledRes.statusCode).toBe(401)
    const after = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    expect(after?.status).toBe(before?.status)
    expect(after?.displayName).toBe(before?.displayName)
    expect(await userUpdateAudits(resetTarget.userId)).toHaveLength(0)
  })

  it('登录与 /me 返回结构保持原样：permissions 仍为 8 项，不泄露哈希；GET 列表需 canManageUsers', async () => {
    const loginRes = await login(superActor.username, PASSWORD_INITIAL)
    expect(loginRes.statusCode).toBe(200)
    const loggedIn = loginRes.json().user as { permissions: Record<string, boolean>; status?: string; createdAt?: string }
    expect(Object.keys(loggedIn.permissions).sort()).toEqual(
      [
        'canExportData',
        'canHandleConfuse',
        'canImportSplit',
        'canLabel',
        'canManageUsers',
        'canViewOthersResults',
        'canViewProgress',
        'visionData',
      ].sort(),
    )
    expect(loggedIn).not.toHaveProperty('status')
    expect(loggedIn).not.toHaveProperty('createdAt')
    expect(JSON.stringify(loginRes.json())).not.toContain('passwordHash')
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: superActorCookie } })
    expect(me.statusCode).toBe(200)
    expect(me.json().user).toMatchObject({ username: superActor.username, roleCode: 'super_admin' })
    expect(me.json().user).not.toHaveProperty('status')
    expect(JSON.stringify(me.json())).not.toContain('passwordHash')
    for (const cookie of ['', adminActorCookie, annotatorActorCookie]) {
      const list = await listUsers(cookie)
      expect(list.statusCode).toBe(cookie ? 403 : 401)
    }
  })

  it('超管通过 POST 创建账号后，GET 列表返回 status/createdAt 等安全字段且不含密码哈希；建号审计保持', async () => {
    const username = `${prefix}_created`
    const created = await app.inject({
      method: 'POST',
      url: '/api/auth/users',
      headers: { cookie: superActorCookie },
      payload: { username, displayName: '列表测试账号', roleCode: 'annotator', password: CREATE_API_PASSWORD },
    })
    expect(created.statusCode).toBe(201)
    const createdUser = created.json().user as { userId: string; username: string }
    createdUserIds.push(createdUser.userId)
    managedAccount = { userId: createdUser.userId, username: createdUser.username }
    expect(JSON.stringify(created.json())).not.toContain('passwordHash')
    expect(JSON.stringify(created.json())).not.toContain('scrypt$')

    const list = await listUsers()
    expect(list.statusCode).toBe(200)
    const users = list.json().users as Array<Record<string, unknown>>
    expect(users.length).toBeGreaterThan(0)
    for (const user of users) {
      expect(typeof user.userId).toBe('string')
      expect(typeof user.username).toBe('string')
      expect(typeof user.displayName).toBe('string')
      expect(typeof user.roleCode).toBe('string')
      expect(typeof user.roleName).toBe('string')
      expect(['active', 'disabled']).toContain(user.status)
      expect(typeof user.createdAt).toBe('string')
      expect(Number.isNaN(Date.parse(String(user.createdAt)))).toBe(false)
      expect(user).not.toHaveProperty('passwordHash')
      expect(user).not.toHaveProperty('password_hash')
    }
    const listed = users.find((user) => user.username === username)
    expect(listed).toMatchObject({
      username,
      displayName: '列表测试账号',
      roleCode: 'annotator',
      roleName: '标注员',
      status: 'active',
    })
    expect(JSON.stringify(list.json())).not.toContain('passwordHash')
    expect(JSON.stringify(list.json())).not.toContain('scrypt$')

    const createAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'user', entityId: createdUser.userId, action: 'CREATE' },
      orderBy: { auditId: 'desc' },
    })
    expect(createAudit?.actorUserId).toBe(superActor.userId)
    expect(createAudit?.newRow).toMatchObject({
      username,
      displayName: '列表测试账号',
      roleCode: 'annotator',
      status: 'active',
    })
    const createSerialized = JSON.stringify(createAudit?.newRow)
    for (const secret of [CREATE_API_PASSWORD, 'scrypt$', 'passwordHash', 'password_hash']) {
      expect(createSerialized).not.toContain(secret)
    }
  })

  it('停用/启用账号：状态与审计同事务、停用后不能登录且旧 Cookie 被拒、启用后恢复；审计只记安全字段', async () => {
    // 无状态 Cookie 限制：停用前签发的 Cookie 在启用后仍可恢复有效，用同一 Cookie 验证两个阶段。
    const preDisableCookie = cookieFor(managedAccount.userId)
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: preDisableCookie } })).statusCode).toBe(200)

    const disabled = await patchUser(managedAccount.userId, { status: 'disabled' })
    expect(disabled.statusCode).toBe(200)
    const disabledBody = disabled.json() as { user: Record<string, unknown>; sessionsRevoked: boolean }
    expect(disabledBody.user).toMatchObject({ username: managedAccount.username, status: 'disabled' })
    expect(typeof disabledBody.user.createdAt).toBe('string')
    expect(disabledBody.user).not.toHaveProperty('passwordHash')
    expect(disabledBody.sessionsRevoked).toBe(false)
    expect(JSON.stringify(disabled.body)).not.toContain('scrypt$')

    const disabledLogin = await login(managedAccount.username, CREATE_API_PASSWORD)
    expect(disabledLogin.statusCode).toBe(403)
    expect(disabledLogin.json()).toMatchObject({ error: 'ACCOUNT_DISABLED' })
    const meWhileDisabled = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: preDisableCookie } })
    expect(meWhileDisabled.statusCode).toBe(401)

    const listAfterDisable = await listUsers()
    const disabledListed = (listAfterDisable.json().users as Array<Record<string, unknown>>).find(
      (user) => user.userId === managedAccount.userId,
    )
    expect(disabledListed).toMatchObject({ status: 'disabled' })

    const auditsAfterDisable = await userUpdateAudits(managedAccount.userId)
    expect(auditsAfterDisable).toHaveLength(1)
    const disableAudit = auditsAfterDisable[0]
    expect(disableAudit?.actorUserId).toBe(superActor.userId)
    expect(disableAudit?.dbUser.length).toBeGreaterThan(0)
    expect(disableAudit?.oldRow).toMatchObject({
      username: managedAccount.username,
      displayName: '列表测试账号',
      roleCode: 'annotator',
      status: 'active',
    })
    expect(disableAudit?.newRow).toMatchObject({
      username: managedAccount.username,
      displayName: '列表测试账号',
      roleCode: 'annotator',
      status: 'disabled',
    })
    expect(disableAudit?.newRow).not.toHaveProperty('passwordReset')
    expectSafeAuditRow(disableAudit?.oldRow, [CREATE_API_PASSWORD])
    expectSafeAuditRow(disableAudit?.newRow, [CREATE_API_PASSWORD])

    const enabled = await patchUser(managedAccount.userId, { status: 'active' })
    expect(enabled.statusCode).toBe(200)
    expect(enabled.json().user).toMatchObject({ status: 'active' })
    const enabledLogin = await login(managedAccount.username, CREATE_API_PASSWORD)
    expect(enabledLogin.statusCode).toBe(200)
    const meAfterEnable = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: preDisableCookie } })
    expect(meAfterEnable.statusCode).toBe(200)

    const audits = await userUpdateAudits(managedAccount.userId)
    expect(audits).toHaveLength(2)
    expect(audits[1]?.oldRow).toMatchObject({ status: 'disabled' })
    expect(audits[1]?.newRow).toMatchObject({ status: 'active' })
    for (const audit of audits) {
      expect(audit.actorUserId).toBe(superActor.userId)
      expect(audit.dbUser.length).toBeGreaterThan(0)
      expectSafeAuditRow(audit.oldRow, [CREATE_API_PASSWORD])
      expectSafeAuditRow(audit.newRow, [CREATE_API_PASSWORD])
    }
  })

  it('重置密码：只更新 passwordHash、旧密码 401 新密码可登录、现有 Cookie 不吊销；审计只记 passwordReset:true 不含密码/哈希', async () => {
    const before = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    expect(before).not.toBeNull()
    const preResetLogin = await login(resetTarget.username, PASSWORD_INITIAL)
    expect(preResetLogin.statusCode).toBe(200)
    const preResetCookie = cookieOf(preResetLogin)
    expect(preResetCookie).toContain(`${SESSION_COOKIE}=`)
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: preResetCookie } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: resetTargetCookie } })).statusCode).toBe(200)

    const reset = await patchUser(resetTarget.userId, { newPassword: PASSWORD_NEXT })
    expect(reset.statusCode).toBe(200)
    const resetBody = reset.json() as { user: Record<string, unknown>; sessionsRevoked: boolean }
    expect(resetBody.sessionsRevoked).toBe(false)
    expect(resetBody.user).toMatchObject({
      username: resetTarget.username,
      displayName: before!.displayName,
      roleCode: 'annotator',
      status: 'active',
    })
    expect(JSON.stringify(reset.body)).not.toContain(PASSWORD_NEXT)
    expect(JSON.stringify(reset.body)).not.toContain('scrypt$')
    expect(JSON.stringify(reset.body)).not.toContain('passwordHash')

    const after = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    expect(after).not.toBeNull()
    expect(after!.passwordHash).not.toBe(before!.passwordHash)
    expect(await verifyPassword(PASSWORD_NEXT, after!.passwordHash)).toBe(true)
    expect(await verifyPassword(PASSWORD_INITIAL, after!.passwordHash)).toBe(false)
    expect(after!.displayName).toBe(before!.displayName)
    expect(after!.status).toBe(before!.status)
    expect(after!.roleId).toBe(before!.roleId)
    expect(after!.username).toBe(before!.username)
    expect(after!.createdAt.getTime()).toBe(before!.createdAt.getTime())

    expect((await login(resetTarget.username, PASSWORD_INITIAL)).statusCode).toBe(401)
    expect((await login(resetTarget.username, PASSWORD_NEXT)).statusCode).toBe(200)
    // 无状态 Cookie 本轮不吊销：重置前签发的会话仍可访问 /me（限制由注释/返回 sessionsRevoked:false/文档说明）。
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: preResetCookie } })).statusCode).toBe(200)

    const audits = await userUpdateAudits(resetTarget.userId)
    expect(audits).toHaveLength(1)
    const audit = audits[0]
    expect(audit?.actorUserId).toBe(superActor.userId)
    expect(audit?.oldRow).toMatchObject({
      username: resetTarget.username,
      displayName: before!.displayName,
      roleCode: 'annotator',
      status: 'active',
    })
    expect(audit?.newRow).toMatchObject({
      username: resetTarget.username,
      displayName: before!.displayName,
      roleCode: 'annotator',
      status: 'active',
      passwordReset: true,
    })
    expect(audit?.oldRow).not.toHaveProperty('passwordReset')
    expect(Object.keys(audit?.newRow as object).sort()).toEqual(['displayName', 'passwordReset', 'roleCode', 'status', 'username'])
    expectSafeAuditRow(audit?.oldRow, [PASSWORD_INITIAL, PASSWORD_NEXT])
    expectSafeAuditRow(audit?.newRow, [PASSWORD_INITIAL, PASSWORD_NEXT])
  })

  it('显示名更新：仅改 displayName 并写安全审计；密码、状态、角色不变', async () => {
    const before = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    const nextDisplayName = `重命名-${suffix}`
    const res = await patchUser(resetTarget.userId, { displayName: `  ${nextDisplayName}  ` })
    expect(res.statusCode).toBe(200)
    expect(res.json().user).toMatchObject({ displayName: nextDisplayName, status: 'active', roleCode: 'annotator' })
    const after = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    expect(after?.displayName).toBe(nextDisplayName)
    expect(after?.passwordHash).toBe(before?.passwordHash)
    expect(after?.status).toBe(before?.status)
    expect(after?.roleId).toBe(before?.roleId)
    expect(after?.username).toBe(before?.username)
    expect((await login(resetTarget.username, PASSWORD_NEXT)).statusCode).toBe(200)

    const audits = await userUpdateAudits(resetTarget.userId)
    expect(audits).toHaveLength(2)
    const audit = audits[1]
    expect(audit?.actorUserId).toBe(superActor.userId)
    expect(audit?.oldRow).toMatchObject({ displayName: before?.displayName, roleCode: 'annotator', status: 'active' })
    expect(audit?.newRow).toMatchObject({ displayName: nextDisplayName, roleCode: 'annotator', status: 'active' })
    expect(audit?.newRow).not.toHaveProperty('passwordReset')
    expectSafeAuditRow(audit?.oldRow, [PASSWORD_INITIAL, PASSWORD_NEXT])
    expectSafeAuditRow(audit?.newRow, [PASSWORD_INITIAL, PASSWORD_NEXT])
  })

  it('不能停用自己：返回 409 SELF_DISABLE_FORBIDDEN，账号保持 active 且不写审计；仍可改自己的显示名', async () => {
    const blocked = await patchUser(selfSuper.userId, { status: 'disabled' }, selfSuperCookie)
    expect(blocked.statusCode).toBe(409)
    expect(blocked.json()).toMatchObject({ error: 'SELF_DISABLE_FORBIDDEN' })
    expect((await prisma.user.findUnique({ where: { userId: selfSuper.userId } }))?.status).toBe('active')
    expect(await userUpdateAudits(selfSuper.userId)).toHaveLength(0)
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: selfSuperCookie } })).statusCode).toBe(200)

    // 非停用修改允许；停用保护不受影响
    const renamed = await patchUser(selfSuper.userId, { displayName: '自管超管' }, selfSuperCookie)
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().user).toMatchObject({ displayName: '自管超管', status: 'active' })
    const audits = await userUpdateAudits(selfSuper.userId)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.actorUserId).toBe(selfSuper.userId)
    expect(audits[0]?.newRow).not.toHaveProperty('passwordReset')
    expectSafeAuditRow(audits[0]?.oldRow, [PASSWORD_INITIAL])
    expectSafeAuditRow(audits[0]?.newRow, [PASSWORD_INITIAL])
  })

  it('PATCH 入参校验：无 body/空字段/非法状态/密码与显示名越界/未知字段返回 400；不存在或非法 userId 返回 404；不支持删除与角色修改', async () => {
    const before = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    const auditCountBefore = (await userUpdateAudits(resetTarget.userId)).length

    const noBody = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${resetTarget.userId}`,
      headers: { cookie: superActorCookie },
    })
    expect(noBody.statusCode).toBe(400)
    expect(noBody.json()).toMatchObject({ error: 'INVALID_INPUT' })

    const invalidPayloads: Array<Record<string, unknown>> = [
      {},
      { status: 'deleted' },
      { status: 'ACTIVE' },
      { newPassword: '12345' },
      { newPassword: 'x'.repeat(101) },
      { newPassword: 123456 },
      { displayName: '' },
      { displayName: '   ' },
      { displayName: 'x'.repeat(51) },
      { displayName: 123 },
      { roleCode: 'admin' },
      { roleCode: 'super_admin', status: 'disabled' },
      { status: 'active', canManageUsers: true },
    ]
    for (const payload of invalidPayloads) {
      const res = await patchUser(resetTarget.userId, payload)
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: 'INVALID_INPUT' })
      expect(typeof res.json().message).toBe('string')
      expect(res.json().message.length).toBeGreaterThan(0)
    }
    const blockedRole = await patchUser(resetTarget.userId, { roleCode: 'super_admin' })
    expect(blockedRole.statusCode).toBe(400)
    expect(blockedRole.json().message).toContain('不支持修改角色')

    const after = await prisma.user.findUnique({ where: { userId: resetTarget.userId } })
    expect(after?.roleId).toBe(before?.roleId)
    expect(after?.displayName).toBe(before?.displayName)
    expect(after?.status).toBe(before?.status)
    expect(after?.passwordHash).toBe(before?.passwordHash)
    expect(await userUpdateAudits(resetTarget.userId)).toHaveLength(auditCountBefore)

    const missing = await patchUser(randomUUID(), { status: 'active' })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ error: 'USER_NOT_FOUND' })
    const malformed = await patchUser('not-a-uuid', { status: 'active' })
    expect(malformed.statusCode).toBe(404)
    expect(malformed.json()).toMatchObject({ error: 'USER_NOT_FOUND' })
    const ghostAudits = await prisma.auditLog.findMany({ where: { entityType: 'user', entityId: 'not-a-uuid', action: 'UPDATE' } })
    expect(ghostAudits).toHaveLength(0)

    // 不提供账号删除接口：DELETE 落到 404，账号仍存在（删除只允许本人通过 DELETE /api/auth/me 注销）
    const deleteAttempt = await app.inject({
      method: 'DELETE',
      url: `/api/auth/users/${resetTarget.userId}`,
      headers: { cookie: superActorCookie },
    })
    expect(deleteAttempt.statusCode).toBe(404)
    expect(deleteAttempt.json()).toMatchObject({ error: 'NOT_FOUND' })
    expect(await prisma.user.findUnique({ where: { userId: resetTarget.userId } })).not.toBeNull()
  })

  it('最后一位 active 超管保护：仅剩一位时停用返回 409 LAST_SUPER_ADMIN；还有其他 active 超管时允许停用；不触碰库中已有账号', async () => {
    // 临时给普通管理员开 canManageUsers，模拟非超管账号管理者停用超管；finally 必定恢复。
    await prisma.role.update({ where: { roleCode: 'admin' }, data: { canManageUsers: true } })
    try {
      // 不属于本测试的 active 超管（如隔离库中其他测试 seed 出的开发账号）只统计、绝不修改或停用。
      const preExistingActiveSuperAdmins = await prisma.user.count({
        where: { status: 'active', role: { roleCode: 'super_admin' }, userId: { notIn: createdUserIds } },
      })

      const disablePeer = await patchUser(peerSuper.userId, { status: 'disabled' }, adminActorCookie)
      expect(disablePeer.statusCode).toBe(200)
      expect(disablePeer.json().user).toMatchObject({ status: 'disabled' })
      expect((await prisma.user.findUnique({ where: { userId: peerSuper.userId } }))?.status).toBe('disabled')

      if (preExistingActiveSuperAdmins === 0) {
        // 先停用本测试其余临时超管，把 lastSuper 变成库中唯一 active 超管；库中已有账号在 if 外绝不被触碰。
        const disableActor = await patchUser(superActor.userId, { status: 'disabled' }, adminActorCookie)
        expect(disableActor.statusCode).toBe(200)
        const disableSelf = await patchUser(selfSuper.userId, { status: 'disabled' }, adminActorCookie)
        expect(disableSelf.statusCode).toBe(200)
        const activeBefore = await prisma.user.count({ where: { status: 'active', role: { roleCode: 'super_admin' } } })
        expect(activeBefore).toBe(1)

        const blocked = await patchUser(lastSuper.userId, { status: 'disabled' }, adminActorCookie)
        expect(blocked.statusCode).toBe(409)
        expect(blocked.json()).toMatchObject({ error: 'LAST_SUPER_ADMIN' })
        expect((await prisma.user.findUnique({ where: { userId: lastSuper.userId } }))?.status).toBe('active')
        expect(await userUpdateAudits(lastSuper.userId)).toHaveLength(0)

        // 保护只拦停用：最后一位超管仍可修改显示名。
        const renamed = await patchUser(lastSuper.userId, { displayName: '最后超管' }, adminActorCookie)
        expect(renamed.statusCode).toBe(200)
        expect(renamed.json().user).toMatchObject({ displayName: '最后超管', status: 'active' })
        const lastAudits = await userUpdateAudits(lastSuper.userId)
        expect(lastAudits).toHaveLength(1)
        expect(lastAudits[0]?.newRow).not.toHaveProperty('passwordReset')
        expectSafeAuditRow(lastAudits[0]?.oldRow)
        expectSafeAuditRow(lastAudits[0]?.newRow)
      } else {
        // 库中本来就有其他 active 超管：不能为构造“最后一位”而停用现有账号；验证接口仍允许停用临时超管，且原有账号保持不动。
        const allowed = await patchUser(lastSuper.userId, { status: 'disabled' }, adminActorCookie)
        expect(allowed.statusCode).toBe(200)
        expect(allowed.json().user).toMatchObject({ status: 'disabled' })
        const remainingActive = await prisma.user.count({ where: { status: 'active', role: { roleCode: 'super_admin' } } })
        expect(remainingActive).toBeGreaterThanOrEqual(preExistingActiveSuperAdmins)
        expect(remainingActive).toBeGreaterThanOrEqual(1)
        const preExistingStillActive = await prisma.user.count({
          where: { status: 'active', role: { roleCode: 'super_admin' }, userId: { notIn: createdUserIds } },
        })
        expect(preExistingStillActive).toBe(preExistingActiveSuperAdmins)
      }
    } finally {
      await prisma.role.update({ where: { roleCode: 'admin' }, data: { canManageUsers: adminCanManageUsersBefore } })
    }
  })
})
