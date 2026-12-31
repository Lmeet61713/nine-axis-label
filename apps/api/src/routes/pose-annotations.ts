/**
 * 模块：姿态窗口标注写入路由（基础姿态标注 · 2026-12-31）
 * 职责：PUT /api/pose/clips/:videoId/annotation 校验 can_label 与标签白名单后，在同一事务写入 annotation_result（data_id 唯一 = 一人一结果，annotator_id 记录标注人）与 salary_counter +1；本人重复提交只更新 label、不重复计数。
 * 边界：一窗口一结果，他人已标注一律 409（含超管不覆盖）；只写 annotation_result / salary_counter，不写 data_pose / data_video、不改 schema、不回写 labels_txt；不含草稿、审核、返工、多人聚合。
 * 关联：auth/require-user.ts、split/txt.ts（POSE_LABELS）、routes/pose-clips.ts（列表回传标注状态）、docs/数据模型对齐.md §5/§6；ADR-0008。
 */
import type { FastifyInstance } from 'fastify'
import { requirePermission } from '../auth/require-user.ts'
import { prisma } from '../db/prisma.ts'
import { POSE_LABELS } from '../split/txt.ts'

const LABEL_SET: ReadonlySet<string> = new Set(POSE_LABELS)

/** 只接受正整数 videoId；非法返回 null。 */
function parseVideoId(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null
  const videoId = Number(raw)
  return Number.isSafeInteger(videoId) ? videoId : null
}

/** 从 JSON body 取标签并去空白；非字符串或空白返回 null。 */
function readLabel(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const value = (body as { label?: unknown }).label
  if (typeof value !== 'string') return null
  const label = value.trim()
  return label.length > 0 ? label : null
}

export async function poseAnnotationRoutes(app: FastifyInstance): Promise<void> {
  app.put('/api/pose/clips/:videoId/annotation', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canLabel')
    if (!viewer) return

    const videoId = parseVideoId((request.params as { videoId?: string }).videoId ?? '')
    if (videoId === null) {
      return reply.code(400).send({ error: 'INVALID_VIDEO_ID', message: '视频编号不合法' })
    }
    const label = readLabel(request.body)
    if (label === null || !LABEL_SET.has(label)) {
      return reply.code(400).send({ error: 'INVALID_LABEL', message: '标签不在可选范围内' })
    }

    const pose = await prisma.dataPose.findUnique({
      where: { videoId },
      select: { txtId: true },
    })
    if (!pose) {
      return reply.code(404).send({ error: 'CLIP_NOT_FOUND', message: '该窗口没有对应的待标注数据' })
    }

    try {
      const saved = await prisma.$transaction(async (tx) => {
        const existing = await tx.annotationResult.findUnique({ where: { dataId: pose.txtId } })
        if (existing && existing.annotatorId !== viewer.userId) {
          throw new AlreadyAnnotatedError()
        }
        if (existing) {
          // 本人改标签：不重复计数，只刷新标注时间。
          if (existing.label === label) return existing
          return tx.annotationResult.update({
            where: { dataId: pose.txtId },
            data: { label, annotatedAt: new Date() },
          })
        }
        const created = await tx.annotationResult.create({
          data: { dataId: pose.txtId, annotatorId: viewer.userId, label },
        })
        await tx.salaryCounter.upsert({
          where: { userId: viewer.userId },
          create: { userId: viewer.userId, annotatedCount: 1 },
          update: { annotatedCount: { increment: 1 } },
        })
        return created
      })

      request.log.info(
        { poseTrace: { kind: 'annotation', result: 'ok', videoId, userId: viewer.userId } },
        'pose trace',
      )
      return {
        videoId,
        label: saved.label,
        annotatedAt: saved.annotatedAt.toISOString(),
        mine: true,
      }
    } catch (error) {
      // 并发写入同一 data_id：唯一约束冲突，视为已被他人标注。
      if (error instanceof AlreadyAnnotatedError || (error as { code?: string } | null)?.code === 'P2002') {
        request.log.info(
          { poseTrace: { kind: 'annotation', result: 'already_annotated', videoId, userId: viewer.userId } },
          'pose trace',
        )
        return reply.code(409).send({ error: 'ALREADY_ANNOTATED', message: '该窗口已被其他标注员标注，不能覆盖' })
      }
      throw error
    }
  })
}

class AlreadyAnnotatedError extends Error {
  constructor() {
    super('already annotated')
    this.name = 'AlreadyAnnotatedError'
  }
}
