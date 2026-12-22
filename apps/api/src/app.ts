/**
 * 模块：Fastify 应用组装（T03 数据库连接 + T04 开发登录）
 * 职责：创建 Fastify 实例、注册 health / meta / auth 路由与 404 处理，供 server 与测试复用。
 * 边界：不监听端口、不创建数据库连接、不包含业务编排逻辑；DB 连接在 src/db/prisma.ts，登录逻辑在 routes/auth.ts。
 * 关联：ADR-0002、ADR-0006；tasks T02/T03；开发登录（2026-12-22）。
 */
import Fastify, { type FastifyInstance } from 'fastify'
import { healthRoutes } from './routes/health.ts'
import { metaRoutes } from './routes/meta.ts'
import { authRoutes } from './routes/auth.ts'

export interface BuildAppOptions {
  logger?: boolean
}

/** 组装 API 实例（不监听端口），供 server 与测试复用。 */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false })

  app.register(healthRoutes)
  app.register(metaRoutes)
  app.register(authRoutes)
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: 'NOT_FOUND',
      message: `Route ${request.method} ${request.url} not found`,
    })
  })

  return app
}
