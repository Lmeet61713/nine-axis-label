/**
 * 模块：抄送标注管理员待办与终判路由（五人冲突抄送 · 2027-01-02）
 * 职责：仅 canHandleConfuse 可读/处理抄送案件；GET /api/admin/annotations 按 labelType/status 分页返回来源编号、标注类型、五票、分布、终判；POST 在行锁事务内校验满五票抄送且未处理，插入 admin_annotation_result 并把管理员最终标签同步到 annotation_result.label（不改五票、不计件）。
 * 边界：本轮只开放 label_type=0 姿态；label_type=1 明确不支持（表字段预留）；不扩大 canViewOthersResults，只给有权限者在案件范围内看五票；无改判/撤销接口；不写标注结果、data_pose/data_video 或 labels_txt。
 * 关联：auth/annotationState.ts、auth/labelerSlot.ts、db/audit.ts、routes/pose-annotations.ts、routes/pose-clips.ts；ADR-0022。
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { filledSlotCount, labeledSlots, voteDistribution } from '../auth/annotationState.ts'
import { slotAtOf } from '../auth/labelerSlot.ts'
import { requirePermission } from '../auth/require-user.ts'
import { setAuditActor } from '../db/audit.ts'
import { prisma } from '../db/prisma.ts'
import { POSE_LABELS } from '../split/txt.ts'

const LABEL_SET: ReadonlySet<string> = new Set(POSE_LABELS)
const LABEL_TYPE_POSE = 0
const LABEL_TYPE_AUDIO = 1

class AdminCaseError extends Error {
  code:
    | 'INVALID_QUERY'
    | 'LABEL_TYPE_UNSUPPORTED'
    | 'CASE_NOT_FOUND'
    | 'CASE_NOT_ELIGIBLE'
    | 'CASE_ALREADY_HANDLED'
  status: number

  constructor(code: AdminCaseError['code'], status: number, message: string) {
    super(message)
    this.name = 'AdminCaseError'
    this.code = code
    this.status = status
  }
}

const decisionSchema = z.object({
  labelType: z.number().int().min(0).max(1).optional().default(LABEL_TYPE_POSE),
  sourceId: z.string().trim().min(1).max(2000),
  finalLabel: z.string().trim().min(1).max(100),
})

interface ListQuery {
  labelType: number
  status: 'pending' | 'handled'
  page: number
  pageSize: number
}

function parseListQuery(raw: unknown): ListQuery {
  const record = (raw ?? {}) as Record<string, unknown>
  const labelTypeRaw = record.labelType === undefined ? String(LABEL_TYPE_POSE) : String(record.labelType)
  if (labelTypeRaw !== '0' && labelTypeRaw !== '1') {
    throw new AdminCaseError('INVALID_QUERY', 400, 'labelType 只能是 0 或 1')
  }
  if (labelTypeRaw === '1') {
    throw new AdminCaseError('LABEL_TYPE_UNSUPPORTED', 400, '音频标注尚未实现，当前只支持姿态抄送案件')
  }
  const statusRaw = record.status === undefined ? 'pending' : String(record.status)
  if (statusRaw !== 'pending' && statusRaw !== 'handled') {
    throw new AdminCaseError('INVALID_QUERY', 400, 'status 只能是 pending 或 handled')
  }
  const pageRaw = Number(record.page ?? 1)
  const pageSizeRaw = Number(record.pageSize ?? 20)
  return {
    labelType: LABEL_TYPE_POSE,
    status: statusRaw,
    page: Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1,
    pageSize: Number.isInteger(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(pageSizeRaw, 100) : 20,
  }
}

export async function adminAnnotationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/admin/annotations', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canHandleConfuse')
    if (!viewer) return
    let query: ListQuery
    try {
      query = parseListQuery(request.query)
    } catch (error) {
      if (error instanceof AdminCaseError) return reply.code(error.status).send({ error: error.code, message: error.message })
      throw error
    }

    // 抄送案件当前规模小；先读抄送行与管理员终判再按状态过滤/分页，避免对无关系字段做脆弱的 NOT EXISTS 拼接。
    const allRows = await prisma.annotationResult.findMany({
      where: { isConfuse: true },
      orderBy: [{ confuseAt: 'desc' }, { dataId: 'asc' }],
      include: { data: { include: { video: true } } },
    })
    const sourceIds = allRows.map((row) => row.dataId)
    const adminRows =
      sourceIds.length > 0
        ? await prisma.adminAnnotationResult.findMany({
            where: { labelType: LABEL_TYPE_POSE, sourceId: { in: sourceIds } },
            include: { handledBy: { select: { displayName: true, username: true } } },
          })
        : []
    const adminBySource = new Map(adminRows.map((row) => [row.sourceId, row]))
    const filtered = allRows.filter((row) =>
      query.status === 'handled' ? adminBySource.has(row.dataId) : !adminBySource.has(row.dataId),
    )
    const start = (query.page - 1) * query.pageSize
    const pageRows = filtered.slice(start, start + query.pageSize)
    const items = pageRows.map((row) => {
      const admin = adminBySource.get(row.dataId) ?? null
      const votes = labeledSlots(row).map((slot) => ({
        slotNo: slot.slotNo,
        label: slot.label,
        annotatedAt: (slotAtOf(row, slot.slotNo) ?? row.annotatedAt).toISOString(),
      }))
      const video = row.data.video
      return {
        sourceId: row.dataId,
        labelType: LABEL_TYPE_POSE,
        labelTypeName: '姿态',
        isConfuse: row.isConfuse,
        confuseAt: row.confuseAt?.toISOString() ?? null,
        filledSlots: filledSlotCount(row),
        votes,
        voteSummary: voteDistribution(votes.map((vote) => vote.label)),
        videoId: video.videoId,
        rawVideo: video.rawVideo,
        startSeconds: video.startSeconds,
        endSeconds: video.endSeconds,
        playUrl: `/api/pose/clips/${video.videoId}/video`,
        adminResult: admin
          ? {
              adminResultId: admin.adminResultId,
              labelType: admin.labelType,
              sourceId: admin.sourceId,
              finalLabel: admin.finalLabel,
              handledAt: admin.handledAt.toISOString(),
              handledBy: {
                displayName: admin.handledBy.displayName,
                username: admin.handledBy.username,
              },
            }
          : null,
      }
    })

    return {
      labels: [...POSE_LABELS],
      labelTypes: [{ value: LABEL_TYPE_POSE, name: '姿态' }],
      total: filtered.length,
      page: query.page,
      pageSize: query.pageSize,
      items,
    }
  })

  app.post('/api/admin/annotations', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canHandleConfuse')
    if (!viewer) return
    const parsed = decisionSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '输入不合法' })
    }
    const { labelType, sourceId, finalLabel } = parsed.data
    if (labelType === LABEL_TYPE_AUDIO) {
      return reply.code(400).send({ error: 'LABEL_TYPE_UNSUPPORTED', message: '音频标注尚未实现，当前只支持姿态抄送案件' })
    }
    if (!LABEL_SET.has(finalLabel)) {
      return reply.code(400).send({ error: 'INVALID_LABEL', message: '终判标签不在可选范围内' })
    }

    try {
      const saved = await prisma.$transaction(
        async (tx) => {
          await setAuditActor(tx, viewer.userId)
          // 与投票写入使用同一行锁：管理员裁决期间锁定该结果，确保五票冻结且不会与改票交错。
          await tx.$queryRaw`SELECT 1 FROM annotation_result WHERE data_id = ${sourceId} FOR UPDATE`
          const row = await tx.annotationResult.findUnique({ where: { dataId: sourceId } })
          if (!row) throw new AdminCaseError('CASE_NOT_FOUND', 404, '抄送案件不存在')
          if (!row.isConfuse || filledSlotCount(row) < 5) {
            throw new AdminCaseError('CASE_NOT_ELIGIBLE', 409, '该窗口不是满五票且最高众数≤2的抄送案件')
          }
          const existing = await tx.adminAnnotationResult.findUnique({
            where: { labelType_sourceId: { labelType: LABEL_TYPE_POSE, sourceId } },
            select: { adminResultId: true },
          })
          if (existing) throw new AdminCaseError('CASE_ALREADY_HANDLED', 409, '该抄送案件已被处理，终判不可修改')
          const created = await tx.adminAnnotationResult.create({
            data: {
              labelType: LABEL_TYPE_POSE,
              sourceId,
              finalLabel,
              handledByUserId: viewer.userId,
            },
            include: { handledBy: { select: { displayName: true, username: true } } },
          })
          // label 是下游导出用的“当前最终标签”快照；管理员终判证据仍在独立表，五票列完全不动。
          await tx.annotationResult.update({
            where: { dataId: sourceId },
            data: { label: finalLabel },
          })
          return created
        },
        { timeout: 15_000, maxWait: 5_000 },
      )
      request.log.info(
        { adminAnnotationTrace: { result: 'ok', labelType, sourceId, userId: viewer.userId } },
        'admin annotation trace',
      )
      return reply.code(201).send({
        adminResult: {
          adminResultId: saved.adminResultId,
          labelType: saved.labelType,
          sourceId: saved.sourceId,
          finalLabel: saved.finalLabel,
          handledAt: saved.handledAt.toISOString(),
          handledBy: {
            displayName: saved.handledBy.displayName,
            username: saved.handledBy.username,
          },
        },
      })
    } catch (error) {
      if (error instanceof AdminCaseError) {
        return reply.code(error.status).send({ error: error.code, message: error.message })
      }
      if ((error as { code?: string } | null)?.code === 'P2002') {
        return reply.code(409).send({ error: 'CASE_ALREADY_HANDLED', message: '该抄送案件已被处理，终判不可修改' })
      }
      throw error
    }
  })
}
