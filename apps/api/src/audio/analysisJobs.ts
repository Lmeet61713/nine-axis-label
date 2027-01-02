/**
 * 模块：音频分析内存队列与候选写库（音频候选工作台 · 2027-01-02）
 * 职责：串行排队并执行一次 Python 音频切分，把成功 source+space 的候选在单事务内替换写入 data_audio，写共享审计（audio_analysis CREATE + 行触发器），生成 runtime-data 运行报告；提供内存任务视图。
 * 边界：不建任务表；API 重启会丢失排队/运行中任务，已写入候选保留；同源同空间重跑替换旧候选，若存在 audio_result 票则拒绝覆盖；部分源失败不删除其旧候选；不写音频五票或终判。
 * 关联：audio/segmentCli.ts、audio/types.ts、routes/audio.ts、db/audit.ts；ADR-0031。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadEnv, type AppEnv } from '../config/env.ts'
import { setAuditActor, writeAuditEvent } from '../db/audit.ts'
import { prisma } from '../db/prisma.ts'
import { displayAudioPath } from './paths.ts'
import { AudioSegmentError, resolveAudioRuntimePaths, runAudioSegment } from './segmentCli.ts'
import type {
  AudioAnalysisJobView,
  AudioCandidate,
  AudioEmbeddingSpace,
  AudioJobInput,
  AudioJobResultView,
  AudioSegmentRunResult,
  AudioSourceError,
} from './types.ts'

const MAX_JOBS = 50
const MAX_PENDING = 20

export class AudioQueueFullError extends Error {
  code = 'AUDIO_QUEUE_FULL' as const
  constructor() {
    super('音频分析队列已满，请等待当前任务完成后再提交')
    this.name = 'AudioQueueFullError'
  }
}

export class AudioOverwriteBlockedError extends Error {
  code = 'AUDIO_ALREADY_LABELED' as const
  constructor(source: string, space: AudioEmbeddingSpace) {
    super(`该源在该 embedding 空间已有标注结果，拒绝替换候选：${displayAudioPath(source)}（${space}）`)
    this.name = 'AudioOverwriteBlockedError'
  }
}

class AudioSourceRunFailedError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AudioSourceRunFailedError'
    this.code = code
  }
}

export type AudioSegmentRunner = (input: { files: AudioJobInput['files']; options: AudioJobInput['options'] }) => Promise<AudioSegmentRunResult>

interface StoredJob {
  view: AudioAnalysisJobView
  input: AudioJobInput
}

function nowIso(): string {
  return new Date().toISOString()
}

function uniquePairs(run: AudioSegmentRunResult) {
  const byKey = new Map<string, { source: string; embeddingSpace: AudioEmbeddingSpace }>()
  for (const pair of run.succeededPairs) {
    byKey.set(`${pair.source.toLowerCase()}|${pair.embeddingSpace}`, {
      source: pair.source,
      embeddingSpace: pair.embeddingSpace,
    })
  }
  return [...byKey.values()]
}

function formatSourceError(error: AudioSourceError): string {
  const scope = [error.source, error.embeddingSpace].filter((value): value is string => value !== null).join(' · ')
  return `${scope ? `${scope}：` : ''}${error.code}：${error.message}`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 2000)
  return '音频分析失败'
}

function codeOf(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

/** 将成功 source+space 的候选在单事务内替换写入；冲突/任何数据库错误整体回滚。 */
export async function persistAudioCandidates(
  jobId: string,
  input: AudioJobInput,
  run: AudioSegmentRunResult,
): Promise<{ candidateCount: number; removedCandidateCount: number }> {
  const pairs = uniquePairs(run)
  const pairKeys = new Set(pairs.map((pair) => `${pair.source.toLowerCase()}|${pair.embeddingSpace}`))
  for (const candidate of run.candidates) {
    if (!pairKeys.has(`${candidate.source.toLowerCase()}|${candidate.embeddingSpace}`)) {
      throw new AudioSegmentError('INVALID_CLI_OUTPUT', '候选区间所属的 source+space 未标记为分析成功')
    }
  }
  if (pairs.length === 0) return { candidateCount: 0, removedCandidateCount: 0 }
  return await prisma.$transaction(
    async (tx) => {
      await setAuditActor(tx, input.actorUserId)
      // 先检查全部成功对的标注冲突，再删旧/插新；任何一对被标注都让整个任务失败，避免半替换。
      for (const pair of pairs) {
        const labeled = await tx.audioResult.count({
          where: { audio: { source: pair.source, embeddingSpace: pair.embeddingSpace } },
        })
        if (labeled > 0) throw new AudioOverwriteBlockedError(pair.source, pair.embeddingSpace)
      }
      let removedCandidateCount = 0
      for (const pair of pairs) {
        const deleted = await tx.dataAudio.deleteMany({
          where: { source: pair.source, embeddingSpace: pair.embeddingSpace },
        })
        removedCandidateCount += deleted.count
      }
      const rows = run.candidates.map((candidate: AudioCandidate) => ({
        source: candidate.source,
        startMs: candidate.startMs,
        endMs: candidate.endMs,
        score: candidate.score,
        embeddingSpace: candidate.embeddingSpace,
      }))
      if (rows.length > 0) await tx.dataAudio.createMany({ data: rows })
      await writeAuditEvent(tx, {
        entityType: 'audio_analysis',
        entityId: jobId,
        action: 'CREATE',
        newRow: {
          jobId,
          files: input.files.map((file) => file.displayPath),
          spaces: input.options.spaces,
          lowThreshold: input.options.lowThreshold,
          highThreshold: input.options.highThreshold,
          minIntervalMs: input.options.minIntervalMs,
          maxIntervalMs: input.options.maxIntervalMs,
          device: input.options.device,
          actualDevice: run.actualDevice,
          referenceSet: {
            status: run.referenceSet.status,
            isOfficialReferenceSet: run.referenceSet.isOfficialReferenceSet,
            label: run.referenceSet.label,
            count: run.referenceSet.count,
            warning: run.referenceSet.warning,
          },
          candidateCount: rows.length,
          removedCandidateCount,
          sourceErrorCount: run.errors.length,
          elapsedSeconds: run.elapsedSeconds,
          scoreCache: run.scoreCache ? { hits: run.scoreCache.hits, misses: run.scoreCache.misses } : null,
          reportFile: `runtime-data/audio-analysis/reports/${jobId}.json`,
        },
        actorUserId: input.actorUserId,
      })
      return { candidateCount: rows.length, removedCandidateCount }
    },
    { timeout: 120_000, maxWait: 10_000 },
  )
}

