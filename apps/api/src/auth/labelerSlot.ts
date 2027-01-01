/**
* 模块：标注员账号与 annotation_result 结果列映射（多标注员结果列 · 2027-01-01）
 * 职责：为五人结果宽表提供按槽位读写标签、首次完成时间、最近修改时间、标注人 user_id 及活动/注销查询的纯函数辅助。
 * 边界：只做白名单映射与纯函数构造，不访问数据库；槽位号只能来自本模块，禁止外部输入拼列名；旧固定账号到列的映射已移除，任何 can_label 账号按 user_id 归属。
 * 关联：routes/pose-annotations.ts、routes/pose-clips.ts、routes/admin-annotations.ts、auth/activity.ts、routes/auth.ts、auth/annotationState.ts、web AppPoseView.vue；ADR-0017~0022。
 */
import type { Prisma } from '../generated/prisma/client.ts'

export type LabelerSlot = 1 | 2 | 3 | 4 | 5

export interface SlotRow {
  labeler1?: string | null
  labeler2?: string | null
  labeler3?: string | null
  labeler4?: string | null
  labeler5?: string | null
  labeler1At?: Date | null
  labeler2At?: Date | null
  labeler3At?: Date | null
  labeler4At?: Date | null
  labeler5At?: Date | null
  labeler1UserId?: string | null
  labeler2UserId?: string | null
  labeler3UserId?: string | null
  labeler4UserId?: string | null
  labeler5UserId?: string | null
  labeler1UpdatedAt?: Date | null
  labeler2UpdatedAt?: Date | null
  labeler3UpdatedAt?: Date | null
  labeler4UpdatedAt?: Date | null
  labeler5UpdatedAt?: Date | null
}

/** 读取某行某槽位的标签；未填写返回 null。 */
export function slotLabelOf(row: SlotRow | null | undefined, slot: LabelerSlot): string | null {
  if (!row) return null
  switch (slot) {
    case 1:
      return row.labeler1 ?? null
    case 2:
      return row.labeler2 ?? null
    case 3:
      return row.labeler3 ?? null
    case 4:
      return row.labeler4 ?? null
    case 5:
      return row.labeler5 ?? null
  }
}

/** 读取某行某槽位的首次写入时间；未填写返回 null。 */
export function slotAtOf(row: SlotRow | null | undefined, slot: LabelerSlot): Date | null {
  if (!row) return null
  switch (slot) {
    case 1:
      return row.labeler1At ?? null
    case 2:
      return row.labeler2At ?? null
    case 3:
      return row.labeler3At ?? null
    case 4:
      return row.labeler4At ?? null
    case 5:
      return row.labeler5At ?? null
  }
}

/** 读取某行某槽位的标注人 user_id（工资/追责）；未填写返回 null。 */
export function slotUserIdOf(row: SlotRow | null | undefined, slot: LabelerSlot): string | null {
  if (!row) return null
  switch (slot) {
    case 1:
      return row.labeler1UserId ?? null
    case 2:
      return row.labeler2UserId ?? null
    case 3:
      return row.labeler3UserId ?? null
    case 4:
      return row.labeler4UserId ?? null
    case 5:
      return row.labeler5UserId ?? null
  }
}

/** 读取某行某槽位的最近修改时间；首次占列时与首次时间相同。 */
export function slotUpdatedAtOf(row: SlotRow | null | undefined, slot: LabelerSlot): Date | null {
  if (!row) return null
  switch (slot) {
    case 1:
      return row.labeler1UpdatedAt ?? null
    case 2:
      return row.labeler2UpdatedAt ?? null
    case 3:
      return row.labeler3UpdatedAt ?? null
    case 4:
      return row.labeler4UpdatedAt ?? null
    case 5:
      return row.labeler5UpdatedAt ?? null
  }
}

/** Prisma 写入 data：仅含槽位标注人 user_id。 */
export function slotUserData(slot: LabelerSlot, userId: string): Record<string, string> {
  switch (slot) {
    case 1:
      return { labeler1UserId: userId }
    case 2:
      return { labeler2UserId: userId }
    case 3:
      return { labeler3UserId: userId }
    case 4:
      return { labeler4UserId: userId }
    case 5:
      return { labeler5UserId: userId }
  }
}

/** Prisma 写入 data：仅含槽位标签列。 */
export function slotLabelData(slot: LabelerSlot, label: string): Record<string, string> {
  switch (slot) {
    case 1:
      return { labeler1: label }
    case 2:
      return { labeler2: label }
    case 3:
      return { labeler3: label }
    case 4:
      return { labeler4: label }
    case 5:
      return { labeler5: label }
  }
}

/** Prisma 写入 data：仅含槽位时间列。 */
export function slotAtData(slot: LabelerSlot, at: Date): Record<string, Date> {
  switch (slot) {
    case 1:
      return { labeler1At: at }
    case 2:
      return { labeler2At: at }
    case 3:
      return { labeler3At: at }
    case 4:
      return { labeler4At: at }
    case 5:
      return { labeler5At: at }
  }
}

