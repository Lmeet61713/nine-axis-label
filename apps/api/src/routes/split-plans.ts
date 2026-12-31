/**
 * 模块：CSV 切分计划路由（CSV 切分计划 · 2026-12-28）
 * 职责：超管 multipart 上传 CSV 创建计划、读取当前/指定计划与窗口分页、确认执行与取消；所有接口要求 can_import_split。
 * 边界：上传只落盘到计划目录；扫描/执行异步推进状态；不直接写用户输出目录、不写数据库。
 * 关联：split/planStore.ts、split/planRunner.ts、split/types.ts、web AppDataImportView.vue。
 */
import { createWriteStream } from 'node:fs'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { requirePermission } from '../auth/require-user.ts'
import { parseSourceFilename } from '../split/groups.ts'
import {
  ensurePlanDirectory,
  isValidPlanId,
  removePlanDirectory,
  readWindows,
  sourceFilePath,
  validatePaths,
  writeState,
} from '../split/planStore.ts'
import {
  cancelPlan,
  getCurrentPublicPlan,
  getPublicPlan,
  hasBlockingPlan,
  requestExecution,
  startScanJob,
} from '../split/planRunner.ts'
import { newPlanId } from '../split/time.ts'
import {
  SplitPlanError,
  WINDOW_SECONDS,
  WINDOW_SECONDS_MAX,
  WINDOW_SECONDS_MIN,
  type PlanState,
  type PlanStatus,
} from '../split/types.ts'

class UploadValidationError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'UploadValidationError'
    this.code = code
  }
}

const STORAGE_CONFLICT_CODES = new Set([
  'PLAN_NOT_PENDING',
  'PLAN_STALE',
  'PLAN_HASH_MISMATCH',
  'PLAN_BUSY',
  'PLAN_COMPLETED',
  'NO_WINDOWS',
  'WARNINGS_NOT_ACKNOWLEDGED',
  'OUTPUT_NOT_MANAGED',
  'OUTPUT_NOT_DIRECTORY',
  'OUTPUT_OVERLAPS_INPUT',
  'OUTPUT_OVERLAPS_PLANS',
  'OUTPUT_CHANGED',
  'NOTHING_TO_APPEND',
])

function planErrorStatus(error: SplitPlanError): number {
  if (error.code === 'PLAN_NOT_FOUND') return 404
  if (error.code === 'INVALID_PLAN_ID') return 404
  if (STORAGE_CONFLICT_CODES.has(error.code)) return 409
  return 400
}

function sendRouteError(reply: FastifyReply, error: unknown) {
  if (error instanceof UploadValidationError) {
    return reply.code(400).send({ error: error.code, message: error.message })
  }
  if (error instanceof SplitPlanError) {
    return reply.code(planErrorStatus(error)).send({
      error: error.code,
      message: error.message,
      ...(error.details.length > 0 ? { details: error.details } : {}),
    })
  }
  const code = (error as { code?: string } | null)?.code
  if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT' || code === 'FST_FIELDS_LIMIT') {
    return reply.code(413).send({ error: 'FILE_TOO_LARGE', message: '上传文件超过大小限制' })
  }
  throw error
}

function requireAbsoluteDir(value: string | undefined, label: string): string {
  const path = value?.trim() ?? ''
  if (!path) throw new UploadValidationError('INVALID_DIR', `请填写${label}`)
  if (!isAbsolute(path)) throw new UploadValidationError('INVALID_DIR', `${label}必须是绝对路径`)
  return resolve(path)
}

function parseWindowSeconds(value: string | undefined): number {
  const raw = (value ?? '').trim()
  if (raw === '') return WINDOW_SECONDS
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < WINDOW_SECONDS_MIN || parsed > WINDOW_SECONDS_MAX) {
    throw new UploadValidationError(
      'INVALID_WINDOW_SECONDS',
      `切分窗长只能是 ${WINDOW_SECONDS_MIN}–${WINDOW_SECONDS_MAX} 的整数秒`,
    )
  }
  return parsed
}

