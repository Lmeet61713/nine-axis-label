/**
 * 模块：元信息路由（T02）
 * 职责：GET /api/meta 返回应用阶段、shared 冻结参数与角色枚举。
 * 边界：只读元信息；不写数据、不承载业务状态。
 * 关联：PRD v2.6 §10.1；tasks T02。
 */
import type { FastifyInstance } from 'fastify'
import { FROZEN_PARAMS, ROLES } from '@nine-axis-label/shared'

export async function metaRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/meta', async () => ({
    name: 'nine-axis-label',
    stage: 'framework-scaffold',
    frozenParams: FROZEN_PARAMS,
    roles: ROLES,
  }))
}
