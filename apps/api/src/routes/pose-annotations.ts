/**
 * 模块：姿态窗口标注写入路由（五人众数抄送 + 行锁并发保护 · 2027-01-02）
 * 职责：PUT /api/pose/clips/:videoId/annotation 校验 canLabel 后：事务内以 INSERT ON CONFLICT 取得结果行并 SELECT FOR UPDATE 串行化；按 user_id 找本人槽，首次占最小空槽或期望空闲槽（首次占列 salary_counter +1），已有槽改标签须带 expectedUpdatedAt 旧值校验；满 5 票冻结；第 5 票在同一事务计算最高众数，≤2 写 is_confuse/confuse_at 抄送并保持 label=NULL，≥3 写 label=多数标签（最终标签）、读取时按多数定稿。
 * 边界：一人一窗最多一列，不覆盖他人列、不写第六列；管理员终判不在本路由写；不改 data_pose/data_video、不写 labels_txt；首次完成时间 labeler_N_at 不再随改标签变化，labeler_N_updated_at 仅作最近修改/CAS token。
 * 关联：auth/annotationState.ts、auth/labelerSlot.ts、db/audit.ts、routes/pose-clips.ts、routes/admin-annotations.ts、routes/auth.ts；ADR-0019、ADR-0022。
 */
import type { FastifyInstance } from 'fastify'
import {
  LABELER_SLOTS,
  deriveAnnotationState,
  filledSlotCount,
  labeledSlots,
  majorityLabel,
} from '../auth/annotationState.ts'
import {
  slotAtData,
  slotAtOf,
  slotLabelData,
  slotLabelOf,
  slotUpdatedAtData,
  slotUpdatedAtOf,
  slotUserData,
  type LabelerSlot,
} from '../auth/labelerSlot.ts'
import { requirePermission } from '../auth/require-user.ts'
import { setAuditActor } from '../db/audit.ts'
import { prisma } from '../db/prisma.ts'
import { POSE_LABELS } from '../split/txt.ts'

const LABEL_SET: ReadonlySet<string> = new Set(POSE_LABELS)

type WriteErrorCode = 'SLOT_LOCKED' | 'WINDOW_FULL' | 'WINDOW_FROZEN' | 'ANNOTATION_OUT_OF_DATE'

class AnnotationWriteError extends Error {
  code: WriteErrorCode
  current?: { slotNo: LabelerSlot; label: string; updatedAt: string }

  constructor(code: WriteErrorCode, message: string, current?: { slotNo: LabelerSlot; label: string; updatedAt: string }) {
    super(message)
    this.name = 'AnnotationWriteError'
    this.code = code
    this.current = current
  }
}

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

/** 取可选的期望槽位号；未提供返回 null，非法返回 'invalid'。 */
function readSlotNo(body: unknown): LabelerSlot | null | 'invalid' {
  if (typeof body !== 'object' || body === null) return null
  const value = (body as { slotNo?: unknown }).slotNo
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) return 'invalid'
  return value as LabelerSlot
}

