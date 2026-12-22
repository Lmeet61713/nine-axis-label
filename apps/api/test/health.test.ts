/**
 * 模块：API 路由测试（T02/T03）
 * 职责：用 Fastify inject 覆盖 /api/health（含真实 PostgreSQL SELECT 1）、/api/meta 与未知路由 404。
 * 边界：不测业务表/迁移（数据建模待后续）；需要本机 PostgreSQL 已启动且 .env 已配置。
 * 关联：tasks T02/T03 验收。
 */
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { disconnectDatabase } from '../src/db/prisma.ts'

describe('scaffold routes', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = buildApp()
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    await disconnectDatabase()
  })

  it('GET /api/health 返回 ok 且数据库连通', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.status).toBe('ok')
    expect(body.service).toBe('nine-axis-label-api')
    expect(body.stage).toBe('db-connected')
    expect(typeof body.time).toBe('string')
    expect(body.database.status).toBe('ok')
    expect(typeof body.database.latencyMs).toBe('number')
  })

  it('GET /api/meta 返回来自 shared 的冻结参数与角色', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/meta' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.name).toBe('nine-axis-label')
    expect(body.frozenParams).toEqual({
      requiredAnnotationsPerSegment: 5,
      reviewSampleRate: 0.1,
      aggregationStrategy: 'max_confidence',
      clusterSegmentSize: 20,
      lockLeaseMinutes: 10,
      dataRetentionDays: 7,
    })
    expect(body.roles).toEqual(['annotator', 'admin', 'super_admin'])
  })

  it('未知路由返回 404 JSON', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/not-exist' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toMatchObject({ error: 'NOT_FOUND' })
  })
})
