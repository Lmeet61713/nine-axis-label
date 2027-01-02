/**
 * 模块：音频 segment CLI 调用与结果映射（音频候选工作台 · 2027-01-02）
 * 职责：在仓库根以独立 Python 虚拟环境执行 `python -m audio_dog segment`（embedding-only，base/tuned 分开，不使用门控/四分类输出），传入 GPU/CPU 设备、阈值、区间与参考集，收集 JSON，并校验/映射为候选、成功 source+space、错误与缓存摘要。
 * 边界：不写数据库、不管理队列；不把模型推理放进 Node；不向 CLI 传 CSV；所有源文件在调用前已由 paths.ts 校验为受管根内文件；stdout 只解析 JSON 报告，stderr 不写入错误详情以外的日志。
 * 关联：services/inference/audio_dog/cli.py（segment 契约）、audio/analysisJobs.ts、routes/audio.ts；ADR-0031。
 */
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { delimiter, resolve } from 'node:path'
import { loadEnv, type AppEnv } from '../config/env.ts'
import { REPO_ROOT, type AudioScanFile } from './paths.ts'
import type {
  AudioAnalysisOptions,
  AudioCandidate,
  AudioEmbeddingSpace,
  AudioReferenceSet,
  AudioSegmentRunResult,
  AudioSourceError,
  AudioSucceededPair,
} from './types.ts'

const MAX_STDOUT_BYTES = 32 * 1024 * 1024
const MAX_STDERR_CHARS = 128 * 1024
const DEFAULT_REFERENCE_MANIFEST = 'model_data/audio_references/temporary-cc0-3-v1.json'
const DEFAULT_SCORE_CACHE_DIR = 'runtime-data/audio-analysis/score-cache'

export type AudioSegmentErrorCode =
  | 'AUDIO_GPU_ENV_MISSING'
  | 'AUDIO_CPU_ENV_MISSING'
  | 'AUDIO_REFERENCES_MISSING'
  | 'AUDIO_ANALYSIS_TIMEOUT'
  | 'AUDIO_OUTPUT_TOO_LARGE'
  | 'AUDIO_CUDA_UNAVAILABLE'
  | 'AUDIO_ANALYSIS_FAILED'
  | 'INVALID_CLI_OUTPUT'

export class AudioSegmentError extends Error {
  code: AudioSegmentErrorCode

  constructor(code: AudioSegmentErrorCode, message: string) {
    super(message)
    this.name = 'AudioSegmentError'
    this.code = code
  }
}

export interface AudioRuntimePaths {
  gpuPython: string
  cpuPython: string
  referenceManifest: string
  scoreCacheDir: string
  reportDir: string
}