/** Prisma where：该槽位标签列为 NULL（首次占列条件更新用）。 */
export function slotNullWhere(slot: LabelerSlot): Record<string, null> {
  switch (slot) {
    case 1:
      return { labeler1: null }
    case 2:
      return { labeler2: null }
    case 3:
      return { labeler3: null }
    case 4:
      return { labeler4: null }
    case 5:
      return { labeler5: null }
  }
}

/** Prisma 写入 data：仅含槽位最近修改时间。 */
export function slotUpdatedAtData(slot: LabelerSlot, at: Date): Record<string, Date> {
  switch (slot) {
    case 1:
      return { labeler1UpdatedAt: at }
    case 2:
      return { labeler2UpdatedAt: at }
    case 3:
      return { labeler3UpdatedAt: at }
    case 4:
      return { labeler4UpdatedAt: at }
    case 5:
      return { labeler5UpdatedAt: at }
  }
}

/** Prisma where：该槽位标签列非空（注销账号清理该账号列时用）。 */
export function slotNotNullWhere(slot: LabelerSlot): Record<string, { not: null }> {
  switch (slot) {
    case 1:
      return { labeler1: { not: null } }
    case 2:
      return { labeler2: { not: null } }
    case 3:
      return { labeler3: { not: null } }
    case 4:
      return { labeler4: { not: null } }
    case 5:
      return { labeler5: { not: null } }
  }
}

/** Prisma 写入 data：清空该槽位标签、时间与标注人（注销标注账号时用）。 */
export function slotClearData(slot: LabelerSlot): Record<string, null> {
  return {
    ...slotNullWhere(slot),
    ...slotAtNullData(slot),
    ...slotUpdatedAtNullData(slot),
    ...slotUserNullData(slot),
  }
}

/** Prisma 写入 data：清空该槽位时间列。 */
export function slotAtNullData(slot: LabelerSlot): Record<string, null> {
  switch (slot) {
    case 1:
      return { labeler1At: null }
    case 2:
      return { labeler2At: null }
    case 3:
      return { labeler3At: null }
    case 4:
      return { labeler4At: null }
    case 5:
      return { labeler5At: null }
  }
}

/** Prisma 写入 data：清空该槽位标注人 id 列。 */
export function slotUserNullData(slot: LabelerSlot): Record<string, null> {
  switch (slot) {
    case 1:
      return { labeler1UserId: null }
    case 2:
      return { labeler2UserId: null }
    case 3:
      return { labeler3UserId: null }
    case 4:
      return { labeler4UserId: null }
    case 5:
      return { labeler5UserId: null }
  }
}

/** Prisma 写入 data：清空该槽位最近修改时间列。 */
export function slotUpdatedAtNullData(slot: LabelerSlot): Record<string, null> {
  switch (slot) {
    case 1:
      return { labeler1UpdatedAt: null }
    case 2:
      return { labeler2UpdatedAt: null }
    case 3:
      return { labeler3UpdatedAt: null }
    case 4:
      return { labeler4UpdatedAt: null }
    case 5:
      return { labeler5UpdatedAt: null }
  }
}

/** Prisma where：某槽位标注人为指定用户（按 user_id 清理/统计用）。 */
export function slotUserWhere(slot: LabelerSlot, userId: string): Record<string, string> {
  switch (slot) {
    case 1:
      return { labeler1UserId: userId }
    case 2:
      return { labeler2UserId: userId }
    case 3:
      return { labeler3UserId: userId }
    case 4:
      return { labeler4UserId: userId }
    case 5:
      return { labeler5UserId: userId }
  }
}

/** Prisma where：任意槽位标注人为指定用户（月度活动/注销清理用）。 */
export function userSlotsWhere(userId: string): Prisma.AnnotationResultWhereInput {
  return {
    OR: ([1, 2, 3, 4, 5] as LabelerSlot[]).map((slot) => slotUserWhere(slot, userId)),
  }
}

/** Prisma where：labeler 账号月度活动统计（该槽位非空且时间落在范围）。 */
export function slotActivityWhere(
  slot: LabelerSlot,
  start: Date,
  end: Date,
): Prisma.AnnotationResultWhereInput {
  const range = { gte: start, lt: end }
  switch (slot) {
    case 1:
      return { labeler1: { not: null }, labeler1At: range }
    case 2:
      return { labeler2: { not: null }, labeler2At: range }
    case 3:
      return { labeler3: { not: null }, labeler3At: range }
    case 4:
      return { labeler4: { not: null }, labeler4At: range }
    case 5:
      return { labeler5: { not: null }, labeler5At: range }
  }
}

/** 账号在结果视图中的展示名：labeler_N。 */
export function slotDisplayName(slot: LabelerSlot): string {
  return `labeler_${slot}`
}
