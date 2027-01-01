/**
 * 模块：共享审计查询路由（审计扩展 · 2027-01-02）
 * 职责：仅 active super_admin 可调用 GET /api/audit-logs，按分页、实体类型、动作、操作者和时间过滤读取只增 audit_log，并补充操作者显示名。
 * 边界：只读、无改删接口；不返回密码/哈希/凭据（写入端已白名单化）；actor 账号已注销时 actor 为 null；不改审计表。
 * 关联：db/audit.ts、routes/auth.ts、routes/roles.ts、routes/split-plans.ts、web AppAuditView.vue；ADR-0026。
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { findSessionUser } from '../auth/require-user.ts'
import { prisma } from '../db/prisma.ts'

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  entityType: z.string().trim().max(64).optional(),
  action: z.string().trim().max(16).optional(),
  actorUserId: z.string().trim().uuid().optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
})

function parseOptionalDate(raw: string | undefined): Date | null | 'invalid' {
  if (raw === undefined || raw === '') return null
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? 'invalid' : parsed
}

export async function auditLogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/audit-logs', async (request, reply) => {
    const viewer = await findSessionUser(request)
    if (!viewer) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    if (viewer.role.roleCode !== 'super_admin') {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '只有超级管理员可以查看审计记录' })
    }
    const parsed = querySchema.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: parsed.error.issues[0]?.message ?? '查询参数不合法' })
    }
    const query = parsed.data
    const from = parseOptionalDate(query.from)
    const to = parseOptionalDate(query.to)
    if (from === 'invalid' || to === 'invalid') {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: '时间过滤必须是合法的日期时间' })
    }
    if (from && to && from.getTime() > to.getTime()) {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: '开始时间不能晚于结束时间' })
    }
    const where = {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(from || to
        ? {
            changedAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    }
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: [{ changedAt: 'desc' }, { auditId: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    const actorIds = [...new Set(rows.map((row) => row.actorUserId).filter((id): id is string => id !== null))]
    const actors =
      actorIds.length > 0
        ? await prisma.user.findMany({
            where: { userId: { in: actorIds } },
            select: { userId: true, username: true, displayName: true },
          })
        : []
    const actorById = new Map(actors.map((actor) => [actor.userId, actor]))
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: rows.map((row) => {
        const actor = row.actorUserId ? actorById.get(row.actorUserId) : undefined
        return {
          auditId: row.auditId.toString(),
          entityType: row.entityType,
          entityId: row.entityId,
          action: row.action,
          oldRow: row.oldRow,
          newRow: row.newRow,
          actorUserId: row.actorUserId,
          actor: actor ?? null,
          dbUser: row.dbUser,
          changedAt: row.changedAt.toISOString(),
        }
      }),
    }
  })
}
