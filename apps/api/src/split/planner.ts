/**
 * 模块：CSV 驱动的 2 秒窗口规划（CSV 切分计划 · 2026-12-28）
 * 职责：按 CSV 首个有效时间的整秒起算、N 秒（1–10，默认 2）左闭右开独立分窗；窗口内现存行全部校验才保留；有效行达比例下限；匹配完整覆盖窗口的源视频。
 * 边界：不访问数据库/磁盘；不按行数累计、不排序、不去重、不丢行；缺失采样用 quality 记录，不移动窗口。
 * 关联：split/types.ts、split/csv.ts、split/videos.ts、split/planRunner.ts。
 */
import { MAX_WARNING_EXAMPLES, ROWS_PER_SECOND, SplitPlanError, windowGeometry, type PlanCounts, type Quality, type RejectedWindow, type RejectionReason, type VideoInfo, type WindowGeometry, type WindowRecord } from './types.ts'

export interface WindowPlanResult {
  windows: WindowRecord[]
  counts: PlanCounts
  rejections: RejectedWindow[]
  warnings: string[]
}

function fillSlots(timesMs: number[], slots: number): { filled: number; missing: number; overflow: number } {
  if (timesMs.length === 0) return { filled: 0, missing: slots, overflow: 0 }
  const period = 1000 / ROWS_PER_SECOND
  let slot = 0
  let filled = 1
  let previous = timesMs[0] ?? 0
  let overflow = 0
  for (let index = 1; index < timesMs.length; index += 1) {
    const current = timesMs[index]
    if (current === undefined) break
    const delta = Math.max(1, Math.round((current - previous) / period))
    slot += delta
    if (slot >= slots) {
      overflow = timesMs.length - index
      break
    }
    filled += 1
    previous = current
  }
  return { filled, missing: slots - filled, overflow }
}

function qualityOf(missing: number): Quality {
  if (missing <= 0) return 'ok'
  if (missing <= 4) return 'pad'
  return 'short'
}

const REJECTION_DETAIL: Record<RejectionReason, string> = {
  empty: '窗口内没有数据行',
  invalid_rows: '窗口内存在无效行（时间/序号之外的校验失败，如九轴值无效）',
  lt100: '窗口内有效行少于 100',
  no_video: '没有一段源视频完整覆盖该窗口',
}

/**
 * 输入行必须已按时间严格递增并通过时间/序号校验；返回最终保留窗口与剔除统计。
 * 窗口起点完全来自 CSV；视频只参与“该窗口是否有完整源视频可用”的过滤。
 */