/** 取可选的 expectedUpdatedAt（ISO 时间）；非法返回 'invalid'。首次占列可不带。 */
function readExpectedUpdatedAt(body: unknown): Date | null | 'invalid' {
  if (typeof body !== 'object' || body === null) return null
  const value = (body as { expectedUpdatedAt?: unknown }).expectedUpdatedAt
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.trim().length === 0) return 'invalid'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'invalid' : parsed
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
    const requestedSlot = readSlotNo(request.body)
    if (requestedSlot === 'invalid') {
      return reply.code(400).send({ error: 'INVALID_SLOT', message: '标注槽位必须是 1–5 的整数' })
    }
    const expectedUpdatedAt = readExpectedUpdatedAt(request.body)
    if (expectedUpdatedAt === 'invalid') {
      return reply.code(400).send({ error: 'INVALID_EXPECTED_UPDATED_AT', message: 'expectedUpdatedAt 必须是合法时间' })
    }

    const pose = await prisma.dataPose.findUnique({
      where: { videoId },
      select: { txtId: true },
    })
    if (!pose) {
      return reply.code(404).send({ error: 'CLIP_NOT_FOUND', message: '该窗口没有对应的待标注数据' })
    }

    try {
      const saved = await prisma.$transaction(
        async (tx) => {
          // 审计触发器从该事务本地设置读取 actor；直接改库没有这个设置时 actor 为空。
          await setAuditActor(tx, viewer.userId)
          // 先保证行存在（并发首次建行由 data_id 唯一键串行），再锁行；后续读写都在这把行锁内。
          await tx.$executeRaw`INSERT INTO annotation_result (data_id) VALUES (${pose.txtId}) ON CONFLICT (data_id) DO NOTHING`
          await tx.$queryRaw`SELECT 1 FROM annotation_result WHERE data_id = ${pose.txtId} FOR UPDATE`
          const row = await tx.annotationResult.findUniqueOrThrow({ where: { dataId: pose.txtId } })
          const filled = filledSlotCount(row)
          const ownSlot = labeledSlots(row).find((item) => item.ownerUserId === viewer.userId)?.slotNo ?? null
          const now = new Date()

          if (ownSlot !== null) {
            const currentLabel = slotLabelOf(row, ownSlot)
            if (currentLabel === null) throw new Error('annotation result slot invariant broken')
            // 同标签重试视为幂等（包括满票冻结后的失败重试），不改时间、不加计件。
            if (currentLabel === label) return { row, slotNo: ownSlot, claimed: false }
            if (filled >= 5) {
              throw new AnnotationWriteError('WINDOW_FROZEN', '该窗口 5 票已填满并冻结，不能再修改标注')
            }
            const currentUpdatedAt = slotUpdatedAtOf(row, ownSlot) ?? slotAtOf(row, ownSlot) ?? row.annotatedAt
            if (expectedUpdatedAt === null || expectedUpdatedAt.getTime() !== currentUpdatedAt.getTime()) {
              throw new AnnotationWriteError('ANNOTATION_OUT_OF_DATE', '该标注已被其他请求更新，请刷新后重试', {
                slotNo: ownSlot,
                label: currentLabel,
                updatedAt: currentUpdatedAt.toISOString(),
              })
            }
            // 严格递增，避免同一毫秒内两次修改共享同一 token；首次完成时间 labeler_N_at 不变。
            const nextUpdatedAt = new Date(Math.max(now.getTime(), currentUpdatedAt.getTime() + 1))
            const updated = await tx.annotationResult.update({
              where: { dataId: pose.txtId },
              data: {
                ...slotLabelData(ownSlot, label),
                ...slotUpdatedAtData(ownSlot, nextUpdatedAt),
              },
            })
            return { row: updated, slotNo: ownSlot, claimed: false }
          }

          if (filled >= 5) {
            throw new AnnotationWriteError('WINDOW_FULL', '该窗口 5 个标注列已填满')
          }
          const freeSlots = LABELER_SLOTS.filter((slot) => slotLabelOf(row, slot) === null)
          let targetSlot: LabelerSlot
          if (requestedSlot !== null) {
            if (!freeSlots.includes(requestedSlot)) {
              throw new AnnotationWriteError('SLOT_LOCKED', '该标注列已被占用，请刷新后重试')
            }
            targetSlot = requestedSlot
          } else {
            targetSlot = freeSlots[0]!
          }
          const labelsAfterVote = [...labeledSlots(row).map((item) => item.label), label]
          const fifth = filled + 1 === 5
          const majority = fifth ? majorityLabel(labelsAfterVote) : null
          const triggersConfusion = fifth && majority === null
          // label 是给下游导出用的当前最终标签快照：满五票多数≥3 直接落多数标签；≤2 等待管理员终判时保持 NULL。
          const finalFields: { isConfuse?: boolean; confuseAt?: Date; label?: string | null } = fifth
            ? triggersConfusion
              ? { isConfuse: true, confuseAt: now, label: null }
              : { label: majority }
            : {}
          const updated = await tx.annotationResult.update({
            where: { dataId: pose.txtId },
            data: {
              ...slotLabelData(targetSlot, label),
              ...slotAtData(targetSlot, now),
              ...slotUpdatedAtData(targetSlot, now),
              ...slotUserData(targetSlot, viewer.userId),
              ...finalFields,
            },
          })
          await tx.salaryCounter.upsert({
            where: { userId: viewer.userId },
            create: { userId: viewer.userId, annotatedCount: 1 },
            update: { annotatedCount: { increment: 1 } },
          })
          return { row: updated, slotNo: targetSlot, claimed: true }
        },
        { timeout: 15_000, maxWait: 5_000 },
      )

      const adminResult = await prisma.adminAnnotationResult.findUnique({
        where: { labelType_sourceId: { labelType: 0, sourceId: pose.txtId } },
        select: { finalLabel: true },
      })
      const state = deriveAnnotationState(saved.row, adminResult?.finalLabel ?? null)
      const firstAt = slotAtOf(saved.row, saved.slotNo) ?? saved.row.annotatedAt
      const updatedAt = slotUpdatedAtOf(saved.row, saved.slotNo) ?? firstAt
      const filledSlots = filledSlotCount(saved.row)

      request.log.info(
        {
          poseTrace: {
            kind: 'annotation',
            result: 'ok',
            videoId,
            userId: viewer.userId,
            slotNo: saved.slotNo,
            claimed: saved.claimed,
            filledSlots,
            voteState: state.voteState,
          },
        },
        'pose trace',
      )
      return {
        videoId,
        label,
        annotatedAt: firstAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
        mine: true,
        slotNo: saved.slotNo,
        filledSlots,
        isConfuse: saved.row.isConfuse,
        voteState: state.voteState,
        finalLabel: state.finalLabel,
        finalizedBy: state.finalizedBy,
      }
    } catch (error) {
      if (!(error instanceof AnnotationWriteError)) throw error
      request.log.info(
        { poseTrace: { kind: 'annotation', result: error.code.toLowerCase(), videoId, userId: viewer.userId } },
        'pose trace',
      )
      return reply.code(409).send({
        error: error.code,
        message: error.message,
        ...(error.current ? { current: error.current } : {}),
      })
    }
  })
}
