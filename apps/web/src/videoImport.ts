/**
 * 模块：离线视频导入任务类型（离线视频切分 · 2026-12-23）
 * 职责：描述 /api/video-imports 返回的进程内任务状态、进度与表单常量，供导入页使用。
 * 边界：只做前端类型与常量；不请求接口、不写数据库；任务状态由 API 进程内存维护，完成后结果写 data_video。
 * 关联：views/AppDataImportView.vue、apps/api/src/routes/video-imports.ts、media/videoImportJobs.ts。
 */
export type VideoImportJobStatus = 'queued' | 'processing' | 'completed' | 'failed'
export type VideoPetSize = 'small' | 'large'

export interface VideoImportJob {
  jobId: string
  status: VideoImportJobStatus
  originalFilename: string
  outputDir: string
  segmentSeconds: number
  petSize: VideoPetSize
  totalClips: number
  processedClips: number
  errorMessage: string | null
  errorCode: string | null
}

export interface DuplicateVideoExisting {
  videoId: number
  rawVideo: string
  petSize: VideoPetSize
  segmentSeconds: number
}

export const VIDEO_IMPORT_DEFAULT_OUTPUT = 'D:\\mmmmmmmmmmmmmmmm\\nine-imu-label\\runtime-data\\media\\slices'
export const VIDEO_IMPORT_MIN_SECONDS = 1
export const VIDEO_IMPORT_MAX_SECONDS = 10
export const VIDEO_IMPORT_DEFAULT_SECONDS = 5
