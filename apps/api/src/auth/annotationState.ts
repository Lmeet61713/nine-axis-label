/**
 * 模块：五人标注结果状态与多数计算（五人众数/管理员终判 · 2027-01-02）
 * 职责：从 annotation_result 宽表/管理员终判计算已填票数、最高众数、窗口状态（收集中/多数定稿/抄送待处理/管理员已终判）与终判标签；供写入、列表和管理员待办复用。
 * 边界：只做纯计算，不访问数据库、不修改数据；多数机制只看五个非空标签，管理员终判不参与五人多数；票数不足 5 不算定稿/抄送。
 * 关联：auth/labelerSlot.ts、routes/pose-annotations.ts、routes/pose-clips.ts、routes/admin-annotations.ts；ADR-0022。
 */
import { type LabelerSlot, slotLabelOf, slotUserIdOf, type SlotRow } from './labelerSlot.ts'

export const LABELER_SLOTS: readonly LabelerSlot[] = [1, 2, 3, 4, 5]

export type AnnotationVoteState = 'collecting' | 'final' | 'confused' | 'resolved'
export type AnnotationFinalizedBy = 'majority' | 'admin' | null

export interface AnnotationResolution {
  voteState: AnnotationVoteState
  finalLabel: string | null
  finalizedBy: AnnotationFinalizedBy
}

export interface LabeledSlot {
  slotNo: LabelerSlot
  label: string
  ownerUserId: string | null
}

/** 五个槽位中非空标签的票数（0–5）。 */
export function filledSlotCount(row: SlotRow | null | undefined): number {
  if (!row) return 0
  return LABELER_SLOTS.filter((slot) => slotLabelOf(row, slot) !== null).length
}

/** 按槽位返回非空标签与标注人；管理员不是槽位，不在其中。 */
export function labeledSlots(row: SlotRow | null | undefined): LabeledSlot[] {
  if (!row) return []
  return LABELER_SLOTS.flatMap((slotNo) => {
    const label = slotLabelOf(row, slotNo)
    if (label === null) return []
    return [{ slotNo, label, ownerUserId: slotUserIdOf(row, slotNo) }]
  })
}

/** 最高众数达到 3 才返回多数标签；否则返回 null（由调用方判定抄送）。 */
export function majorityLabel(labels: readonly string[]): string | null {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  let best: string | null = null
  let bestCount = 0
  for (const [label, count] of counts) {
    if (count > bestCount) {
      best = label
      bestCount = count
    }
  }
  return bestCount >= 3 ? best : null
}

/** 供管理员页展示的五票分布：票数降序、同票按标签排序。 */
export function voteDistribution(labels: readonly string[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, 'zh-CN'))
}

/**
 * 计算窗口状态：管理员终判优先于抄送标记；未满 5 票保持收集中；多数>=3 定稿；多数<=2 或数据不一致时视为抄送待处理。
 * 管理员终判必须来自独立表，本函数不修改五票。
 */
export function deriveAnnotationState(
  row: (SlotRow & { isConfuse?: boolean | null }) | null | undefined,
  adminFinalLabel: string | null = null,
): AnnotationResolution {
  if (filledSlotCount(row) < 5) return { voteState: 'collecting', finalLabel: null, finalizedBy: null }
  if (adminFinalLabel !== null) return { voteState: 'resolved', finalLabel: adminFinalLabel, finalizedBy: 'admin' }
  if (row?.isConfuse === true) return { voteState: 'confused', finalLabel: null, finalizedBy: null }
  const labels = labeledSlots(row).map((item) => item.label)
  const majority = majorityLabel(labels)
  if (majority !== null) return { voteState: 'final', finalLabel: majority, finalizedBy: 'majority' }
  // 理论上 is_confuse 应已 true；若历史/直接改库造成不一致，至少不能伪装成多数定稿。
  return { voteState: 'confused', finalLabel: null, finalizedBy: null }
}

/** 满五票的 Prisma where 片段（注销保护等用）。 */
export const FULL_FIVE_LABELS_WHERE = {
  labeler1: { not: null },
  labeler2: { not: null },
  labeler3: { not: null },
  labeler4: { not: null },
  labeler5: { not: null },
} as const
