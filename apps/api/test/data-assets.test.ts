/**
 * 模块：数据资产统计接口测试（数据资产 · 2026-12-31）
 * 职责：覆盖 GET /api/data-assets 的未登录 401、非超管 403、超管 200 聚合正确（按 segment_seconds 统计数量/占比，音频空占位）。
 * 边界：只读真实 PostgreSQL 现有 data_video 数据，不插入/删除业务数据；使用临时账号并结束后清理。
 * 关联：routes/data-assets.ts、routes/auth.ts、prisma/schema.prisma（DataVideo）、web dataAssets.ts。
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { createSessionToken, SESSION_COOKIE } from '../src/auth/session.ts'
import { loadEnv } from '../src/config/env.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

interface DataAssetsResponse {
  pose: {
    total: number
    segments: Array<{ segmentSeconds: number; count: number; percent: number }>
  }
  audio: {
    total: number
    segments: Array<{ segmentSeconds: number; count: number; percent: number }>
  }
}

let app: FastifyInstance
const createdUserIds: string[] = []
const cookies: Record<'super_admin' | 'admin' | 'annotator', string> = {
  super_admin: '',
  admin: '',
  annotator: '',
}

function cookieFor(userId: string): string {
  return `${SESSION_COOKIE}=${createSessionToken(userId, loadEnv().AUTH_SECRET)}`
}

function getAssets(cookie: string) {
  return app.inject({ method: 'GET', url: '/api/data-assets', headers: cookie ? { cookie } : {} })
}

beforeAll(async () => {
  app = buildApp()
  await app.ready()
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
  for (const roleCode of ['super_admin', 'admin', 'annotator'] as const) {
    const role = await prisma.role.findUniqueOrThrow({ where: { roleCode } })
    const user = await prisma.user.create({
      data: {
        username: `data_assets_${suffix}_${roleCode}`,
        passwordHash: 'data-assets-test-not-a-real-hash',
        displayName: `data_assets_${roleCode}`,
        roleId: role.roleId,
      },
      select: { userId: true },
    })
    createdUserIds.push(user.userId)
    cookies[roleCode] = cookieFor(user.userId)
  }
})

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { userId: { in: createdUserIds } } })
  }
  await app.close()
  await disconnectDatabase()
})

describe('数据资产统计接口', () => {
  it('未登录 401，普通管理员与标注员 403', async () => {
    expect((await getAssets('')).statusCode).toBe(401)
    expect((await getAssets(cookies.admin)).statusCode).toBe(403)
    expect((await getAssets(cookies.annotator)).statusCode).toBe(403)
  })

  it('超管读取姿态按秒数聚合结果与数据库一致，音频为空占位', async () => {
    const grouped = await prisma.dataVideo.groupBy({
      by: ['segmentSeconds'],
      _count: { _all: true },
    })
    const expected = grouped
      .map((row) => ({ segmentSeconds: row.segmentSeconds, count: row._count._all }))
      .sort((left, right) => left.segmentSeconds - right.segmentSeconds)
    const total = expected.reduce((sum, row) => sum + row.count, 0)

    const res = await getAssets(cookies.super_admin)
    expect(res.statusCode).toBe(200)
    const body = res.json() as DataAssetsResponse
    expect(body.pose.total).toBe(total)
    expect(body.pose.segments).toEqual(
      expected.map((row) => ({
        segmentSeconds: row.segmentSeconds,
        count: row.count,
        percent: total === 0 ? 0 : Math.round((row.count / total) * 1000) / 10,
      })),
    )
    expect(body.audio).toEqual({ total: 0, segments: [] })
  })
})