export interface AudioAnalysisQueueOptions {
  runner?: AudioSegmentRunner
  env?: AppEnv
}

/** 进程内串行队列：同一时间只运行一个任务，避免 4GB GPU 并发争用。 */
export class AudioAnalysisQueue {
  private readonly runner: AudioSegmentRunner
  private readonly reportDir: string
  private readonly env: AppEnv
  private readonly jobs = new Map<string, StoredJob>()
  private readonly waiting: string[] = []
  private readonly order: string[] = []
  private running = false

  constructor(options: AudioAnalysisQueueOptions = {}) {
    this.env = options.env ?? loadEnv()
    this.runner = options.runner ?? ((input) => runAudioSegment(input))
    this.reportDir = resolveAudioRuntimePaths(this.env).reportDir
  }

  enqueue(input: AudioJobInput): AudioAnalysisJobView {
    if (this.waiting.length >= MAX_PENDING) throw new AudioQueueFullError()
    const jobId = randomUUID()
    const view: AudioAnalysisJobView = {
      jobId,
      status: 'queued',
      createdAt: nowIso(),
      startedAt: null,
      finishedAt: null,
      files: input.files.map((file) => ({ displayPath: file.displayPath, kind: file.kind, sizeBytes: file.sizeBytes })),
      spaces: [...input.options.spaces],
      lowThreshold: input.options.lowThreshold,
      highThreshold: input.options.highThreshold,
      minIntervalMs: input.options.minIntervalMs,
      maxIntervalMs: input.options.maxIntervalMs,
      device: input.options.device,
      progress: { completedFiles: 0, totalFiles: input.files.length },
      result: null,
      errorCode: null,
      error: null,
    }
    this.jobs.set(jobId, { view, input })
    this.waiting.push(jobId)
    this.order.unshift(jobId)
    this.prune()
    void this.pump()
    return this.copy(view)
  }

  get(jobId: string): AudioAnalysisJobView | null {
    const job = this.jobs.get(jobId)
    return job ? this.copy(job.view) : null
  }

  list(): AudioAnalysisJobView[] {
    return this.order
      .map((jobId) => this.jobs.get(jobId))
      .filter((job): job is StoredJob => job !== undefined)
      .map((job) => this.copy(job.view))
  }

  private copy(view: AudioAnalysisJobView): AudioAnalysisJobView {
    return JSON.parse(JSON.stringify(view)) as AudioAnalysisJobView
  }