function venvPython(env: AppEnv, configured: string | undefined, defaultRoot: string): string {
  if (configured) return resolve(REPO_ROOT, configured)
  return resolve(REPO_ROOT, defaultRoot, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
}

/** 解析音频运行时路径；所有相对路径相对仓库根（服务进程 cwd 可能不同）。 */
export function resolveAudioRuntimePaths(env: AppEnv = loadEnv()): AudioRuntimePaths {
  return {
    gpuPython: venvPython(env, env.AUDIO_GPU_PYTHON, 'runtime-data/audio-gpu/venv'),
    cpuPython: venvPython(env, env.AUDIO_CPU_PYTHON, 'runtime-data/audio-poc/venv'),
    referenceManifest: resolve(REPO_ROOT, env.AUDIO_REFERENCES_MANIFEST ?? DEFAULT_REFERENCE_MANIFEST),
    scoreCacheDir: resolve(REPO_ROOT, env.AUDIO_SCORE_CACHE_DIR ?? DEFAULT_SCORE_CACHE_DIR),
    reportDir: resolve(REPO_ROOT, env.AUDIO_REPORT_DIR ?? 'runtime-data/audio-analysis/reports'),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function normalizeForMatch(raw: string): string {
  const resolved = resolve(REPO_ROOT, raw)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function cleanProcessText(text: string): string {
  return text
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-8)
    .join('\n')
    .slice(-2000)
}

function cliErrorsFromRaw(raw: Record<string, unknown>): AudioSourceError[] {
  if (!Array.isArray(raw.errors)) return []
  const errors: AudioSourceError[] = []
  for (const item of raw.errors) {
    if (!isRecord(item)) continue
    errors.push({
      source: stringOrNull(item.source),
      embeddingSpace: stringOrNull(item.space) ?? stringOrNull(item.embedding_space),
      code: stringOrNull(item.code) ?? 'AUDIO_SOURCE_FAILED',
      message: stringOrNull(item.message) ?? '音频源处理失败',
    })
  }
  return errors
}

function parseReferenceSet(raw: Record<string, unknown>): AudioReferenceSet {
  const ref = isRecord(raw.reference_set) ? raw.reference_set : {}
  const status = stringOrNull(ref.status) ?? (ref.is_official_reference_set === true ? 'official' : 'temporary')
  const isOfficial = ref.is_official_reference_set === true || status === 'official'
  const id = stringOrNull(ref.id)
  const label = id ?? (isOfficial ? '正式参考集' : '临时参考集（非正式 10 条）')
  return {
    status,
    isOfficialReferenceSet: isOfficial,
    label,
    count: countOf(ref.count) ?? 0,
    warning: stringOrNull(ref.warning),
  }
}

function mapCliResult(raw: Record<string, unknown>, files: AudioScanFile[], options: AudioAnalysisOptions): AudioSegmentRunResult {
  if (raw.command !== undefined && raw.command !== 'segment') {
    throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 返回了非 segment 结果')
  }
  if (!Array.isArray(raw.sources)) {
    throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 结果缺少 sources 数组')
  }
  const byPath = new Map<string, AudioScanFile>()
  for (const file of files) {
    byPath.set(normalizeForMatch(file.path), file)
    byPath.set(normalizeForMatch(file.displayPath), file)
  }
  const resolveFile = (rawSource: string): AudioScanFile | null => {
    return byPath.get(normalizeForMatch(rawSource)) ?? null
  }
  const allowedSpaces = new Set<AudioEmbeddingSpace>(options.spaces)
  const seenPairs = new Set<string>()
  const succeededPairs: AudioSucceededPair[] = []
  const candidates: AudioCandidate[] = []
  for (const entry of raw.sources) {
    if (!isRecord(entry)) throw new AudioSegmentError('INVALID_CLI_OUTPUT', 'sources 中存在非对象条目')
    const rawSource = stringOrNull(entry.source_path) ?? stringOrNull(entry.source)
    if (!rawSource) throw new AudioSegmentError('INVALID_CLI_OUTPUT', 'source 条目缺少来源路径')
    const file = resolveFile(rawSource)
    if (!file) throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 返回了未请求的源文件')
    const space = stringOrNull(entry.embedding_space) ?? stringOrNull(entry.space)
    if (space !== 'base' && space !== 'tuned') {
      throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 返回了未知的 embedding 空间')
    }
    if (!allowedSpaces.has(space)) throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 返回了未请求的 embedding 空间')
    if (!Array.isArray(entry.candidates)) {
      throw new AudioSegmentError('INVALID_CLI_OUTPUT', 'source 条目缺少 candidates 数组')
    }
    const pairKey = `${normalizeForMatch(file.path)}|${space}`
    if (seenPairs.has(pairKey)) throw new AudioSegmentError('INVALID_CLI_OUTPUT', '音频 CLI 返回了重复的 source+space')
    seenPairs.add(pairKey)
    succeededPairs.push({
      source: file.path,
      embeddingSpace: space,
      durationMs: countOf(entry.duration_ms),
      windowCount: countOf(entry.window_count),
      cacheHit: typeof entry.cache_hit === 'boolean' ? entry.cache_hit : null,
    })
    for (const item of entry.candidates) {
      if (!isRecord(item)) throw new AudioSegmentError('INVALID_CLI_OUTPUT', '候选条目不是对象')
      const startMs = countOf(item.start_ms)
      const endMs = countOf(item.end_ms)
      const score = finiteNumber(item.score)
      if (startMs === null || endMs === null || endMs <= startMs || score === null || score < 0 || score > 1) {
        throw new AudioSegmentError('INVALID_CLI_OUTPUT', '候选区间字段不合法（start_ms/end_ms/score）')
      }
      candidates.push({ source: file.path, embeddingSpace: space, startMs, endMs, score })
    }
  }
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const parameters = isRecord(raw.parameters) ? raw.parameters : {}
  const cache = isRecord(raw.cache) ? raw.cache : null
  return {
    candidates,
    succeededPairs,
    errors: cliErrorsFromRaw(raw),
    warnings,
    actualDevice: stringOrNull(parameters.device) ?? options.device,
    referenceSet: parseReferenceSet(raw),
    elapsedSeconds: finiteNumber(raw.elapsed_seconds),
    scoreCache: cache
      ? { hits: countOf(cache.hits) ?? 0, misses: countOf(cache.misses) ?? 0 }
      : null,
    raw,
  }
}

export interface RunAudioSegmentInput {
  files: AudioScanFile[]
  options: AudioAnalysisOptions
}

/** 调用独立 Python 环境执行一次音频候选切分；致命错误抛出 AudioSegmentError，部分源失败在结果 errors 中返回。 */
export async function runAudioSegment(input: RunAudioSegmentInput): Promise<AudioSegmentRunResult> {
  const env = loadEnv()
  const paths = resolveAudioRuntimePaths(env)
  const python = input.options.device === 'cuda' ? paths.gpuPython : paths.cpuPython
  try {
    await access(python)
  } catch {
    if (input.options.device === 'cuda') {
      throw new AudioSegmentError(
        'AUDIO_GPU_ENV_MISSING',
        '未找到 CUDA 音频环境（runtime-data/audio-gpu/venv 或 AUDIO_GPU_PYTHON）；默认 GPU 不会自动回退 CPU，请先完成 GPU 环境准备或显式选择 CPU。',
      )
    }
    throw new AudioSegmentError('AUDIO_CPU_ENV_MISSING', '未找到 CPU 音频环境（runtime-data/audio-poc/venv 或 AUDIO_CPU_PYTHON）')
  }
  try {
    await access(paths.referenceManifest)
  } catch {
    throw new AudioSegmentError('AUDIO_REFERENCES_MISSING', '音频参考集清单不存在，无法进行相似度切分')
  }
  await mkdir(paths.scoreCacheDir, { recursive: true })

  const args = [
    '-u',
    '-m',
    'audio_dog',
    'segment',
    ...input.files.map((file) => file.path),
    '--spaces',
    input.options.spaces.join(','),
    '--low-threshold',
    String(input.options.lowThreshold),
    '--high-threshold',
    String(input.options.highThreshold),
    '--min-interval-ms',
    String(input.options.minIntervalMs),
    '--max-interval-ms',
    String(input.options.maxIntervalMs),
    '--max-gap-ms',
    '0',
    '--references-manifest',
    paths.referenceManifest,
    '--scores-cache-dir',
    paths.scoreCacheDir,
    '--device',
    input.options.device,
    '--batch-size',
    '8',
  ]
  const servicePath = resolve(REPO_ROOT, 'services/inference')
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONPATH: [servicePath, process.env.PYTHONPATH ?? ''].filter(Boolean).join(delimiter),
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  }

  return await new Promise<AudioSegmentRunResult>((resolvePromise, reject) => {
    const child = spawn(python, args, {
      cwd: REPO_ROOT,
      env: { ...childEnv, NODE_ENV: process.env.NODE_ENV ?? 'development' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let tooLarge = false
    let timedOut = false
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const fail = (error: AudioSegmentError) => finish(() => reject(error))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, env.AUDIO_ANALYSIS_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, 'utf8')
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        tooLarge = true
        child.kill()
        return
      }
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk
    })
    child.on('error', (error) => {
      const code = input.options.device === 'cuda' ? 'AUDIO_GPU_ENV_MISSING' : 'AUDIO_CPU_ENV_MISSING'
      fail(new AudioSegmentError(code, `无法启动音频分析进程：${error.message}`))
    })
    child.on('close', (code, signal) => {
      if (timedOut) {
        fail(new AudioSegmentError('AUDIO_ANALYSIS_TIMEOUT', '音频分析超时，已终止子进程；请缩小文件范围或检查 GPU/CPU 环境。'))
        return
      }
      if (tooLarge) {
        fail(new AudioSegmentError('AUDIO_OUTPUT_TOO_LARGE', '音频分析输出过大，请缩小文件范围后重试。'))
        return
      }
      const stderrText = cleanProcessText(stderr)
      let parsed: Record<string, unknown> | null = null
      const trimmed = stdout.trim()
      if (trimmed !== '') {
        try {
          const candidate = JSON.parse(trimmed) as unknown
          if (isRecord(candidate)) parsed = candidate
        } catch {
          parsed = null
        }
      }
      if (code !== 0) {
        const cliErrors = parsed ? cliErrorsFromRaw(parsed) : []
        const firstError = cliErrors[0]
        const message =
          (firstError ? `${firstError.code}: ${firstError.message}` : '') ||
          stderrText ||
          `音频分析进程退出码 ${code ?? 'unknown'}${signal ? `（${signal}）` : ''}`
        const isCuda = /cuda/i.test(message) || /cuda/i.test(stderrText)
        fail(new AudioSegmentError(isCuda ? 'AUDIO_CUDA_UNAVAILABLE' : 'AUDIO_ANALYSIS_FAILED', message))
        return
      }
      if (!parsed) {
        fail(new AudioSegmentError('INVALID_CLI_OUTPUT', stderrText || '音频分析进程没有返回合法 JSON'))
        return
      }
      try {
        const result = mapCliResult(parsed, input.files, input.options)
        finish(() => resolvePromise(result))
      } catch (error) {
        if (error instanceof AudioSegmentError) fail(error)
        else fail(new AudioSegmentError('INVALID_CLI_OUTPUT', '音频分析结果无法解析'))
      }
    })
  })
}
