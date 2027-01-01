/**
 * 模块：角色权限管理接口测试（权限分级 · 2026-12-31）
 * 职责：覆盖 GET/PATCH /api/roles/permissions 的登录与超管校验、一级权限（canLabel、visionData、canHandleConfuse、canViewOthersResults）开关与 /auth/me 同步、二级权限只读拒绝、super_admin 锁定拒绝与入参校验。
 * 边界：使用临时账号与真实 PostgreSQL；测试会临时改动 role 权限并在 afterAll 恢复原值，不触碰用户、窗口与标注结果。
 * 关联：routes/roles.ts、routes/auth.ts、prisma/schema.prisma（Role）、docs/adr/ADR-0016、ADR-0025。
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
  canHandleConfuse: boolean
  canExportData: boolean
  canManageUsers: boolean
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
      canHandleConfuse: boolean
      canExportData: boolean
      canManageUsers: boolean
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
          canHandleConfuse: role.canHandleConfuse,
          canExportData: role.canExportData,
          canManageUsers: role.canManageUsers,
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
  it('未登录返回 401，普通管理员与标注员访问权限管理返回 403（仅超管可管理）', async () => {
    expect((await getPermissions('')).statusCode).toBe(401)
    expect((await patchPermissions('', 'annotator', { visionData: false })).statusCode).toBe(401)
    for (const roleCode of ['admin', 'annotator'] as const) {
      expect((await getPermissions(cookies[roleCode])).statusCode).toBe(403)
      expect((await patchPermissions(cookies[roleCode], 'annotator', { visionData: false })).statusCode).toBe(403)
    }
  })

  it('超管读取三角色权限矩阵：查看他人结果管理员默认开、标注员默认关，其余二级权限仅超管为 true', async () => {
    const res = await getPermissions(cookies.super_admin)
    expect(res.statusCode).toBe(200)
    const body = res.json() as PermissionsResponse
    expect(body.roles.map((role) => role.roleCode)).toEqual(['annotator', 'admin', 'super_admin'])
    expect(body.roles.every((role) => typeof role.permissions.visionData === 'boolean')).toBe(true)
    const admin = body.roles.find((role) => role.roleCode === 'admin')
    const annotator = body.roles.find((role) => role.roleCode === 'annotator')
    const superAdmin = body.roles.find((role) => role.roleCode === 'super_admin')
    expect(admin?.permissions).toMatchObject({
      canLabel: true,
      canViewProgress: false,
      canViewOthersResults: true,
      canImportSplit: false,
      visionData: true,
      canHandleConfuse: true,
      canExportData: false,
      canManageUsers: false,
    })
    expect(annotator?.permissions).toMatchObject({
      canLabel: true,
      canViewProgress: false,
      canViewOthersResults: false,
      canImportSplit: false,
      visionData: true,
      canHandleConfuse: false,
      canExportData: false,
      canManageUsers: false,
    })
    expect(superAdmin?.permissions).toEqual({
      canLabel: true,
      canViewProgress: true,
      canViewOthersResults: true,
      canImportSplit: true,
      visionData: true,
      canHandleConfuse: true,
      canExportData: true,
      canManageUsers: true,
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

  it('超管可开关普通管理员的一级权限 canLabel（默认开启），并成功恢复', async () => {
    const off = await patchPermissions(cookies.super_admin, 'admin', { canLabel: false })
    expect(off.statusCode).toBe(200)
    expect((off.json() as { role: { permissions: { canLabel: boolean } } }).role.permissions.canLabel).toBe(false)
    const meOff = await getMe(cookies.admin)
    expect((meOff.json() as { user: { permissions: { canLabel: boolean } } }).user.permissions.canLabel).toBe(false)

    const on = await patchPermissions(cookies.super_admin, 'admin', { canLabel: true })
    expect(on.statusCode).toBe(200)
    const meOn = await getMe(cookies.admin)
    expect((meOn.json() as { user: { permissions: { canLabel: boolean } } }).user.permissions.canLabel).toBe(true)
  })

  it('超管可开关普通管理员的处理抄送标注权限，默认管理员开、标注员关，并成功恢复', async () => {
    const off = await patchPermissions(cookies.super_admin, 'admin', { canHandleConfuse: false })
    expect(off.statusCode).toBe(200)
    expect((off.json() as { role: { permissions: { canHandleConfuse: boolean } } }).role.permissions.canHandleConfuse).toBe(false)
    const meOff = await getMe(cookies.admin)
    expect((meOff.json() as { user: { permissions: { canHandleConfuse: boolean } } }).user.permissions.canHandleConfuse).toBe(false)

    const on = await patchPermissions(cookies.super_admin, 'admin', { canHandleConfuse: true })
    expect(on.statusCode).toBe(200)
    const meOn = await getMe(cookies.admin)
    expect((meOn.json() as { user: { permissions: { canHandleConfuse: boolean } } }).user.permissions.canHandleConfuse).toBe(true)

    const annotatorOn = await patchPermissions(cookies.super_admin, 'annotator', { canHandleConfuse: true })
    expect(annotatorOn.statusCode).toBe(200)
    const annotatorOff = await patchPermissions(cookies.super_admin, 'annotator', { canHandleConfuse: false })
    expect(annotatorOff.statusCode).toBe(200)
    expect((annotatorOff.json() as { role: { permissions: { canHandleConfuse: boolean } } }).role.permissions.canHandleConfuse).toBe(false)
  })

  it('超管可开关查看他人结果权限：普通管理员默认开、标注员默认关，并成功恢复', async () => {
    const adminOff = await patchPermissions(cookies.super_admin, 'admin', { canViewOthersResults: false })
    expect(adminOff.statusCode).toBe(200)
    expect((adminOff.json() as { role: { permissions: { canViewOthersResults: boolean } } }).role.permissions.canViewOthersResults).toBe(false)
    const adminMeOff = await getMe(cookies.admin)
    expect((adminMeOff.json() as { user: { permissions: { canViewOthersResults: boolean } } }).user.permissions.canViewOthersResults).toBe(false)
    const adminOn = await patchPermissions(cookies.super_admin, 'admin', { canViewOthersResults: true })
    expect(adminOn.statusCode).toBe(200)
    const adminMeOn = await getMe(cookies.admin)
    expect((adminMeOn.json() as { user: { permissions: { canViewOthersResults: boolean } } }).user.permissions.canViewOthersResults).toBe(true)

    const annotatorOn = await patchPermissions(cookies.super_admin, 'annotator', { canViewOthersResults: true })
    expect(annotatorOn.statusCode).toBe(200)
    expect((annotatorOn.json() as { role: { permissions: { canViewOthersResults: boolean } } }).role.permissions.canViewOthersResults).toBe(true)
    const annotatorMeOn = await getMe(cookies.annotator)
    expect((annotatorMeOn.json() as { user: { permissions: { canViewOthersResults: boolean } } }).user.permissions.canViewOthersResults).toBe(true)
    const annotatorOff = await patchPermissions(cookies.super_admin, 'annotator', { canViewOthersResults: false })
    expect(annotatorOff.statusCode).toBe(200)
    const annotatorMeOff = await getMe(cookies.annotator)
    expect((annotatorMeOff.json() as { user: { permissions: { canViewOthersResults: boolean } } }).user.permissions.canViewOthersResults).toBe(false)
  })

  it('超级管理员自身权限锁定不可改；查看他人结果已是一级权限，其余二级及预留权限仍不可改', async () => {
    const locked = await patchPermissions(cookies.super_admin, 'super_admin', { visionData: false })
    expect(locked.statusCode).toBe(403)
    expect(locked.json()).toMatchObject({ error: 'ROLE_LOCKED' })

    for (const key of ['canViewProgress', 'canImportSplit', 'canExportData', 'canManageUsers'] as const) {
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
