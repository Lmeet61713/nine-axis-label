/**
 * 模块：音频候选工作台 API 路由（/api/audio/* · 2027-01-02）
 * 职责：仅超级管理员：读取工作台配置/临时参考集；扫描受管文件夹；提交并轮询内存音频分析任务；查询 data_audio 候选；按 Byte Range 流式预览源文件；导出已定稿 audio_result 的 CSV（join data_audio）。
 * 边界：不传 CSV、不训练/不微调、不提供五票标注/管理员终判/发布接口；不使用门控/四分类输出；不落永久音频切片；所有源路径和媒体只经本组超管接口访问；不暴露 SQL 或密码。
 * 关联：audio/paths.ts、audio/segmentCli.ts、audio/analysisJobs.ts、db/prisma.ts、routes/auth.ts；ADR-0031。
 */
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requireSessionUser } from '../auth/require-user.ts'
import { loadEnv } from '../config/env.ts'
import { prisma } from '../db/prisma.ts'
import { parseByteRange } from '../media/byteRange.ts'
import { AudioQueueFullError, audioAnalysisQueue } from '../audio/analysisJobs.ts'
import {
  AUDIO_MAX_SCAN_FILES,
  AUDIO_MEDIA_EXTENSIONS,
  AudioPathError,
  audioMediaKindOf,
  audioMediaMime,
  displayAudioPath,
  resolveAllowedAudioPath,
  resolveAudioRoots,
  resolveSelectedAudioFiles,
  scanAudioFolder,
} from '../audio/paths.ts'
import { resolveAudioRuntimePaths } from '../audio/segmentCli.ts'
import type { AudioEmbeddingSpace, AudioReferenceSet } from '../audio/types.ts'

const TEMP_REFERENCE_WARNING = '临时参考集仅用于管线验证，不是正式 10 条参考；不得用于阈值校准或验收。'
const SCORE_CACHE_DEFAULT_LOW = 0.4
const SCORE_CACHE_DEFAULT_HIGH = 0.7
const MIN_INTERVAL_MS = 1
const MAX_INTERVAL_MS = 3_600_000
const MIN_MAX_INTERVAL_MS = 3000
const MAX_CANDIDATE_LIMIT = 1000
const DEFAULT_CANDIDATE_LIMIT = 500
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const scanSchema = z.object({ folder: z.string().trim().min(1, '请输入文件夹路径').max(2000, '路径过长') }).strict()

const analyzeSchema = z
  .object({
    files: z.array(z.string().trim().min(1)).min(1, '请至少选择一个待分析文件').max(AUDIO_MAX_SCAN_FILES),
    spaces: z.array(z.enum(['base', 'tuned'])).min(1, '至少选择一个 embedding 空间').max(2).default(['base', 'tuned']),
    lowThreshold: z.number().min(0, '低阈值不能小于 0').max(1, '低阈值不能大于 1').default(SCORE_CACHE_DEFAULT_LOW),
    highThreshold: z.number().min(0, '高阈值不能小于 0').max(1, '高阈值不能大于 1').default(SCORE_CACHE_DEFAULT_HIGH),
    minIntervalMs: z.number().int('最短区间必须是整数毫秒').min(MIN_INTERVAL_MS, '最短区间至少 1 毫秒').max(MAX_INTERVAL_MS).default(3000),
    maxIntervalMs: z
      .number()
      .int('最长区间必须是整数毫秒')
      .min(MIN_MAX_INTERVAL_MS, '最长区间不能小于 3000 毫秒（模型窗长）')
      .max(MAX_INTERVAL_MS, '最长区间不能超过 3600000 毫秒')
      .default(30000),
    device: z.enum(['cuda', 'cpu']).default('cuda'),
  })
  .strict()

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof AudioPathError) return error.message
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function pathErrorStatus(error: AudioPathError): number {
  if (error.code === 'NOT_FOUND') return 404
  if (error.code === 'OUTSIDE_ALLOWED_ROOTS') return 403
  if (error.code === 'TOO_MANY_FILES') return 413
  return 400
}

async function requireAudioAdmin(request: FastifyRequest, reply: FastifyReply) {
  const viewer = await requireSessionUser(request, reply)
  if (!viewer) return null
  if (viewer.role.roleCode !== 'super_admin') {
    await reply.code(403).send({ error: 'FORBIDDEN', message: '音频候选工作台仅对超级管理员开放' })
    return null
  }
  return viewer
}

