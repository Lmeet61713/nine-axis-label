/**
 * 模块：姿态预览切分方案分组与查询校验（姿态标注预览 · 2026-12-27）
 * 职责：从 data_video 的 (segmentSeconds, petSize) 派生“切分方案”分组；提供稳定排序、默认方案选择与查询参数成对校验的纯函数。
 * 边界：只处理内存中的分组与参数，不读写数据库/文件、不请求接口；不创建表或持久化方案。
 * 关联：routes/pose-clips.ts、web AppPoseView.vue；ADR-0014；后续正式标注的 segmentSeconds 分配校验以此字段为基础（本轮不实现）。
 */

export type PosePetSize = 'small' | 'large'

export interface PoseGroup {
  key: string
  segmentSeconds: number
  petSize: PosePetSize
  clipCount: number
}

export interface PoseGroupFilter {
  segmentSeconds: number
  petSize: PosePetSize
}

export type PoseGroupFilterResult =
  | { ok: true; filter: PoseGroupFilter | null }
  | { ok: false; message: string }

/** 方案 key 形如 `2:small`，用于前端选择器 value；不是数据库主键。 */
export function makePoseGroupKey(segmentSeconds: number, petSize: PosePetSize): string {
  return `${segmentSeconds}:${petSize}`
}

function petSizeOrder(petSize: PosePetSize): number {
  return petSize === 'small' ? 0 : 1
}

/** 按秒数升序、同秒数 small 在前，保证选择器顺序稳定。 */
export function comparePoseGroups(left: PoseGroup, right: PoseGroup): number {
  return left.segmentSeconds - right.segmentSeconds || petSizeOrder(left.petSize) - petSizeOrder(right.petSize)
}

/** 默认优先 2 秒/小体型；不存在时取排序后的第一组；没有分组返回 null。 */
export function selectDefaultPoseGroup(groups: readonly PoseGroup[]): PoseGroup | null {
  if (groups.length === 0) return null
  const sorted = [...groups].sort(comparePoseGroups)
  return sorted.find((group) => group.segmentSeconds === 2 && group.petSize === 'small') ?? sorted[0] ?? null
}

/** 校验 GET /api/pose/clips 的 segmentSeconds/petSize：二者要么都不传，要么成对合法。 */
export function parsePoseGroupFilter(rawSeconds: unknown, rawPetSize: unknown): PoseGroupFilterResult {
  const hasSeconds = rawSeconds !== undefined && rawSeconds !== null
  const hasPetSize = rawPetSize !== undefined && rawPetSize !== null
  if (!hasSeconds && !hasPetSize) return { ok: true, filter: null }
  if (!hasSeconds || !hasPetSize) {
    return { ok: false, message: 'segmentSeconds 与 petSize 必须同时提供' }
  }
  if (typeof rawSeconds !== 'string' || typeof rawPetSize !== 'string') {
    return { ok: false, message: '切分方案查询参数不合法' }
  }
  const secondsText = rawSeconds.trim()
  if (!/^\d+$/.test(secondsText)) {
    return { ok: false, message: '秒数必须是 1 到 10 的整数' }
  }
  const segmentSeconds = Number(secondsText)
  if (!Number.isInteger(segmentSeconds) || segmentSeconds < 1 || segmentSeconds > 10) {
    return { ok: false, message: '秒数必须是 1 到 10 的整数' }
  }
  const petSize = rawPetSize.trim()
  if (petSize !== 'small' && petSize !== 'large') {
    return { ok: false, message: '体型只能是 small 或 large' }
  }
  return { ok: true, filter: { segmentSeconds, petSize } }
}
