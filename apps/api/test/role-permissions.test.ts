/**
 * 模块：角色权限管理接口测试（权限分级 · 2026-12-31）
 * 职责：覆盖 GET/PATCH /api/roles/permissions 的登录与超管校验、一级权限（canLabel、visionData）开关与 /auth/me 同步、二级权限只读拒绝、super_admin 锁定拒绝与入参校验。
 * 边界：使用临时账号与真实 PostgreSQL；测试会临时改动 role 权限并在 afterAll 恢复原值，不触碰用户、窗口与标注结果。
 * 关联：routes/roles.ts、routes/auth.ts、prisma/schema.prisma（Role）、docs/adr/ADR-0016。
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

type RoleSnapshot = {
  roleId: number
  roleCode: string
  canLabel: boolean
  canViewProgress: boolean
  canViewOthersResults: boolean
  canImportSplit: boolean
  visionData: boolean
}

interface PermissionsResponse {
  roles: Array<{
    roleCode: string
    roleName: string
    permissions: {
      canLabel: boolean
      canViewProgress: boolean
      canViewOthersResults: boolean
      canImportSplit: boolean
      visionData: boolean
    }
  }>
}

let app: FastifyInstance
const prefix = `role_perm_${randomUUID().replaceAll('-', '').slice(0, 10)}`
const createdUserIds: string[] = []
const cookies: Record<'super_admin' | 'admin' | 'annotator', string> = {
  super_admin: '',
  admin: '',
  annotator: '',
}
const originalRoles: RoleSnapshot[] = []

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function getPermissions(cookie: string) {
  return app.inject({
    method: 'GET',
    url: '/api/roles/permissions',
    headers: cookie ? { cookie } : {},
  })
}

function patchPermissions(cookie: string, roleCode: string, payload: unknown) {
  return app.inject({
    method: 'PATCH',
    url: `/api/roles/${roleCode}/permissions`,
    headers: cookie ? { cookie } : {},
    payload: payload as Record<string, unknown>,
  })
}

function getMe(cookie: string) {
  return app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  if ((await prisma.role.count()) !== 3) throw new Error('role 表必须恰好有 3 行角色种子')
  const roles = await prisma.role.findMany({ orderBy: { roleId: 'asc' } })
  originalRoles.push(...roles.map((role) => ({ ...role })))

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  for (const roleCode of ['super_admin', 'admin', 'annotator'] as const) {
    const role = roles.find((item) => item.roleCode === roleCode)
    if (!role) throw new Error(`缺少角色 ${roleCode}`)
    const user = await prisma.user.create({
      data: {
        username: `role_perm_${suffix}_${roleCode}`,
        passwordHash: 'role-permissions-test-not-a-real-hash',
        displayName: `${prefix}_${roleCode}`,
        roleId: role.roleId,
      },
      select: { userId: true },
    })
    createdUserIds.push(user.userId)
    cookies[roleCode] = cookieFor(user.userId)
  }
})

afterAll(async () => {
  for (const role of originalRoles) {
    await prisma.role
      .update({
        where: { roleId: role.roleId },
        data: {
          canLabel: role.canLabel,
          canViewProgress: role.canViewProgress,
          canViewOthersResults: role.canViewOthersResults,
          canImportSplit: role.canImportSplit,
          visionData: role.visionData,
        },
      })
      .catch((error: unknown) => {
        console.warn(`[role-permissions.test] 恢复角色 ${role.roleCode} 权限失败`, error)
      })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  await app.close()
  await disconnectDatabase()
})

describe('角色权限管理接口', () => {
  it('未登录返回 401，普通管理员与标注员访问返回 403', async () => {
    expect((await getPermissions('')).statusCode).toBe(401)
    expect((await patchPermissions('', 'annotator', { visionData: false })).statusCode).toBe(401)
    for (const roleCode of ['admin', 'annotator'] as const) {
      expect((await getPermissions(cookies[roleCode])).statusCode).toBe(403)
      expect((await patchPermissions(cookies[roleCode], 'annotator', { visionData: false })).statusCode).toBe(403)
    }
  })

  it('超管读取三角色权限矩阵，包含 visionData，且二级权限仅超管为 true', async () => {
    const res = await getPermissions(cookies.super_admin)
    expect(res.statusCode).toBe(200)
    const body = res.json() as PermissionsResponse
    expect(body.roles.map((role) => role.roleCode)).toEqual(['annotator', 'admin', 'super_admin'])
    expect(body.roles.every((role) => typeof role.permissions.visionData === 'boolean')).toBe(true)
    const admin = body.roles.find((role) => role.roleCode === 'admin')
    const annotator = body.roles.find((role) => role.roleCode === 'annotator')
    const superAdmin = body.roles.find((role) => role.roleCode === 'super_admin')
    expect(admin?.permissions).toMatchObject({
      canLabel: false,
      canViewProgress: false,
      canViewOthersResults: false,
      canImportSplit: false,
      visionData: true,
    })
    expect(annotator?.permissions).toMatchObject({
      canLabel: true,
      canViewProgress: false,
      canViewOthersResults: false,
      canImportSplit: false,
      visionData: true,
    })
    expect(superAdmin?.permissions).toEqual({
      canLabel: true,
      canViewProgress: true,
      canViewOthersResults: true,
      canImportSplit: true,
      visionData: true,
    })
  })

  it('超管修改标注员 visionData 后 /auth/me 同步变化，改回后恢复', async () => {
    const off = await patchPermissions(cookies.super_admin, 'annotator', { visionData: false })
    expect(off.statusCode).toBe(200)
    expect((off.json() as { role: { permissions: { visionData: boolean } } }).role.permissions.visionData).toBe(false)
    const meOff = await getMe(cookies.annotator)
    expect(meOff.statusCode).toBe(200)
    expect((meOff.json() as { user: { permissions: { visionData: boolean } } }).user.permissions.visionData).toBe(false)

    const on = await patchPermissions(cookies.super_admin, 'annotator', { visionData: true })
    expect(on.statusCode).toBe(200)
    const meOn = await getMe(cookies.annotator)
    expect((meOn.json() as { user: { permissions: { visionData: boolean } } }).user.permissions.visionData).toBe(true)
  })

  it('超管可开关普通管理员的一级权限 canLabel，并成功恢复', async () => {
    const on = await patchPermissions(cookies.super_admin, 'admin', { canLabel: true })
    expect(on.statusCode).toBe(200)
    expect((on.json() as { role: { permissions: { canLabel: boolean } } }).role.permissions.canLabel).toBe(true)
    const meOn = await getMe(cookies.admin)
    expect((meOn.json() as { user: { permissions: { canLabel: boolean } } }).user.permissions.canLabel).toBe(true)

    const off = await patchPermissions(cookies.super_admin, 'admin', { canLabel: false })
    expect(off.statusCode).toBe(200)
    const meOff = await getMe(cookies.admin)
    expect((meOff.json() as { user: { permissions: { canLabel: boolean } } }).user.permissions.canLabel).toBe(false)
  })

  it('超级管理员自身权限锁定不可改，二级权限不可改', async () => {
    const locked = await patchPermissions(cookies.super_admin, 'super_admin', { visionData: false })
    expect(locked.statusCode).toBe(403)
    expect(locked.json()).toMatchObject({ error: 'ROLE_LOCKED' })

    for (const key of ['canViewProgress', 'canViewOthersResults', 'canImportSplit'] as const) {
      const readonly = await patchPermissions(cookies.super_admin, 'annotator', { [key]: true })
      expect(readonly.statusCode).toBe(400)
      expect(readonly.json()).toMatchObject({ error: 'PERMISSION_READONLY' })
    }
  })

  it('非法角色、未知权限项、非布尔值与空请求体返回 400', async () => {
    const badRole = await patchPermissions(cookies.super_admin, 'reviewer', { visionData: false })
    expect(badRole.statusCode).toBe(400)
    expect(badRole.json()).toMatchObject({ error: 'INVALID_ROLE' })

    const unknownKey = await patchPermissions(cookies.super_admin, 'annotator', { canFly: true })
    expect(unknownKey.statusCode).toBe(400)
    expect(unknownKey.json()).toMatchObject({ error: 'INVALID_INPUT' })

    const nonBoolean = await patchPermissions(cookies.super_admin, 'annotator', { visionData: 'yes' })
    expect(nonBoolean.statusCode).toBe(400)
    expect(nonBoolean.json()).toMatchObject({ error: 'INVALID_INPUT' })

    const empty = await patchPermissions(cookies.super_admin, 'annotator', {})
    expect(empty.statusCode).toBe(400)
    expect(empty.json()).toMatchObject({ error: 'INVALID_INPUT' })
  })
})