function parsePagination(query: unknown): { page: number; pageSize: number } {  const record = (query ?? {}) as Record<string, unknown>
  const pageRaw = Number(record.page ?? 1)
  const pageSizeRaw = Number(record.pageSize ?? 50)
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1
  const pageSize = Number.isInteger(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(pageSizeRaw, 200) : 50
  return { page, pageSize }
}

function ensurePlanId(planId: string): string {
  if (!isValidPlanId(planId)) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
  return planId
}

export async function splitPlanRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/split-plans', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    if (await hasBlockingPlan()) {
      return reply.code(409).send({ error: 'SPLIT_BUSY', message: '已有待审或执行中的切分计划，请先处理当前计划' })
    }
    let uploadDir = ''
    let planId = ''
    let planCreated = false
    let launched = false
    try {
      uploadDir = await mkdtemp(join(tmpdir(), 'nine-axis-split-upload-'))
      const tempFile = join(uploadDir, 'source.csv')
      const fields: Record<string, string> = {}
      let fileSaved = false
      let originalFilename = ''
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || fileSaved) {
            part.file.resume()
            continue
          }
          originalFilename = part.filename || ''
          await pipeline(part.file, createWriteStream(tempFile))
          if (part.file.truncated) throw new UploadValidationError('FILE_TOO_LARGE', '上传文件超过大小限制')
          fileSaved = true
        } else {
          fields[part.fieldname] = typeof part.value === 'string' ? part.value : String(part.value)
        }
      }
      if (!fileSaved) throw new UploadValidationError('MISSING_FILE', '请选择一个 CSV 文件')
      const uploadedName = basename(originalFilename.replaceAll('\\', '/'))
      if (!uploadedName.toLowerCase().endsWith('.csv')) {
        throw new UploadValidationError('INVALID_EXTENSION', '只接受 .csv 文件')
      }
      if (uploadedName.length > 128) {
        throw new UploadValidationError('FILENAME_TOO_LONG', 'CSV 文件名不能超过 128 个字符，请重命名后再上传')
      }
      const videoDir = requireAbsoluteDir(fields.videoDir, '视频文件夹')
      const outputDir = requireAbsoluteDir(fields.outputDir, '输出文件夹')
      const group = parseSourceFilename(uploadedName)
      const windowSeconds = parseWindowSeconds(fields.windowSeconds)
      await validatePaths(videoDir, outputDir)
      if (await hasBlockingPlan()) {
        return reply.code(409).send({ error: 'SPLIT_BUSY', message: '已有待审或执行中的切分计划，请先处理当前计划' })
      }
      planId = newPlanId()
      await ensurePlanDirectory(planId)
      planCreated = true
      await copyFile(tempFile, sourceFilePath(planId))
      const now = new Date().toISOString()
      const state: PlanState = {
        schemaVersion: 1,
        planId,
        status: 'scanning',
        originalFilename: uploadedName,
        videoDir,
        outputDir,
        petSize: group.size,
        group,
        windowSeconds,
        ignoreMismatchedVideos: (fields.ignoreMismatchedVideos ?? '').trim() === 'true',
        createdBy: viewer.username,
        createdAt: now,
        updatedAt: now,
        progress: { stage: 'scanning', current: 0, total: 0, message: '等待扫描' },
        error: null,
        result: null,
      }
      await writeState(state)
      startScanJob(planId)
      launched = true
      return reply.code(202).send({ planId, status: 'scanning' satisfies PlanStatus })
    } catch (error) {
      if (planCreated && planId && !launched) {
        await removePlanDirectory(planId).catch(() => undefined)
      }
      return sendRouteError(reply, error)
    } finally {
      if (uploadDir) await rm(uploadDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  app.get('/api/split-plans/current', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    return { plan: await getCurrentPublicPlan() }
  })

  app.get('/api/split-plans/:planId', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    try {
      const { planId } = request.params as { planId?: string }
      const plan = await getPublicPlan(ensurePlanId(planId ?? ''))
      if (!plan) return reply.code(404).send({ error: 'PLAN_NOT_FOUND', message: '计划不存在' })
      return { plan }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  app.get('/api/split-plans/:planId/windows', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    try {
      const { planId } = request.params as { planId?: string }
      const id = ensurePlanId(planId ?? '')
      const plan = await getPublicPlan(id)
      if (!plan) return reply.code(404).send({ error: 'PLAN_NOT_FOUND', message: '计划不存在' })
      const { page, pageSize } = parsePagination(request.query)
      const all = await readWindows(id)
      const start = (page - 1) * pageSize
      return { total: all.length, page, pageSize, items: all.slice(start, start + pageSize) }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  app.post('/api/split-plans/:planId/confirm', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    try {
      const { planId } = request.params as { planId?: string }
      const id = ensurePlanId(planId ?? '')
      const body = (request.body ?? {}) as { planHash?: unknown; acknowledgedWarnings?: unknown }
      if (typeof body.planHash !== 'string' || body.planHash.length === 0) {
        throw new UploadValidationError('MISSING_PLAN_HASH', '缺少计划哈希')
      }
      await requestExecution(id, body.planHash, body.acknowledgedWarnings === true)
      return reply.code(202).send({ planId: id, status: 'executing' satisfies PlanStatus })
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })

  app.post('/api/split-plans/:planId/cancel', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canImportSplit')
    if (!viewer) return
    try {
      const { planId } = request.params as { planId?: string }
      const id = ensurePlanId(planId ?? '')
      await cancelPlan(id)
      return { planId: id, cancelled: true }
    } catch (error) {
      return sendRouteError(reply, error)
    }
  })
}
