/**
 * 模块：Fastify 应用组装（T03 数据库连接 + T04 开发登录 + 离线视频切分上传）
 * 职责：创建 Fastify 实例，注册 multipart、health / meta / auth / role / data-assets / video-imports / split-plans / pose-clips / pose-annotations / admin-annotations / assistant / audit-logs / audio 路由与 404 处理，供 server 与测试复用。
 * 边界：不监听端口、不创建数据库连接、不包含业务编排逻辑；DB 连接在 src/db/prisma.ts，登录在 routes/auth.ts，导入任务在 media/videoImportJobs.ts，姿态预览只读 data_video，姿态标注只写 annotation_result / salary_counter。
 * 关联：ADR-0002、ADR-0006、ADR-0014；tasks T02/T03；开发登录（2026-12-22）；离线视频切分（2026-12-23）；姿态标注预览（2026-12-27）；基础姿态标注（2026-12-31）。
 */
import Fastify, { type FastifyInstance } from 'fastify'
import multipart from '@fastify/multipart'
import { healthRoutes } from './routes/health.ts'
import { metaRoutes } from './routes/meta.ts'
import { authRoutes } from './routes/auth.ts'
import { videoImportRoutes } from './routes/video-imports.ts'
import { poseAnnotationRoutes } from './routes/pose-annotations.ts'
import { poseClipRoutes } from './routes/pose-clips.ts'
import { adminAnnotationRoutes } from './routes/admin-annotations.ts'
import { assistantRoutes } from './routes/assistant.ts'
import { auditLogRoutes } from './routes/audit-logs.ts'
import { audioRoutes } from './routes/audio.ts'
import { dataAssetRoutes } from './routes/data-assets.ts'
import { roleRoutes } from './routes/roles.ts'
import { splitPlanRoutes } from './routes/split-plans.ts'

export interface BuildAppOptions {
  logger?: boolean
}

/** 组装 API 实例（不监听端口），供 server 与测试复用。 */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false })

  app.register(multipart, {
    limits: {
      fileSize: 2 * 1024 * 1024 * 1024,
      files: 1,
      fields: 10,
    },
  })
  app.register(healthRoutes)
  app.register(metaRoutes)
  app.register(authRoutes)
  app.register(roleRoutes)
  app.register(dataAssetRoutes)
  app.register(videoImportRoutes)
  app.register(splitPlanRoutes)
  app.register(poseClipRoutes)
  app.register(poseAnnotationRoutes)
  app.register(adminAnnotationRoutes)
  app.register(assistantRoutes)
  app.register(auditLogRoutes)
  app.register(audioRoutes)
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: 'NOT_FOUND',
      message: `Route ${request.method} ${request.url} not found`,
    })
  })

  return app
}
