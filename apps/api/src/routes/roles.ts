/**
 * 模块：角色权限管理路由（权限分级 · 2026-12-31）
 * 职责：仅 super_admin 可列出三角色权限矩阵，并修改 admin / annotator 的一级权限（canLabel、visionData、canHandleConfuse、canViewOthersResults）；二级权限（查看进度、导入切分、预留的数据导出、账号创建管理）只读不可改，super_admin 自身锁定不可改。权限修改在同一事务设置 actor，由 role 审计触发器记录。
 * 边界：只读写 role 表权限列；不增删角色/用户，不改 user 或业务表；权限变更后由各接口读取最新 role 行即时生效。
 * 关联：auth/require-user.ts、routes/auth.ts、prisma/schema.prisma（Role）、docs/adr/ADR-0016、ADR-0025、docs/数据模型对齐.md。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { findSessionUser } from '../auth/require-user.ts'
import { setAuditActor } from '../db/audit.ts'
import { prisma } from '../db/prisma.ts'

/** 一级权限：允许超管分别开关给普通管理员 / 标注员。 */
const EDITABLE_KEYS = ['canLabel', 'visionData', 'canHandleConfuse', 'canViewOthersResults'] as const
type EditableKey = (typeof EDITABLE_KEYS)[number]
/** 二级权限：写死仅超管，接口拒绝修改。 */
const READONLY_KEYS = new Set<string>(['canViewProgress', 'canImportSplit', 'canExportData', 'canManageUsers'])
const TARGET_ROLES = new Set<string>(['admin', 'annotator'])

type RoleRow = {
  roleCode: string
  roleName: string
  canLabel: boolean
  canViewProgress: boolean
  canViewOthersResults: boolean
  canImportSplit: boolean
  visionData: boolean
  canHandleConfuse: boolean
  canExportData: boolean
  canManageUsers: boolean
}

function serializeRole(role: RoleRow) {
  return {
    roleCode: role.roleCode,
    roleName: role.roleName,
    permissions: {
      canLabel: role.canLabel,
      canViewProgress: role.canViewProgress,
      canViewOthersResults: role.canViewOthersResults,
      canImportSplit: role.canImportSplit,
      visionData: role.visionData,
      canHandleConfuse: role.canHandleConfuse,
      canExportData: role.canExportData,
      canManageUsers: role.canManageUsers,
    },
  }
}

async function requireSuperAdmin(request: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const user = await findSessionUser(request)
  if (!user) {
    await reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    return null
  }
  if (user.role.roleCode !== 'super_admin') {
    await reply.code(403).send({ error: 'FORBIDDEN', message: '只有超级管理员可以管理权限' })
    return null
  }
  return user.userId
}

export async function roleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/roles/permissions', async (request, reply) => {
    if (!(await requireSuperAdmin(request, reply))) return
    const roles = await prisma.role.findMany({ orderBy: { roleId: 'asc' } })
    return { roles: roles.map(serializeRole) }
  })

  app.patch('/api/roles/:roleCode/permissions', async (request, reply) => {
    const actorUserId = await requireSuperAdmin(request, reply)
    if (!actorUserId) return
    const roleCode = (request.params as { roleCode?: string }).roleCode ?? ''
    if (roleCode === 'super_admin') {
      return reply.code(403).send({ error: 'ROLE_LOCKED', message: '超级管理员权限固定为全部开启，不能修改' })
    }
    if (!TARGET_ROLES.has(roleCode)) {
      return reply.code(400).send({ error: 'INVALID_ROLE', message: '只能修改普通管理员或标注员的权限' })
    }
    const body = request.body
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '请求体必须是权限对象' })
    }
    const updates: Partial<Record<EditableKey, boolean>> = {}
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (READONLY_KEYS.has(key)) {
        return reply.code(400).send({ error: 'PERMISSION_READONLY', message: '二级权限仅超级管理员可用，不能修改' })
      }
      if (!(EDITABLE_KEYS as readonly string[]).includes(key)) {
        return reply.code(400).send({ error: 'INVALID_INPUT', message: `不支持的权限项：${key}` })
      }
      if (typeof value !== 'boolean') {
        return reply.code(400).send({ error: 'INVALID_INPUT', message: `权限项 ${key} 必须是布尔值` })
      }
      updates[key as EditableKey] = value
    }
    if (Object.keys(updates).length === 0) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '至少提供一个要修改的权限项' })
    }

    const role = await prisma.role.findUnique({ where: { roleCode } })
    if (!role) {
      return reply.code(400).send({ error: 'INVALID_ROLE', message: '角色不存在' })
    }
    const updated = await prisma.$transaction(async (tx) => {
      // role 审计触发器读取事务本地 actor；与权限更新同事务，审计失败会回滚权限更新。
      await setAuditActor(tx, actorUserId)
      return tx.role.update({
        where: { roleId: role.roleId },
        data: updates,
      })
    })
    request.log.info({ roleCode, keys: Object.keys(updates) }, 'role permissions updated')
    return { role: serializeRole(updated) }
  })
}
