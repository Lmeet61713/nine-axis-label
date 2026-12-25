/**
 * 模块：离线视频导入进程内任务队列（离线视频切分 · 2026-12-23）
 * 职责：保存上传后任务的瞬时状态（queued/processing/completed/failed、processed/total、错误），串行调用 splitVideoFile，供页面短轮询；成功后由 splitVideoFile 写 data_video。
 * 边界：任务状态只在 API 进程内存，不落库（data_video 只存切片元数据）；重启会丢失未完成任务；单进程串行、同一时间仅一个活动任务；上传临时目录结束后清理。
 * 关联：routes/video-imports.ts、media/videoSplit.ts、web AppDataImportView.vue。
 */
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { splitVideoFile, VideoSplitError, type PetSize } from './videoSplit.ts'

export type VideoImportJobStatus = 'queued' | 'processing' | 'completed' | 'failed'

export interface VideoImportJob {
  id: string
  status: VideoImportJobStatus
  originalFilename: string
  outputDir: string
  segmentSeconds: number
  petSize: PetSize
  operatorUsername: string
  sourceHash: string
  tempFilePath: string
  tempUploadDir: string
  totalClips: number
  processedClips: number
  errorMessage: string | null
  errorCode: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
}

export interface PublicVideoImportJob {
  jobId: string
  status: VideoImportJobStatus
  originalFilename: string
  outputDir: string
  segmentSeconds: number
  petSize: PetSize
  totalClips: number
  processedClips: number
  errorMessage: string | null
  errorCode: string | null
}

export interface StartVideoImportInput {
  tempFilePath: string
  tempUploadDir: string
  originalFilename: string
  outputDir: string
  segmentSeconds: number
  petSize: PetSize
  operatorUsername: string
  sourceHash: string
}

export class VideoImportBusyError extends Error {
  code = 'IMPORT_BUSY'
}

const jobs = new Map<string, VideoImportJob>()
let latestJobId: string | null = null
let runnerChain: Promise<void> = Promise.resolve()

export function toPublicVideoImportJob(job: VideoImportJob): PublicVideoImportJob {
  return {
    jobId: job.id,
    status: job.status,
    originalFilename: job.originalFilename,
    outputDir: job.outputDir,
    segmentSeconds: job.segmentSeconds,
    petSize: job.petSize,
    totalClips: job.totalClips,
    processedClips: job.processedClips,
    errorMessage: job.errorMessage,
    errorCode: job.errorCode,
  }
}

export function hasActiveVideoImportJob(): boolean {
  for (const job of jobs.values()) {
    if (job.status === 'queued' || job.status === 'processing') return true
  }
  return false
}

export function getVideoImportJob(jobId: string): VideoImportJob | undefined {
  return jobs.get(jobId)
}

export function getLatestVideoImportJob(): VideoImportJob | undefined {
  return latestJobId ? jobs.get(latestJobId) : undefined
}

/** 创建内存任务并排队执行；已有活动任务时抛 VideoImportBusyError。 */
export function createVideoImportJob(input: StartVideoImportInput): VideoImportJob {
  if (hasActiveVideoImportJob()) throw new VideoImportBusyError('已有切分任务正在进行，请等待其完成后再开始新任务')
  const job: VideoImportJob = {
    id: randomUUID(),
    status: 'queued',
    originalFilename: input.originalFilename,
    outputDir: input.outputDir,
    segmentSeconds: input.segmentSeconds,
    petSize: input.petSize,
    operatorUsername: input.operatorUsername,
    sourceHash: input.sourceHash,
    tempFilePath: input.tempFilePath,
    tempUploadDir: input.tempUploadDir,
    totalClips: 0,
    processedClips: 0,
    errorMessage: null,
    errorCode: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
  }
  jobs.set(job.id, job)
  latestJobId = job.id
  // 串行队列：即使以后放开并发，也按提交顺序执行；任务内部失败不打断后续队列。
  runnerChain = runnerChain.then(() => runVideoImportJob(job)).catch(() => undefined)
  return job
}

async function runVideoImportJob(job: VideoImportJob): Promise<void> {
  job.status = 'processing'
  job.startedAt = Date.now()
  try {
    const result = await splitVideoFile({
      inputFile: job.tempFilePath,
      sourceFilename: job.originalFilename,
      outputDir: job.outputDir,
      seconds: job.segmentSeconds,
      petSize: job.petSize,
      operatorUsername: job.operatorUsername,
      sourceHash: job.sourceHash,
      onPlan: (totalClips) => {
        job.totalClips = totalClips
      },
      onProgress: (progress) => {
        job.totalClips = progress.total
        job.processedClips = progress.completed
      },
    })
    job.totalClips = result.totalClips
    job.processedClips = result.totalClips
    job.status = 'completed'
    job.finishedAt = Date.now()
  } catch (error) {
    job.status = 'failed'
    job.errorCode = error instanceof VideoSplitError ? error.code : null
    job.errorMessage =
      error instanceof VideoSplitError
        ? error.message
        : error instanceof Error
          ? `切分失败：${error.message}`
          : '切分失败，请检查视频文件与输出目录后重试'
    job.finishedAt = Date.now()
  } finally {
    await rm(job.tempUploadDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