  private prune(): void {
    const removable = this.order.filter((jobId) => {
      const job = this.jobs.get(jobId)
      return job && job.view.status !== 'queued' && job.view.status !== 'running'
    })
    while (this.jobs.size > MAX_JOBS && removable.length > 0) {
      const oldest = removable.pop()!
      this.jobs.delete(oldest)
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return
    const nextId = this.waiting.shift()
    if (!nextId) return
    const job = this.jobs.get(nextId)
    if (!job) {
      await this.pump()
      return
    }
    this.running = true
    try {
      await this.runJob(job)
    } finally {
      this.running = false
    }
    void this.pump()
  }

  private async runJob(job: StoredJob): Promise<void> {
    const view = job.view
    view.status = 'running'
    view.startedAt = nowIso()
    view.error = null
    view.errorCode = null
    view.progress.completedFiles = 0
    let run: AudioSegmentRunResult | null = null
    try {
      run = await this.runner({ files: job.input.files, options: job.input.options })
      if (run.succeededPairs.length === 0) {
        const first = run.errors[0]
        throw new AudioSourceRunFailedError(
          first?.code ?? 'AUDIO_NO_SOURCE_SUCCEEDED',
          first ? formatSourceError(first) : '没有音频源完成分析，未写入候选',
        )
      }
      const persisted = await persistAudioCandidates(job.view.jobId, job.input, run)
      const warnings = [...run.warnings]
      for (const error of run.errors) warnings.push(formatSourceError(error))
      const succeededFiles = new Set(run.succeededPairs.map((pair) => pair.source.toLowerCase())).size
      view.progress.completedFiles = succeededFiles
      view.result = {
        candidateCount: persisted.candidateCount,
        removedCandidateCount: persisted.removedCandidateCount,
        fileCount: job.input.files.length,
        elapsedSeconds: run.elapsedSeconds,
        actualDevice: run.actualDevice,
        referenceSet: run.referenceSet,
        warnings,
        reportPath: null,
        scoreCache: run.scoreCache,
      }
      const reportPath = await this.writeReport(job, run, view.result)
      if (reportPath) {
        view.result.reportPath = displayAudioPath(reportPath)
      }
      view.status = 'completed'
      view.finishedAt = nowIso()
    } catch (error) {
      view.status = 'failed'
      view.finishedAt = nowIso()
      view.errorCode = codeOf(error) ?? 'AUDIO_ANALYSIS_FAILED'
      view.error = messageOf(error)
      const warnings = run ? [...run.warnings, ...run.errors.map(formatSourceError)] : []
      view.result = run
        ? {
            candidateCount: 0,
            removedCandidateCount: 0,
            fileCount: job.input.files.length,
            elapsedSeconds: run.elapsedSeconds,
            actualDevice: run.actualDevice,
            referenceSet: run.referenceSet,
            warnings,
            reportPath: null,
            scoreCache: run.scoreCache,
          }
        : null
      await this.writeFailureReport(job, error)
    }
  }

  private async writeReport(
    job: StoredJob,
    run: AudioSegmentRunResult,
    result: AudioJobResultView,
  ): Promise<string | null> {
    const target = join(this.reportDir, `${job.view.jobId}.json`)
    try {
      await mkdir(this.reportDir, { recursive: true })
      await writeFile(
        target,
        JSON.stringify(
          {
            schema: 'audio-workbench-job.v1',
            job: { ...this.copy(job.view), status: 'completed', finishedAt: nowIso(), result },
            request: {
              files: job.input.files.map((file) => ({ displayPath: file.displayPath, kind: file.kind, sizeBytes: file.sizeBytes })),
              options: job.input.options,
            },
            cliOutput: run.raw,
            persisted: {
              succeededPairs: run.succeededPairs,
              candidateCount: result.candidateCount,
              removedCandidateCount: result.removedCandidateCount,
            },
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
      return target
    } catch (error) {
      console.warn('[audio] 音频分析完成但运行报告写入失败：', error instanceof Error ? error.message : error)
      if (job.view.result) job.view.result.warnings.push('运行报告写入失败，但候选已成功写入数据库。')
      return null
    }
  }

  private async writeFailureReport(job: StoredJob, error: unknown): Promise<void> {
    try {
      await mkdir(this.reportDir, { recursive: true })
      await writeFile(
        join(this.reportDir, `${job.view.jobId}.json`),
        JSON.stringify(
          {
            schema: 'audio-workbench-job.v1',
            job: this.copy(job.view),
            request: {
              files: job.input.files.map((file) => ({ displayPath: file.displayPath, kind: file.kind, sizeBytes: file.sizeBytes })),
              options: job.input.options,
            },
            error: { code: job.view.errorCode, message: job.view.error },
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
    } catch {
      // 失败报告是辅助信息，不覆盖主任务错误。
    }
  }
}

/** 全进程共用队列；API 重启后清空，与文档说明一致。 */
export const audioAnalysisQueue = new AudioAnalysisQueue()
