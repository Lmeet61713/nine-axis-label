/**
 * 模块：CSV 切分计划前端类型（CSV 切分计划 · 2026-12-28）
 * 职责：描述 /api/split-plans 的状态、计划、窗口、剔除和视频类型；供导入页与后续页面复用。
 * 边界：只做前端类型与常量；不请求接口、不写数据库、不包含切窗逻辑。
 * 关联：views/AppDataImportView.vue、apps/api/src/split/types.ts。
 */
export type SplitPetSize = 'small' | 'large'
export type SplitPlanStatus = 'scanning' | 'pending_review' | 'executing' | 'completed' | 'failed' | 'cancelled'
export type SplitQuality = 'ok' | 'pad' | 'short'

export interface SplitPlanSource {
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

export interface SplitPlanParams {
  windowSeconds: number
  slotCount: number
  minValidRows: number
  petSize: SplitPetSize
}

export interface SplitVideoInfo {
  name: string
  path: string
  size: number
  mtimeMs: number
  durationMs: number
  startMs: number | null
  endMs: number | null
  startSource: 'video_starts' | 'filename' | 'creation_time' | 'none'
  creationMs: number | null
  warnings: string[]
  usable: boolean
  error: string | null
}

export interface SplitWindow {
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
  quality: SplitQuality
  note: string
}

export interface SplitRejection {
  startMs: number
  endMs: number
  reason: 'empty' | 'invalid_rows' | 'lt100' | 'no_video'
  rowCount: number
  rowStart: number | null
  rowEnd: number | null
  detail: string
}
  
export interface SplitPlanGroup {
  name: string
  pet: string
  size: SplitPetSize
}

export interface SplitPlanAppendInfo {
  groupDir: string
  existingWindows: number
  existingLastEndMs: number | null
  timeDeltaSeconds: number | null
  skippedExistingWindows: number
  newWindows: number
  nextWinId: number
  windowsSha256: string
}

export interface SplitPlanCounts {
  candidateWindows: number
  keptWindows: number
  emptyWindows: number
  rejectedInvalidRows: number
  rejectedLt100: number
  rejectedNoVideo: number
  rowsInRejectedWindows: number
  skippedExistingWindows?: number
}

export interface SplitPlanDocument {
  schemaVersion: number
  planId: string
  createdAt: string
  createdBy: string
  source: SplitPlanSource
  params: SplitPlanParams
  videoDir: string
  outputDir: string
  videos: SplitVideoInfo[]
  counts: SplitPlanCounts
  rejections: SplitRejection[]
  warnings: string[]
  windowCount: number
  windowsSha256: string
  planHash: string
  group?: SplitPlanGroup
  append?: SplitPlanAppendInfo
}

export interface SplitPlanProgress {
  stage: 'scanning' | 'executing'
  current: number
  total: number
  message: string
}

export interface SplitPlanError {
  code: string
  message: string
  details?: string[]
}

export interface SplitPlanResult {
  txtCount: number
  dataPoseCount: number
  dataVideoCount: number
  outputDir: string
  completedAt: string
  groupName?: string
  groupDir?: string
  skippedWindows?: number
}

export interface SplitPlanState {
  schemaVersion: number
  planId: string
  status: SplitPlanStatus
  originalFilename: string
  videoDir: string
  outputDir: string
  petSize: SplitPetSize
  createdBy: string
  createdAt: string
  updatedAt: string
  progress: SplitPlanProgress | null
  error: SplitPlanError | null
  result: SplitPlanResult | null
  group?: SplitPlanGroup
}

export interface SplitPublicPlan extends SplitPlanState {
  plan: SplitPlanDocument | null
}
