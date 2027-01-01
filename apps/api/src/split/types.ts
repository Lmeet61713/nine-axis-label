/**
 * 模块：CSV 切分计划类型（CSV 切分计划 · 2026-12-28）
 * 职责：定义默认 2 秒、可选 1–10 秒窗口几何及计划/状态/窗口/拒绝项/视频元数据类型，供扫描、存储、执行和路由共用。
 * 边界：只放类型与错误类；不读写文件、不访问数据库。
 * 关联：split/csv.ts、split/videos.ts、split/planner.ts、split/planRunner.ts、web/src/splitPlan.ts。
 */

export type PetSize = 'small' | 'large'
export type PlanStatus = 'scanning' | 'pending_review' | 'executing' | 'completed' | 'failed' | 'cancelled'
export type Quality = 'ok' | 'pad' | 'short'
export type RejectionReason = 'empty' | 'invalid_rows' | 'lt100' | 'no_video'
export type VideoStartSource = 'video_starts' | 'filename' | 'creation_time' | 'none'

export const WINDOW_SECONDS = 2
export const WINDOW_MS = WINDOW_SECONDS * 1000
export const WINDOW_SECONDS_MIN = 1
export const WINDOW_SECONDS_MAX = 10
export const ROWS_PER_SECOND = 60
export const NOMINAL_SLOTS = WINDOW_SECONDS * ROWS_PER_SECOND
export const MIN_VALID_ROWS = 100
export const MAX_WARNING_EXAMPLES = 40

export interface WindowGeometry {
  windowMs: number
  slotCount: number
  minValidRows: number
}

/** 按秒数换算窗口几何：槽位 = 60×N，最少有效行按 100/120 的同一比例向上取整（N=2 时仍为 100）。 */
export function windowGeometry(windowSeconds = WINDOW_SECONDS): WindowGeometry {
  const slotCount = windowSeconds * ROWS_PER_SECOND
  return {
    windowMs: windowSeconds * 1000,
    slotCount,
    minValidRows: Math.ceil((slotCount * MIN_VALID_ROWS) / NOMINAL_SLOTS),
  }
}

export class SplitPlanError extends Error {
  code: string
  details: string[]

  constructor(code: string, message: string, details: string[] = []) {
    super(message)
    this.name = 'SplitPlanError'
    this.code = code
    this.details = details
  }
}

export interface CsvRow {
  /** 原始 CSV 的 0-based 数据行号（不含表头，跳过空行后计数）。 */
  index: number
  timeMs: number
  axisInvalid: boolean
}

export interface ParsedCsv {
  encoding: string
  delimiter: string
  header: string[]
  rows: CsvRow[]
  rowsRead: number
  rowsWithInvalidAxes: number
  timeColumn: string
  timeFormat: string
  sequenceColumn: string | null
}

export interface VideoInfo {
  name: string
  path: string
  size: number
  mtimeMs: number
  durationMs: number
  startMs: number | null
  endMs: number | null
  startSource: VideoStartSource
  creationMs: number | null
  warnings: string[]
  usable: boolean
  error: string | null
}

export interface WindowRecord {
  winId: number
  txtId: string
  videoName: string
  videoPath: string
  videoOffsetMs: number
  startMs: number
  endMs: number
  rowStart: number
  rowEnd: number
  nRows: number
  nFilled: number
  nMissing: number
  overflow: number
  quality: Quality
  note: string
}

export interface RejectedWindow {
  startMs: number
  endMs: number
  reason: RejectionReason
  rowCount: number
  rowStart: number | null
  rowEnd: number | null
  detail: string
}

export interface PlanCounts {
  candidateWindows: number
  keptWindows: number
  emptyWindows: number
  rejectedInvalidRows: number
  rejectedLt100: number
  rejectedNoVideo: number
  rowsInRejectedWindows: number
  /** 与组内已有窗口重复（起点相同或区间相交）被跳过的窗口数。 */
  skippedExistingWindows?: number
}

export interface PlanSourceInfo {
  filename: string
  sizeBytes: number
  sha256: string
  encoding: string
  delimiter: string
  timeColumn: string
  timeFormat: string
  sequenceColumn: string | null
  rowsRead: number
  rowsWithInvalidAxes: number
}

export interface PlanParams {
  windowSeconds: number
  slotCount: number
  minValidRows: number
  petSize: PetSize
}

/** 组信息：来自 CSV 文件名的 {宠物名}_{体型}。 */
export interface PlanGroupInfo {
  name: string
  pet: string
  size: PetSize
}

/** 追加信息：组内已有窗口快照 + 本次去重结果，供审阅展示与执行期一致性校验。 */
export interface PlanAppendInfo {
  groupDir: string
  existingWindows: number
  existingLastEndMs: number | null
  timeDeltaSeconds: number | null
  skippedExistingWindows: number
  newWindows: number
  nextWinId: number
  /** 组内已有窗口的 windowsSha；执行前比对，发现目录被改动则要求重扫。 */
  windowsSha256: string
}

export interface PlanDocument {
  schemaVersion: 1
  planId: string
  createdAt: string
  createdBy: string
  source: PlanSourceInfo
  params: PlanParams
  videoDir: string
  outputDir: string
  videos: VideoInfo[]
  counts: PlanCounts
  rejections: RejectedWindow[]
  warnings: string[]
  windowCount: number
  windowsSha256: string
  planHash: string
  /** 旧计划没有组与追加信息（文件层分组之前生成）。 */
  group?: PlanGroupInfo
  append?: PlanAppendInfo
}

export type PlanDocumentWithoutHash = Omit<PlanDocument, 'planHash'>

export interface PlanProgress {
  stage: 'scanning' | 'executing'
  current: number
  total: number
  message: string
}

export interface PlanError {
  code: string
  message: string
  details?: string[]
}

export interface PlanResult {
  txtCount: number
  dataPoseCount: number
  dataVideoCount: number
  outputDir: string
  completedAt: string
  groupName?: string
  groupDir?: string
  skippedWindows?: number
}

export interface PlanState {
  schemaVersion: 1
  planId: string
  status: PlanStatus
  originalFilename: string
  videoDir: string
  outputDir: string
  petSize: PetSize
  /** 切分窗口秒数（1–10）；旧计划缺省按 2 秒。 */
  windowSeconds?: number
  createdBy: string
  createdAt: string
  updatedAt: string
  progress: PlanProgress | null
  error: PlanError | null
  result: PlanResult | null
  group?: PlanGroupInfo
  /** 用户选择自动跳过文件名与组不一致的视频；缺省（旧计划）按严格失败处理。 */
  ignoreMismatchedVideos?: boolean
}

export interface PublicPlan extends PlanState {
  plan: PlanDocument | null
}
