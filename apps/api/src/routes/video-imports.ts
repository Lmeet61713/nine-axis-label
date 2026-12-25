/**
 * 模块：离线视频上传与切分任务路由（离线视频切分 · 2026-12-23）
 * 职责：超管 multipart 上传 MP4（含秒数/体型/输出目录）→ 先按源哈希+秒数+体型查重再创建进程内切分任务（202/409）；轮询当前任务/指定任务状态。
 * 边界：不新增任务表/不持久化任务状态（进程重启丢失未完成任务）；切片结果由 videoSplitFile 写 data_video；不做视频播放/前端渲染；仅 can_import_split 可用。
 * 关联：auth/require-user.ts、media/videoImportJobs.ts、media/videoSplit.ts、web AppDataImportView.vue。
 */
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { requirePermission } from '../auth/require-user.ts'
import {
  VideoSplitError,
  duplicateVideoMessage,
  findExistingVideoSplit,
  sha256File,
  type PetSize,
} from '../media/videoSplit.ts'
import {
  VideoImportBusyError,
  createVideoImportJob,
  getLatestVideoImportJob,
  getVideoImportJob,
  hasActiveVideoImportJob,
  toPublicVideoImportJob,
} from '../media/videoImportJobs.ts'

const ALLOWED_MP4 = '.mp4'

class UploadValidationError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'UploadValidationError'
    this.code = code
  }
}

function sendUploadError(reply: FastifyReply, error: unknown) {
  if (error instanceof UploadValidationError || error instanceof VideoSplitError) {
    return reply.code(400).send({ error: error.code, message: error.message })
  }
  if (error instanceof VideoImportBusyError) {
    return reply.code(409).send({ error: 'IMPORT_BUSY', message: error.message })
  }
  const code = (error as { code?: string } | null)?.code
  if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || code === 'FST_FIELDS_LIMIT') {
    return reply.code(413).send({ error: 'FILE_TOO_LARGE', message: '上传文件超过大小限制' })
  }
  throw error
}

function parseSegmentSeconds(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value.trim())) throw new UploadValidationError('INVALID_SECONDS', '秒数必须是 1 到 10 的整数')
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10) throw new UploadValidationError('INVALID_SECONDS', '秒数必须是 1 到 10 的整数')
  return seconds
}

function parsePetSize(value: string | undefined): PetSize {
  if (value !== 'small' && value !== 'large') throw new UploadValidationError('INVALID_PET_SIZE', '体型只能是 small 或 large')
  return value
}

function parseOutputDir(value: string | undefined): string {
  const outputDir = value?.trim() ?? ''
  if (!outputDir) throw new UploadValidationError('INVALID_OUTPUT_DIR', '请填写输出文件夹')
  if (!isAbsolute(outputDir)) throw new UploadValidationError('INVALID_OUTPUT_DIR', '输出文件夹必须是绝对路径')
  return outputDir
}

export async function videoImportRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/video-imports', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    if (hasActiveVideoImportJob()) {
      return reply.code(409).send({ error: 'IMPORT_BUSY', message: '已有切分任务正在进行，请等待其完成后再开始新任务' })
    }

    let uploadDir = ''
    let tempFilePath = ''
    let originalFilename = ''
    try {
      uploadDir = await mkdtemp(join(tmpdir(), 'nine-axis-video-upload-'))
      tempFilePath = join(uploadDir, 'input.mp4')
      const fields: Record<string, string> = {}
      let fileSaved = false

      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || fileSaved) {
            part.file.resume()
            continue
          }
          originalFilename = part.filename || ''
          await pipeline(part.file, createWriteStream(tempFilePath))
          if (part.file.truncated) throw new UploadValidationError('FILE_TOO_LARGE', '上传文件超过大小限制')
          fileSaved = true
        } else {
          fields[part.fieldname] = typeof part.value === 'string' ? part.value : String(part.value)
        }
      }

      if (!fileSaved) throw new UploadValidationError('MISSING_FILE', '请选择一个 MP4 文件')
      const uploadedName = basename(originalFilename.replaceAll('\\', '/'))
      if (!uploadedName.toLowerCase().endsWith(ALLOWED_MP4)) {
        throw new UploadValidationError('INVALID_EXTENSION', '只接受 .mp4 文件')
      }
      const segmentSeconds = parseSegmentSeconds(fields.segmentSeconds)
      const petSize = parsePetSize(fields.petSize)
      const outputDir = parseOutputDir(fields.outputDir)

      // 去重键 = 源文件 SHA-256 前 12 位 + pet_size + segment_seconds；哈希不新增列，从已有切片的 file_path 文件名读取。
      const sourceHash = await sha256File(tempFilePath)
      const duplicate = await findExistingVideoSplit({ shortHash: sourceHash.slice(0, 12), petSize, seconds: segmentSeconds })
      if (duplicate) {
        await rm(uploadDir, { recursive: true, force: true }).catch(() => undefined)
        uploadDir = ''
        return reply.code(409).send({
          error: 'VIDEO_ALREADY_SPLIT',
          message: duplicateVideoMessage(duplicate),
          existing: {
            videoId: duplicate.videoId,
            rawVideo: duplicate.rawVideo,
            petSize: duplicate.petSize,
            segmentSeconds: duplicate.segmentSeconds,
          },
        })
      }

      const job = createVideoImportJob({
        tempFilePath,
        tempUploadDir: uploadDir,
        originalFilename: uploadedName,
        outputDir,
        segmentSeconds,
        petSize,
        operatorUsername: viewer.username,
        sourceHash,
      })
      return reply.code(202).send({ job: toPublicVideoImportJob(job) })
    } catch (error) {
      if (uploadDir) await rm(uploadDir, { recursive: true, force: true }).catch(() => undefined)
      return sendUploadError(reply, error)
    }
  })

  app.get('/api/video-imports/current', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    const job = getLatestVideoImportJob()
    return { job: job ? toPublicVideoImportJob(job) : null }
  })

  app.get('/api/video-imports/:jobId', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    const { jobId } = request.params as { jobId: string }
    const job = getVideoImportJob(jobId)
    if (!job || job.operatorUsername !== viewer.username) {
      return reply.code(404).send({ error: 'JOB_NOT_FOUND', message: '任务不存在，可能服务已重启；请重新开始切分' })
    }
    return { job: toPublicVideoImportJob(job) }
  })
}
