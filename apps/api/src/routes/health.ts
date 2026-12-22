/**
 * 模块：健康检查路由（T03 数据库连接）
 * 职责：GET /api/health 返回服务状态、阶段、时间及数据库 SELECT 1 连通结果。
 * 边界：只做只读连通检查，不查询业务表、不暴露连接串/密码；数据库失败返回 503（不回显底层错误）。
 * 关联：ADR-0002、ADR-0006；tasks T03。
 */
import type { FastifyInstance } from 'fastify'
import { checkDatabase } from '../db/prisma.ts'

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/health', async (_request, reply) => {
    const db = await checkDatabase()
    if (!db.ok) {
      app.log.error(
        { err: db.error instanceof Error ? db.error : String(db.error) },
        'database health check failed',
      )
      return reply.code(503).send({
        status: 'degraded',
        service: 'nine-axis-label-api',
        stage: 'db-connected',
        time: new Date().toISOString(),
        database: { status: 'error' },
      })
    }
    return {
      status: 'ok',
      service: 'nine-axis-label-api',
      stage: 'db-connected',
      time: new Date().toISOString(),
      database: { status: 'ok', latencyMs: db.latencyMs },
    }
  })
}
