/**
 * 模块：数据资产统计路由（数据资产 · 2026-12-31）
 * 职责：GET /api/data-assets 仅 super_admin 可读；按 data_video.segment_seconds 聚合返回姿态数据的数量与占比，音频数据返回空占位。
 * 边界：只读聚合 data_video，不写任何表、不读磁盘文件、不统计音频；二级权限写死仅超管（非超管 403）。
 * 关联：routes/auth.ts、routes/roles.ts、prisma/schema.prisma（DataVideo）、web dataAssets.ts / AppProfileView.vue。
 */
import type { FastifyInstance } from 'fastify'
import { requireSessionUser } from '../auth/require-user.ts'
import { prisma } from '../db/prisma.ts'

function percentOf(count: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((count / total) * 1000) / 10
}

export async function dataAssetRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/data-assets', async (request, reply) => {
    const viewer = await requireSessionUser(request, reply)
    if (!viewer) return
    if (viewer.role.roleCode !== 'super_admin') {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '仅超级管理员可以查看数据资产' })
    }
    const grouped = await prisma.dataVideo.groupBy({
      by: ['segmentSeconds'],
      _count: { _all: true },
    })
    const rows = grouped
      .map((row) => ({ segmentSeconds: row.segmentSeconds, count: row._count._all }))
      .sort((left, right) => left.segmentSeconds - right.segmentSeconds)
    const total = rows.reduce((sum, row) => sum + row.count, 0)
    return {
      pose: {
        total,
        segments: rows.map((row) => ({
          segmentSeconds: row.segmentSeconds,
          count: row.count,
          percent: percentOf(row.count, total),
        })),
      },
      // 音频标注/音频数据尚未接入，先返回空占位。
      audio: { total: 0, segments: [] },
    }
  })
}
