/**
 * 模块：会话用户与权限守卫（个人主页/离线视频导入复用 · 2026-12-23）
 * 职责：从签名 Cookie 恢复 active 用户并读取 role；提供 requireSessionUser / requirePermission，统一 401/403 响应。
 * 边界：只做接口层认证与权限位判断；不替代数据库约束，不修改用户状态，不写业务数据。
 * 关联：auth/session.ts、routes/auth.ts、routes/video-imports.ts、routes/admin-annotations.ts；role 权限位（含 canHandleConfuse、canViewOthersResults、预留的 canExportData/canManageUsers）。
 */
import type { FastifyReply, FastifyRequest } from 'fastify'
import { loadEnv } from '../config/env.ts'
import { prisma } from '../db/prisma.ts'
import { readSessionCookie, verifySessionToken } from './session.ts'

export type PermissionKey =
  | 'canLabel'
  | 'canViewProgress'
  | 'canViewOthersResults'
  | 'canImportSplit'
  | 'visionData'
  | 'canHandleConfuse'
  | 'canExportData'
  | 'canManageUsers'

/** 读取会话 Cookie 对应的 active 用户（含 role）；无效/过期/禁用返回 null。 */
export async function findSessionUser(request: FastifyRequest) {
  const token = readSessionCookie(request.headers.cookie)
  if (!token) return null
  const payload = verifySessionToken(token, loadEnv().AUTH_SECRET)
  if (!payload) return null
  const user = await prisma.user.findUnique({ where: { userId: payload.sub }, include: { role: true } })
  if (!user || user.status !== 'active') return null
  return user
}

/** 要求已登录；未登录时写 401 并返回 null。 */
export async function requireSessionUser(request: FastifyRequest, reply: FastifyReply) {
  const user = await findSessionUser(request)
  if (!user) {
    await reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    return null
  }
  return user
}

/** 要求已登录且当前 role 的指定权限位为 true；否则分别写 401/403 并返回 null。 */
export async function requirePermission(request: FastifyRequest, reply: FastifyReply, permission: PermissionKey) {
  const user = await requireSessionUser(request, reply)
  if (!user) return null
  if (!user.role[permission]) {
    await reply.code(403).send({ error: 'FORBIDDEN', message: '当前账号没有执行此操作的权限' })
    return null
  }
  return user
}