async function referenceSetForConfig(): Promise<AudioReferenceSet> {
  const fallback: AudioReferenceSet = {
    status: 'temporary',
    isOfficialReferenceSet: false,
    label: 'temporary-cc0-3-v1',
    count: 3,
    warning: TEMP_REFERENCE_WARNING,
  }
  try {
    const paths = resolveAudioRuntimePaths(loadEnv())
    const raw = JSON.parse(await readFile(paths.referenceManifest, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fallback
    const obj = raw as Record<string, unknown>
    const status = typeof obj.status === 'string' && obj.status.trim() !== '' ? obj.status.trim() : 'temporary'
    const isOfficial = obj.is_official_reference_set === true || obj.is_official === true || status === 'official'
    const items = [obj.references, obj.files, obj.clips, obj.items].find((value) => Array.isArray(value)) as unknown[] | undefined
    const count = typeof obj.count === 'number' && Number.isSafeInteger(obj.count) && obj.count >= 0 ? obj.count : (items?.length ?? 0)
    const label =
      (typeof obj.label === 'string' && obj.label.trim() !== '' ? obj.label.trim() : null) ??
      (typeof obj.id === 'string' && obj.id.trim() !== '' ? obj.id.trim() : null) ??
      (isOfficial ? '正式参考集' : fallback.label)
    const warning =
      typeof obj.warning === 'string' && obj.warning.trim() !== ''
        ? obj.warning.trim()
        : isOfficial
          ? null
          : TEMP_REFERENCE_WARNING
    return { status, isOfficialReferenceSet: isOfficial, label, count, warning }
  } catch {
    return fallback
  }
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export async function audioRoutes(app: FastifyInstance): Promise<void> {
  const env = loadEnv()

  app.get('/api/audio/config', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const roots = resolveAudioRoots(env).roots.map((root) => displayAudioPath(root))
    const referenceSet = await referenceSetForConfig()
    return {
      allowedRoots: roots,
      supportedExtensions: [...AUDIO_MEDIA_EXTENSIONS],
      spaces: ['base', 'tuned'] as AudioEmbeddingSpace[],
      devices: ['cuda', 'cpu'],
      defaultDevice: 'cuda',
      defaults: {
        spaces: ['base', 'tuned'] as AudioEmbeddingSpace[],
        lowThreshold: SCORE_CACHE_DEFAULT_LOW,
        highThreshold: SCORE_CACHE_DEFAULT_HIGH,
        minIntervalMs: 3000,
        maxIntervalMs: 30000,
        device: 'cuda',
      },
      limits: {
        maxFiles: AUDIO_MAX_SCAN_FILES,
        maxMinIntervalMs: MIN_INTERVAL_MS,
        maxMaxIntervalMs: MAX_INTERVAL_MS,
        thresholdMin: 0,
        thresholdMax: 1,
      },
      referenceSet,
      queue: {
        concurrency: 1,
        note: '音频分析队列只在 API 进程内存在；API 重启会丢失排队/运行中的任务，已写入的候选保留在数据库。',
      },
    }
  })

  app.post('/api/audio/scan', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const parsed = scanSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '请输入合法的文件夹路径' })
    }
    try {
      const folder = await resolveAllowedAudioPath(parsed.data.folder, env)
      const files = await scanAudioFolder(folder, env)
      return { folder: displayAudioPath(folder), files, total: files.length, maxFiles: AUDIO_MAX_SCAN_FILES }
    } catch (error) {
      if (error instanceof AudioPathError) {
        return reply.code(pathErrorStatus(error)).send({ error: error.code, message: error.message })
      }
      request.log.warn({ err: error }, 'audio folder scan failed')
      return reply.code(500).send({ error: 'AUDIO_SCAN_FAILED', message: '文件夹扫描失败，请稍后重试' })
    }
  })

  app.post('/api/audio/analyze', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const parsed = analyzeSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '请输入合法的音频分析参数' })
    }
    const input = parsed.data
    if (input.lowThreshold >= input.highThreshold) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '低阈值必须严格小于高阈值' })
    }
    if (input.minIntervalMs > input.maxIntervalMs) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: '最短区间不能大于最长区间' })
    }
    try {
      const files = await resolveSelectedAudioFiles(input.files, env)
      const spaces = [...new Set(input.spaces)] as AudioEmbeddingSpace[]
      const job = audioAnalysisQueue.enqueue({
        files,
        options: {
          spaces,
          lowThreshold: input.lowThreshold,
          highThreshold: input.highThreshold,
          minIntervalMs: input.minIntervalMs,
          maxIntervalMs: input.maxIntervalMs,
          device: input.device,
        },
        actorUserId: viewer.userId,
      })
      return reply.code(202).send({ job })
    } catch (error) {
      if (error instanceof AudioQueueFullError) {
        return reply.code(429).send({ error: error.code, message: error.message })
      }
      if (error instanceof AudioPathError) {
        return reply.code(pathErrorStatus(error)).send({ error: error.code, message: error.message })
      }
      request.log.error({ err: error }, 'audio analysis enqueue failed')
      return reply.code(500).send({ error: 'AUDIO_ENQUEUE_FAILED', message: '音频分析任务提交失败，请稍后重试' })
    }
  })

  app.get('/api/audio/jobs', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    return { jobs: audioAnalysisQueue.list() }
  })

  app.get('/api/audio/jobs/:jobId', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const jobId = (request.params as { jobId?: string }).jobId ?? ''
    if (!UUID_PATTERN.test(jobId)) {
      return reply.code(404).send({ error: 'AUDIO_JOB_NOT_FOUND', message: '音频分析任务不存在' })
    }
    const job = audioAnalysisQueue.get(jobId)
    if (!job) {
      return reply.code(404).send({
        error: 'AUDIO_JOB_NOT_FOUND',
        message: '任务不存在；它可能尚未创建，或 API 已重启导致内存队列清空。',
      })
    }
    return { job }
  })

  app.get('/api/audio/candidates', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const query = request.query as Record<string, unknown>
    const rawSpace = typeof query.space === 'string' && query.space !== '' ? query.space : null
    if (rawSpace !== null && rawSpace !== 'base' && rawSpace !== 'tuned') {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: 'embedding 空间只能是 base 或 tuned' })
    }
    const rawLimit = typeof query.limit === 'string' ? Number(query.limit) : DEFAULT_CANDIDATE_LIMIT
    const rawOffset = typeof query.offset === 'string' ? Number(query.offset) : 0
    if (!Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_CANDIDATE_LIMIT) {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: `limit 必须是 1–${MAX_CANDIDATE_LIMIT} 的整数` })
    }
    if (!Number.isSafeInteger(rawOffset) || rawOffset < 0) {
      return reply.code(400).send({ error: 'INVALID_QUERY', message: 'offset 必须是非负整数' })
    }
    const space = rawSpace as AudioEmbeddingSpace | null
    const where = space ? { embeddingSpace: space } : {}
    try {
      const [rows, total, baseCount, tunedCount] = await Promise.all([
        prisma.dataAudio.findMany({
          where,
          orderBy: [{ source: 'asc' }, { embeddingSpace: 'asc' }, { startMs: 'asc' }, { endMs: 'asc' }],
          skip: rawOffset,
          take: rawLimit,
        }),
        prisma.dataAudio.count({ where }),
        prisma.dataAudio.count({ where: { embeddingSpace: 'base' } }),
        prisma.dataAudio.count({ where: { embeddingSpace: 'tuned' } }),
      ])
      return {
        candidates: rows.map((row) => ({
          audioId: row.audioId,
          sourceDisplayPath: displayAudioPath(row.source),
          startMs: row.startMs,
          endMs: row.endMs,
          score: row.score,
          embeddingSpace: row.embeddingSpace,
          mediaKind: audioMediaKindOf(row.source) ?? 'video',
          previewUrl: `/api/audio/candidates/${row.audioId}/source`,
          createdAt: row.createdAt.toISOString(),
        })),
        total,
        limit: rawLimit,
        offset: rawOffset,
        counts: { base: baseCount, tuned: tunedCount },
      }
    } catch (error) {
      request.log.error({ err: error }, 'audio candidates query failed')
      return reply.code(500).send({ error: 'AUDIO_CANDIDATES_FAILED', message: '候选区间读取失败，请稍后重试' })
    }
  })

  const sourceHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    const audioId = (request.params as { audioId?: string }).audioId ?? ''
    if (!UUID_PATTERN.test(audioId)) return reply.code(404).send({ error: 'AUDIO_NOT_FOUND', message: '音频候选不存在' })
    const row = await prisma.dataAudio.findUnique({ where: { audioId }, select: { source: true } })
    if (!row) return reply.code(404).send({ error: 'AUDIO_NOT_FOUND', message: '音频候选不存在' })
    let sourcePath: string
    try {
      sourcePath = await resolveAllowedAudioPath(row.source, env)
    } catch (error) {
      if (error instanceof AudioPathError) {
        if (error.code === 'NOT_FOUND') return reply.code(404).send({ error: 'SOURCE_NOT_FOUND', message: '源文件不存在或已被移动' })
        if (error.code === 'OUTSIDE_ALLOWED_ROOTS') return reply.code(403).send({ error: 'SOURCE_NOT_ALLOWED', message: '源文件不在当前允许的音频受管根内' })
        return reply.code(400).send({ error: error.code, message: error.message })
      }
      return reply.code(500).send({ error: 'SOURCE_LOOKUP_FAILED', message: '无法读取音频源' })
    }
    let info
    try {
      info = await stat(sourcePath)
    } catch {
      return reply.code(404).send({ error: 'SOURCE_NOT_FOUND', message: '源文件不存在或已被移动' })
    }
    if (!info.isFile()) return reply.code(404).send({ error: 'SOURCE_NOT_FOUND', message: '源文件不存在或已被移动' })
    if (info.size <= 0) return reply.code(416).headers({ 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes */0' }).send({ error: 'EMPTY_SOURCE', message: '源文件为空，无法预览' })
    const range = parseByteRange(request.headers.range, info.size)
    if (range.kind === 'invalid') {
      return reply
        .code(416)
        .headers({ 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${info.size}` })
        .send({ error: 'RANGE_NOT_SATISFIABLE', message: '请求的范围无效或超出文件长度' })
    }
    const start = range.kind === 'range' ? range.start : 0
    const end = range.kind === 'range' ? range.end : info.size - 1
    const length = range.kind === 'range' ? end - start + 1 : info.size
    const status = range.kind === 'range' ? 206 : 200
    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': audioMediaMime(sourcePath),
      'Content-Length': String(length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    }
    if (range.kind === 'range') headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
    if (request.method === 'HEAD') {
      reply.hijack()
      reply.raw.writeHead(status, headers)
      reply.raw.end()
      return
    }
    const stream = createReadStream(sourcePath, range.kind === 'range' ? { start, end } : undefined)
    stream.on('error', (error) => {
      request.log.error({ err: error, audioId }, 'audio source stream failed')
      reply.raw.destroy()
    })
    return reply.code(status).headers(headers).send(stream)
  }
  app.get('/api/audio/candidates/:audioId/source', sourceHandler)

  app.get('/api/audio/results/export', async (request, reply) => {
    const viewer = await requireAudioAdmin(request, reply)
    if (!viewer) return
    try {
      const rows = await prisma.audioResult.findMany({
        where: { label: { not: null } },
        include: { audio: { select: { source: true, startMs: true, endMs: true, embeddingSpace: true } } },
      })
      rows.sort((left, right) => {
        return (
          left.audio.source.localeCompare(right.audio.source) ||
          left.audio.embeddingSpace.localeCompare(right.audio.embeddingSpace) ||
          left.audio.startMs - right.audio.startMs ||
          left.audio.endMs - right.audio.endMs
        )
      })
      const header = [
        'audio_id',
        'label',
        'segment_at',
        'segment_end',
        'source',
        'embedding_space',
        'labeler_1',
        'labeler_2',
        'labeler_3',
        'labeler_4',
        'labeler_5',
      ]
      const lines = [header.join(',')]
      for (const row of rows) {
        lines.push(
          [
            row.audioId,
            row.label,
            row.audio.startMs,
            row.audio.endMs,
            row.audio.source,
            row.audio.embeddingSpace,
            row.labeler1,
            row.labeler2,
            row.labeler3,
            row.labeler4,
            row.labeler5,
          ]
            .map(csvCell)
            .join(','),
        )
      }
      reply.header('Content-Type', 'text/csv; charset=utf-8')
      reply.header('Content-Disposition', 'attachment; filename="audio_results.csv"')
      reply.header('Cache-Control', 'private, no-store')
      return lines.join('\n') + '\n'
    } catch (error) {
      request.log.error({ err: error }, 'audio result export failed')
      return reply.code(500).send({ error: 'AUDIO_EXPORT_FAILED', message: '音频结果导出失败，请稍后重试' })
    }
  })
}