export function buildWindowPlan(
  planId: string,
  rows: { index: number; timeMs: number; axisInvalid: boolean }[],
  videos: VideoInfo[],
  geometry: WindowGeometry = windowGeometry(),
): WindowPlanResult {
  if (rows.length === 0) throw new SplitPlanError('CSV_NO_ROWS', 'CSV 没有可用于切窗的数据行')
  const first = rows[0]
  const last = rows[rows.length - 1]
  if (!first || !last) throw new SplitPlanError('CSV_NO_ROWS', 'CSV 没有可用于切窗的数据行')
  const origin = Math.floor(first.timeMs / 1000) * 1000
  const usableVideos = videos
    .filter((video) => video.usable && video.startMs !== null && video.endMs !== null)
    .sort((left, right) => (left.startMs ?? 0) - (right.startMs ?? 0) || left.name.localeCompare(right.name))

  const counts: PlanCounts = {
    candidateWindows: 0,
    keptWindows: 0,
    emptyWindows: 0,
    rejectedInvalidRows: 0,
    rejectedLt100: 0,
    rejectedNoVideo: 0,
    rowsInRejectedWindows: 0,
  }
  const rejections: RejectedWindow[] = []
  const kept: Omit<WindowRecord, 'winId' | 'txtId'>[] = []
  let pointer = 0
  let candidateStart = origin
  const addRejection = (startMs: number, endMs: number, reason: RejectionReason, rowCount: number, rowStart: number | null, rowEnd: number | null) => {
    if (rejections.length < MAX_WARNING_EXAMPLES) {
      rejections.push({
        startMs,
        endMs,
        reason,
        rowCount,
        rowStart,
        rowEnd,
        detail: reason === 'lt100' ? `窗口内有效行少于 ${geometry.minValidRows}` : REJECTION_DETAIL[reason],
      })
    }
  }

  while (candidateStart <= last.timeMs) {
    counts.candidateWindows += 1
    while (pointer < rows.length && (rows[pointer]?.timeMs ?? 0) < candidateStart) pointer += 1
    let endPointer = pointer
    while (endPointer < rows.length && (rows[endPointer]?.timeMs ?? 0) < candidateStart + geometry.windowMs) endPointer += 1
    const windowRows = rows.slice(pointer, endPointer)
    const startIndex = windowRows[0]?.index ?? null
    const endIndex = windowRows[windowRows.length - 1]?.index ?? null

    if (windowRows.length === 0) {
      counts.emptyWindows += 1
      addRejection(candidateStart, candidateStart + geometry.windowMs, 'empty', 0, null, null)
    } else if (windowRows.some((row) => row.axisInvalid)) {
      counts.rejectedInvalidRows += 1
      counts.rowsInRejectedWindows += windowRows.length
      addRejection(candidateStart, candidateStart + geometry.windowMs, 'invalid_rows', windowRows.length, startIndex, endIndex)
    } else if (windowRows.length < geometry.minValidRows) {
      counts.rejectedLt100 += 1
      counts.rowsInRejectedWindows += windowRows.length
      addRejection(candidateStart, candidateStart + geometry.windowMs, 'lt100', windowRows.length, startIndex, endIndex)
    } else {
      const video = usableVideos.find(
        (item) => item.startMs !== null && item.endMs !== null && item.startMs <= candidateStart && item.endMs >= candidateStart + geometry.windowMs,
      )
      if (!video || video.startMs === null || startIndex === null || endIndex === null) {
        counts.rejectedNoVideo += 1
        counts.rowsInRejectedWindows += windowRows.length
        addRejection(candidateStart, candidateStart + geometry.windowMs, 'no_video', windowRows.length, startIndex, endIndex)
      } else {
        const times = windowRows.map((row) => row.timeMs)
        const slots = fillSlots(times, geometry.slotCount)
        kept.push({
          videoName: video.name,
          videoPath: video.path,
          videoOffsetMs: candidateStart - video.startMs,
          startMs: candidateStart,
          endMs: candidateStart + geometry.windowMs,
          rowStart: startIndex,
          rowEnd: endIndex,
          nRows: windowRows.length,
          nFilled: slots.filled,
          nMissing: slots.missing,
          overflow: slots.overflow,
          quality: qualityOf(slots.missing),
          note: '',
        })
      }
    }
    pointer = endPointer
    candidateStart += geometry.windowMs
  }

  kept.sort((left, right) => left.startMs - right.startMs)
  const windows: WindowRecord[] = kept.map((window, index) => ({
    ...window,
    winId: index,
    txtId: `${planId}_win_${String(index).padStart(6, '0')}`,
  }))
  counts.keptWindows = windows.length

  const warnings: string[] = []
  const unusable = videos.filter((video) => !video.usable)
  if (unusable.length > 0) warnings.push(`有 ${unusable.length} 个视频不可用，未参与窗口匹配`)
  for (const video of videos) {
    for (const warning of video.warnings) warnings.push(`${video.name}：${warning}`)
  }
  const rejectedTotal = counts.emptyWindows + counts.rejectedInvalidRows + counts.rejectedLt100 + counts.rejectedNoVideo
  if (rejectedTotal > 0) {
    warnings.push(
      `共剔除 ${rejectedTotal} 个窗口：空窗 ${counts.emptyWindows} 个、含无效行 ${counts.rejectedInvalidRows} 个、有效行不足 ${geometry.minValidRows} 的 ${counts.rejectedLt100} 个、无完整视频覆盖的 ${counts.rejectedNoVideo} 个`,
    )
  }
  if (windows.length === 0) warnings.push('没有任何窗口满足保留条件，不能执行切分')
  return { windows, counts, rejections, warnings }
}
