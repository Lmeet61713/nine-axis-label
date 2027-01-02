<!--
  模块：音频候选工作台页（/app/audio · 音频候选工作台，2027-01-02）
  职责：仅超级管理员可用；读取 /api/audio/config、候选列表与内存任务；扫描受管文件夹并选择文件，设置 Embedding 空间、阈值、区间与推理设备后提交分析并轮询任务；展示候选区间列表与 Range 流式区间预览。
  边界：只调用 /api/audio/*；不修改候选、不提供人工标注/发布/丢弃入口；不复制源文件、不生成永久切片；任务队列只在 API 内存中，重启会丢失；非超管不发起任何音频请求。
  关联：apps/api/src/audio/paths.ts、types.ts、routes/audio.ts、analysisJobs.ts；stores/auth.ts、api/http.ts、router/index.ts；ADR-0031。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch, type ComponentPublicInstance } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'

type EmbeddingSpace = 'base' | 'tuned'
type InferenceDevice = 'cuda' | 'cpu'
type MediaKind = 'video' | 'audio'
type JobStatus = 'queued' | 'running' | 'completed' | 'failed'
type SpaceFilter = 'all' | EmbeddingSpace
type FieldKey = 'files' | 'spaces' | 'lowThreshold' | 'highThreshold' | 'minIntervalMs' | 'maxIntervalMs' | 'device'

interface AudioReferenceSet {
  status: string
  isOfficialReferenceSet: boolean
  label: string
  count: number
  warning: string | null
}

interface AudioScoreCache {
  hits: number
  misses: number
}

interface AudioWorkbenchConfig {
  allowedRoots: string[]
  supportedExtensions: string[]
  spaces: EmbeddingSpace[]
  devices: InferenceDevice[]
  defaultDevice: InferenceDevice
  defaults: {
    spaces: EmbeddingSpace[]
    lowThreshold: number
    highThreshold: number
    minIntervalMs: number
    maxIntervalMs: number
    device: InferenceDevice
  }
  limits: {
    maxFiles: number
    maxMinIntervalMs: number
    maxMaxIntervalMs: number
    thresholdMin: number
    thresholdMax: number
  }
  referenceSet: AudioReferenceSet
  queue: { concurrency: number; note: string }
}

interface AudioScanFile {
  path: string
  displayPath: string
  name: string
  extension: string
  kind: MediaKind
  sizeBytes: number
}

interface ScanPayload {
  folder: string
  files: AudioScanFile[]
  total: number
  maxFiles: number | null
  message: string
}

interface AudioCandidateItem {
  audioId: string
  sourceDisplayPath: string
  startMs: number
  endMs: number
  score: number
  embeddingSpace: EmbeddingSpace
  mediaKind: MediaKind
  previewUrl: string
  createdAt: string
}

interface AudioCandidatesPayload {
  candidates: AudioCandidateItem[]
  total: number
  limit: number
  offset: number
  counts: { base: number; tuned: number }
}

interface AudioJobFile {
  displayPath: string
  kind: MediaKind
  sizeBytes: number
}

interface AudioJobResult {
  candidateCount: number
  removedCandidateCount: number
  fileCount: number
  elapsedSeconds: number | null
  actualDevice: string | null
  referenceSet: AudioReferenceSet | null
  warnings: string[]
  reportPath: string | null
  scoreCache: AudioScoreCache | null
}

interface AudioJobItem {
  jobId: string
  status: JobStatus
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  files: AudioJobFile[]
  spaces: EmbeddingSpace[]
  lowThreshold: number
  highThreshold: number
  minIntervalMs: number
  maxIntervalMs: number
  device: InferenceDevice
  progress: { completedFiles: number; totalFiles: number }
  result: AudioJobResult | null
  errorCode: string | null
  error: string | null
}

interface AnalyzePayload {
  files: string[]
  spaces: EmbeddingSpace[]
  lowThreshold: number
  highThreshold: number
  minIntervalMs: number
  maxIntervalMs: number
  device: InferenceDevice
}

interface FieldErrors {
  files: string
  spaces: string
  lowThreshold: string
  highThreshold: string
  minIntervalMs: string
  maxIntervalMs: string
  device: string
}

interface ApiFailure {
  message: string
  code: string
  status: number | null
}

interface TrackedJobRecord {
  jobId: string
}

const auth = useAuthStore()
const isSuperAdmin = computed(() => auth.user?.roleCode === 'super_admin')

const CANDIDATE_FETCH_LIMIT = 500
const POLL_INTERVAL_MS = 1200
const RANGE_END_GUARD_MS = 15
const REQUEST_TIMEOUT_MS = 20_000
const SCAN_TIMEOUT_MS = 120_000
const ANALYZE_TIMEOUT_MS = 60_000
const MIN_INTERVAL_FLOOR_MS = 1
/** 后端 analyzeSchema 固定约束：最长区间不得小于模型窗长 3000 ms。 */
const MIN_MAX_INTERVAL_MS = 3000
const ABSOLUTE_INTERVAL_CEILING_MS = 3_600_000
const TRACKED_JOB_STORAGE_KEY = 'nine-axis-label.audio.tracked-job'
const AUDIO_FILE_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac']
const QUEUE_FALLBACK_NOTE = '音频分析队列只在 API 进程内存在；API 重启会丢失排队/运行中的任务，已写入的候选保留在数据库。'
const REFERENCE_FALLBACK_WARNING = '当前使用临时参考集，不是正式参考集；阈值尚未完成正式校准，本轮不自动发布、不自动丢弃。'
const FIELD_ORDER: FieldKey[] = ['files', 'spaces', 'lowThreshold', 'highThreshold', 'minIntervalMs', 'maxIntervalMs', 'device']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  return typeof value === 'string' ? value : ''
}

function readNullableString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' ? value : null
}

function readNumber(source: Record<string, unknown>, key: string, fallback: number): number {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function readPositiveInt(source: Record<string, unknown>, key: string, fallback: number): number {
  const value = readNumber(source, key, fallback)
  return value > 0 ? Math.floor(value) : fallback
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
}

function normalizeSpace(value: unknown): EmbeddingSpace | null {
  return value === 'base' || value === 'tuned' ? value : null
}

function normalizeSpaces(value: unknown): EmbeddingSpace[] {
  if (!Array.isArray(value)) return []
  const result: EmbeddingSpace[] = []
  for (const item of value) {
    const space = normalizeSpace(item)
    if (space && !result.includes(space)) result.push(space)
  }
  return result
}

function normalizeDevice(value: unknown): InferenceDevice | null {
  return value === 'cuda' || value === 'cpu' ? value : null
}

function normalizeDevices(value: unknown): InferenceDevice[] {
  if (!Array.isArray(value)) return []
  const result: InferenceDevice[] = []
  for (const item of value) {
    const device = normalizeDevice(item)
    if (device && !result.includes(device)) result.push(device)
  }
  return result
}

function normalizeMediaKind(value: unknown): MediaKind | null {
  return value === 'video' || value === 'audio' ? value : null
}

function normalizeJobStatus(value: unknown): JobStatus {
  if (value === 'queued' || value === 'running' || value === 'completed' || value === 'failed') return value
  return 'failed'
}

function parseReferenceSet(raw: unknown): AudioReferenceSet | null {
  if (!isRecord(raw)) return null
  const status = readString(raw, 'status').trim() || 'unknown'
  const label = readString(raw, 'label').trim() || '未命名参考集'
  const warning = readString(raw, 'warning').trim()
  return {
    status,
    isOfficialReferenceSet: raw.isOfficialReferenceSet === true,
    label,
    count: Math.max(0, Math.floor(readNumber(raw, 'count', 0))),
    warning: warning !== '' ? warning : null,
  }
}

function parseScanFile(raw: unknown): AudioScanFile | null {
  if (!isRecord(raw)) return null
  const path = readString(raw, 'path').trim()
  if (path === '') return null
  const displayPath = readString(raw, 'displayPath').trim() || path
  const name = readString(raw, 'name').trim() || path.split(/[\\/]/).pop() || path
  const rawExtension = readString(raw, 'extension').trim().toLowerCase()
  const extension = rawExtension !== '' ? rawExtension : name.includes('.') ? `.${name.split('.').pop() ?? ''}`.toLowerCase() : ''
  const kind = normalizeMediaKind(raw.kind) ?? (AUDIO_FILE_EXTENSIONS.includes(extension) ? 'audio' : 'video')
  return {
    path,
    displayPath,
    name,
    extension,
    kind,
    sizeBytes: Math.max(0, readNumber(raw, 'sizeBytes', 0)),
  }
}

function parseCandidate(raw: unknown): AudioCandidateItem | null {
  if (!isRecord(raw)) return null
  const audioId = readString(raw, 'audioId').trim()
  const embeddingSpace = normalizeSpace(raw.embeddingSpace)
  const startMs = readNumber(raw, 'startMs', Number.NaN)
  const endMs = readNumber(raw, 'endMs', Number.NaN)
  const score = readNumber(raw, 'score', Number.NaN)
  if (audioId === '' || embeddingSpace === null || !Number.isFinite(startMs) || !Number.isFinite(endMs) || !Number.isFinite(score)) return null
  return {
    audioId,
    sourceDisplayPath: readString(raw, 'sourceDisplayPath').trim() || '（未提供来源展示路径）',
    startMs,
    endMs,
    score,
    embeddingSpace,
    mediaKind: normalizeMediaKind(raw.mediaKind) ?? 'video',
    previewUrl: readString(raw, 'previewUrl'),
    createdAt: readString(raw, 'createdAt'),
  }
}

function parseJobFile(raw: unknown): AudioJobFile | null {
  if (!isRecord(raw)) return null
  return {
    displayPath: readString(raw, 'displayPath').trim() || '（未提供展示路径）',
    kind: normalizeMediaKind(raw.kind) ?? 'video',
    sizeBytes: Math.max(0, readNumber(raw, 'sizeBytes', 0)),
  }
}

function parseJobResult(raw: Record<string, unknown>): AudioJobResult {
  const scoreCacheRaw = isRecord(raw.scoreCache) ? raw.scoreCache : null
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((item): item is string => typeof item === 'string') : []
  return {
    candidateCount: Math.max(0, Math.floor(readNumber(raw, 'candidateCount', 0))),
    removedCandidateCount: Math.max(0, Math.floor(readNumber(raw, 'removedCandidateCount', 0))),
    fileCount: Math.max(0, Math.floor(readNumber(raw, 'fileCount', 0))),
    elapsedSeconds: typeof raw.elapsedSeconds === 'number' && Number.isFinite(raw.elapsedSeconds) ? raw.elapsedSeconds : null,
    actualDevice: readNullableString(raw, 'actualDevice'),
    referenceSet: parseReferenceSet(raw.referenceSet),
    warnings,
    reportPath: readNullableString(raw, 'reportPath'),
    scoreCache: scoreCacheRaw
      ? {
          hits: Math.max(0, Math.floor(readNumber(scoreCacheRaw, 'hits', 0))),
          misses: Math.max(0, Math.floor(readNumber(scoreCacheRaw, 'misses', 0))),
        }
      : null,
  }
}

function parseJob(raw: unknown): AudioJobItem | null {
  if (!isRecord(raw)) return null
  const jobId = readString(raw, 'jobId').trim()
  if (jobId === '') return null
  const progressRaw = isRecord(raw.progress) ? raw.progress : {}
  const files = Array.isArray(raw.files) ? raw.files.map(parseJobFile).filter((item): item is AudioJobFile => item !== null) : []
  const resultRaw = isRecord(raw.result) ? raw.result : null
  return {
    jobId,
    status: normalizeJobStatus(raw.status),
    createdAt: readString(raw, 'createdAt'),
    startedAt: readNullableString(raw, 'startedAt'),
    finishedAt: readNullableString(raw, 'finishedAt'),
    files,
    spaces: normalizeSpaces(raw.spaces),
    lowThreshold: readNumber(raw, 'lowThreshold', 0),
    highThreshold: readNumber(raw, 'highThreshold', 0),
    minIntervalMs: readNumber(raw, 'minIntervalMs', 0),
    maxIntervalMs: readNumber(raw, 'maxIntervalMs', 0),
    device: normalizeDevice(raw.device) ?? 'cuda',
    progress: {
      completedFiles: Math.max(0, Math.floor(readNumber(progressRaw, 'completedFiles', 0))),
      totalFiles: Math.max(0, Math.floor(readNumber(progressRaw, 'totalFiles', files.length))),
    },
    result: resultRaw ? parseJobResult(resultRaw) : null,
    errorCode: readNullableString(raw, 'errorCode'),
    error: readNullableString(raw, 'error'),
  }
}

function extractWorkbenchConfig(raw: unknown): AudioWorkbenchConfig | null {
  const target = isRecord(raw) && isRecord(raw.config) && !('allowedRoots' in raw) ? raw.config : raw
  if (!isRecord(target) || !Array.isArray(target.allowedRoots)) return null
  const defaultsRaw = isRecord(target.defaults) ? target.defaults : {}
  const limitsRaw = isRecord(target.limits) ? target.limits : {}
  const queueRaw = isRecord(target.queue) ? target.queue : {}
  const spacesRaw = normalizeSpaces(target.spaces)
  const spaces: EmbeddingSpace[] = spacesRaw.length > 0 ? spacesRaw : ['base', 'tuned']
  const devicesRaw = normalizeDevices(target.devices)
  const devices: InferenceDevice[] = devicesRaw.length > 0 ? devicesRaw : ['cuda', 'cpu']
  const defaultsSpaces = normalizeSpaces(defaultsRaw.spaces).filter((space) => spaces.includes(space))
  const defaultDeviceRaw = normalizeDevice(target.defaultDevice) ?? 'cuda'
  const defaultsDeviceRaw = normalizeDevice(defaultsRaw.device) ?? defaultDeviceRaw
  const defaultDevice = devices.includes(defaultDeviceRaw) ? defaultDeviceRaw : devices[0] ?? 'cuda'
  const referenceSet = parseReferenceSet(target.referenceSet) ?? {
    status: 'unknown',
    isOfficialReferenceSet: false,
    label: '未提供参考集信息',
    count: 0,
    warning: REFERENCE_FALLBACK_WARNING,
  }
  return {
    allowedRoots: readStringArray(target.allowedRoots),
    supportedExtensions: readStringArray(target.supportedExtensions),
    spaces,
    devices,
    defaultDevice,
    defaults: {
      spaces: defaultsSpaces.length > 0 ? defaultsSpaces : [...spaces],
      lowThreshold: readNumber(defaultsRaw, 'lowThreshold', 0.4),
      highThreshold: readNumber(defaultsRaw, 'highThreshold', 0.7),
      minIntervalMs: readNumber(defaultsRaw, 'minIntervalMs', 3000),
      maxIntervalMs: readNumber(defaultsRaw, 'maxIntervalMs', 30000),
      device: devices.includes(defaultsDeviceRaw) ? defaultsDeviceRaw : defaultDevice,
    },
    limits: {
      maxFiles: readPositiveInt(limitsRaw, 'maxFiles', 1000),
      maxMinIntervalMs: readPositiveInt(limitsRaw, 'maxMinIntervalMs', 1),
      maxMaxIntervalMs: readPositiveInt(limitsRaw, 'maxMaxIntervalMs', ABSOLUTE_INTERVAL_CEILING_MS),
      thresholdMin: readNumber(limitsRaw, 'thresholdMin', 0),
      thresholdMax: readNumber(limitsRaw, 'thresholdMax', 1),
    },
    referenceSet,
    queue: {
      concurrency: readPositiveInt(queueRaw, 'concurrency', 1),
      note: readString(queueRaw, 'note').trim() || QUEUE_FALLBACK_NOTE,
    },
  }
}

function extractScanResponse(raw: unknown): ScanPayload | null {
  const target = isRecord(raw) && !Array.isArray(raw.files) && isRecord(raw.data) ? raw.data : raw
  if (!isRecord(target) || !Array.isArray(target.files)) return null
  const files = target.files.map(parseScanFile).filter((item): item is AudioScanFile => item !== null)
  return {
    folder: readString(target, 'folder').trim(),
    files,
    total: Math.max(0, Math.floor(readNumber(target, 'total', files.length))),
    maxFiles: typeof target.maxFiles === 'number' && Number.isFinite(target.maxFiles) ? Math.floor(target.maxFiles) : null,
    message: readString(target, 'message').trim(),
  }
}

function extractCandidatesResponse(raw: unknown): AudioCandidatesPayload | null {
  const target = isRecord(raw) && !('candidates' in raw) && isRecord(raw.data) ? raw.data : raw
  if (!isRecord(target) || !Array.isArray(target.candidates)) return null
  const candidates = target.candidates.map(parseCandidate).filter((item): item is AudioCandidateItem => item !== null)
  const countsRaw = isRecord(target.counts) ? target.counts : {}
  return {
    candidates,
    total: Math.max(0, Math.floor(readNumber(target, 'total', candidates.length))),
    limit: Math.max(1, Math.floor(readNumber(target, 'limit', CANDIDATE_FETCH_LIMIT))),
    offset: Math.max(0, Math.floor(readNumber(target, 'offset', 0))),
    counts: {
      base: Math.max(0, Math.floor(readNumber(countsRaw, 'base', 0))),
      tuned: Math.max(0, Math.floor(readNumber(countsRaw, 'tuned', 0))),
    },
  }
}

function extractJobsResponse(raw: unknown): AudioJobItem[] | null {
  let list: unknown[] | null = null
  if (Array.isArray(raw)) list = raw
  else if (isRecord(raw)) {
    if (Array.isArray(raw.jobs)) list = raw.jobs
    else if (isRecord(raw.jobs) && Array.isArray(raw.jobs.items)) list = raw.jobs.items
    else if (Array.isArray(raw.items)) list = raw.items
  }
  if (list === null) return null
  return list.map(parseJob).filter((job): job is AudioJobItem => job !== null)
}

function extractJobPayload(raw: unknown): AudioJobItem | null {
  if (isRecord(raw) && isRecord(raw.job)) return parseJob(raw.job)
  return parseJob(raw)
}

function sortJobs(list: AudioJobItem[]): AudioJobItem[] {
  return [...list].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt)
    const rightTime = Date.parse(right.createdAt)
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return rightTime - leftTime
    return 0
  })
}

function apiFailure(cause: unknown, fallback: string): ApiFailure {
  if (axios.isAxiosError(cause)) {
    const status = cause.response?.status ?? null
    const payload: unknown = cause.response?.data
    let message = ''
    let code = ''
    if (isRecord(payload)) {
      const rawMessage = readString(payload, 'message').trim()
      if (rawMessage !== '') message = rawMessage
      const rawCode = readString(payload, 'error').trim() || readString(payload, 'code').trim()
      if (rawCode !== '') code = rawCode
    }
    if (message !== '') return { message, code, status }
    if (code !== '') return { message: `${fallback}（${code}）`, code, status }
    if (status !== null) return { message: `${fallback}（HTTP ${status}）`, code: '', status }
    return { message: '无法连接后端，请确认 API 服务已启动。', code: '', status: null }
  }
  if (cause instanceof Error && cause.message.trim() !== '') return { message: cause.message, code: '', status: null }
  return { message: fallback, code: '', status: null }
}

function formatScore(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : '—'
}

function formatThreshold(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '—'
}

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return String(Number(value.toFixed(4)))
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const totalMs = Math.round(ms)
  const minutes = Math.floor(totalMs / 60_000)
  const seconds = Math.floor((totalMs % 60_000) / 1000)
  const millis = totalMs % 1000
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  return `${(ms / 1000).toFixed(3).replace(/\.?0+$/, '')} 秒`
}

function formatMilliseconds(ms: number): string {
  return Number.isFinite(ms) ? `${ms} ms` : '—'
}

function formatDateTime(value: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { hour12: false })
}

function elapsedSecondsText(value: number | null): string {
  return value !== null && Number.isFinite(value) ? `${value.toFixed(2)} 秒` : '—'
}

function fileSizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Math.round(bytes)} B`
}

function shortJobId(jobId: string): string {
  if (jobId.length <= 18) return jobId
  return `${jobId.slice(0, 8)}…${jobId.slice(-6)}`
}

function jobStatusLabel(status: JobStatus): string {
  if (status === 'queued') return '排队中'
  if (status === 'running') return '运行中'
  if (status === 'completed') return '已完成'
  return '失败'
}

function jobProgressPercent(job: AudioJobItem): number {
  const total = job.progress.totalFiles
  if (!Number.isFinite(total) || total <= 0) return 0
  const ratio = job.progress.completedFiles / total
  return Math.min(100, Math.max(0, Math.round(ratio * 100)))
}

function mediaKindLabel(kind: MediaKind): string {
  return kind === 'audio' ? '音频' : '视频'
}

function spaceShortLabel(space: EmbeddingSpace): string {
  return space === 'base' ? 'base · 冻结 BEATs' : 'tuned · 微调狗头'
}

function spaceOptionTitle(space: EmbeddingSpace): string {
  return space === 'base' ? 'base · 冻结 BEATs' : 'tuned · 微调狗头'
}

function spaceOptionDesc(space: EmbeddingSpace): string {
  return space === 'base' ? '冻结 BEATs 特征空间（768 维）' : '微调狗头特征空间（768 维）'
}

function deviceOptionTitle(device: InferenceDevice): string {
  return device === 'cuda' ? 'GPU（cuda）' : 'CPU（cpu）'
}

function deviceOptionDesc(device: InferenceDevice): string {
  return device === 'cuda' ? '默认；调用 CUDA 推理，不可用时任务明确失败' : '显式选择时使用 CPU 推理（速度较慢）'
}

function jobSpacesText(job: AudioJobItem): string {
  return job.spaces.length > 0 ? job.spaces.map((space) => spaceShortLabel(space)).join(' + ') : '—'
}

function scoreCacheText(cache: AudioScoreCache | null): string {
  if (!cache) return '—（未返回）'
  return `命中 ${cache.hits} · 未命中 ${cache.misses}`
}

function referenceSetResultText(referenceSet: AudioReferenceSet | null): string {
  if (!referenceSet) return '—（未返回）'
  const official = referenceSet.isOfficialReferenceSet ? '正式参考集' : '临时参考集'
  const warning = referenceSet.warning ? `；警告：${referenceSet.warning}` : ''
  return `${referenceSet.label} · ${referenceSet.count} 条 · ${official}（status: ${referenceSet.status}）${warning}`
}

function readPersistedTrackedJob(): TrackedJobRecord | null {
  try {
    const raw = window.sessionStorage.getItem(TRACKED_JOB_STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    const jobId = readString(parsed, 'jobId').trim()
    return jobId !== '' ? { jobId } : null
  } catch {
    return null
  }
}

function persistTrackedJob(jobId: string): void {
  try {
    window.sessionStorage.setItem(TRACKED_JOB_STORAGE_KEY, JSON.stringify({ jobId }))
  } catch {
    // 会话存储不可用时只影响“刷新后识别任务丢失”，不影响当前轮询。
  }
}

function clearPersistedTrackedJob(): void {
  try {
    window.sessionStorage.removeItem(TRACKED_JOB_STORAGE_KEY)
  } catch {
    // 同上。
  }
}


// ---------- 页面状态 ----------
const config = ref<AudioWorkbenchConfig | null>(null)
const configLoading = ref(false)
const configError = ref('')
let configRequestId = 0
let defaultsApplied = false

// 扫描
const folderInput = ref('')
const scanning = ref(false)
const scanFiles = ref<AudioScanFile[]>([])
const selectedPaths = ref<string[]>([])
const scannedFolder = ref('')
const scanError = ref('')
let scanRequestId = 0
const selectedPathSet = computed(() => new Set(selectedPaths.value))
const selectedFiles = computed(() => scanFiles.value.filter((file) => selectedPathSet.value.has(file.path)))
const selectedFileCount = computed(() => selectedFiles.value.length)

// 参数表单：输入先保留字符串，提交时统一解析校验。
const selectedSpaces = ref<EmbeddingSpace[]>(['base', 'tuned'])
const lowThresholdInput = ref('0.40')
const highThresholdInput = ref('0.70')
const minIntervalInput = ref('3000')
const maxIntervalInput = ref('30000')
const device = ref<InferenceDevice>('cuda')
const fieldErrors = reactive<FieldErrors>({
  files: '',
  spaces: '',
  lowThreshold: '',
  highThreshold: '',
  minIntervalMs: '',
  maxIntervalMs: '',
  device: '',
})
const submitting = ref(false)
const submitError = ref('')

// 候选列表
const candidates = ref<AudioCandidateItem[]>([])
const candidatesLoading = ref(false)
const candidatesError = ref('')
const candidatesTotal = ref(0)
const candidatesOffset = ref(0)
const candidateLimitUsed = ref(CANDIDATE_FETCH_LIMIT)
const candidateCounts = ref<{ base: number; tuned: number }>({ base: 0, tuned: 0 })
const spaceFilter = ref<SpaceFilter>('all')
let candidateRequestId = 0

// 内存任务与轮询
const jobs = ref<AudioJobItem[]>([])
const jobsLoading = ref(false)
const jobsError = ref('')
const selectedJobId = ref<string | null>(null)
const pollJobId = ref<string | null>(null)
const pollError = ref('')
const pollRetryJobId = ref<string | null>(null)
const lostJobNotice = ref('')
const jobNotice = ref('')
let jobsRequestId = 0
let pollSequence = 0
let pollTimer: number | null = null
let trackedJobChecked = false

// 区间预览
const previewCandidate = ref<AudioCandidateItem | null>(null)
const mediaSrc = ref('')
const mediaEl = ref<HTMLMediaElement | null>(null)
const mediaReady = ref(false)
const mediaLoading = ref(false)
const mediaError = ref(false)
const autoPlayBlocked = ref(false)
const rangeReached = ref(false)
const previewCurrentMs = ref(0)
let previewRequestId = 0

let disposed = false
let initialized = false

// ---------- 派生状态 ----------
const allowedRoots = computed(() => config.value?.allowedRoots ?? [])
const supportedExtensions = computed(() => config.value?.supportedExtensions ?? [])
const configSpaces = computed(() => config.value?.spaces ?? [])
const configDevices = computed(() => config.value?.devices ?? [])
const maxFiles = computed(() => config.value?.limits.maxFiles ?? 1000)
const thresholdMin = computed(() => config.value?.limits.thresholdMin ?? 0)
const thresholdMax = computed(() => config.value?.limits.thresholdMax ?? 1)
const queueNote = computed(() => config.value?.queue.note || QUEUE_FALLBACK_NOTE)
const queueConcurrency = computed(() => config.value?.queue.concurrency ?? 1)

/** 区间边界：后端当前将 limits.maxMinIntervalMs 用作最短区间下限（值 1）；只有它不小于默认最短区间时才按最短区间上限采用，避免阻断默认 3000 ms。 */
const intervalBounds = computed(() => {
  const cfg = config.value
  if (!cfg) {
    return {
      minFloor: MIN_INTERVAL_FLOOR_MS,
      minCeil: ABSOLUTE_INTERVAL_CEILING_MS,
      maxFloor: MIN_MAX_INTERVAL_MS,
      maxCeil: ABSOLUTE_INTERVAL_CEILING_MS,
    }
  }
  const totalCeil = cfg.limits.maxMaxIntervalMs >= MIN_MAX_INTERVAL_MS ? cfg.limits.maxMaxIntervalMs : ABSOLUTE_INTERVAL_CEILING_MS
  const rawMinLimit = cfg.limits.maxMinIntervalMs
  const minCeil = rawMinLimit >= cfg.defaults.minIntervalMs && rawMinLimit >= MIN_INTERVAL_FLOOR_MS ? rawMinLimit : totalCeil
  return { minFloor: MIN_INTERVAL_FLOOR_MS, minCeil, maxFloor: MIN_MAX_INTERVAL_MS, maxCeil: totalCeil }
})

const defaultThresholdLabel = computed(() => {
  const defaults = config.value?.defaults
  if (!defaults) return '0.40 / 0.70'
  return `${formatThreshold(defaults.lowThreshold)} / ${formatThreshold(defaults.highThreshold)}`
})

const referenceIsOfficial = computed(() => config.value?.referenceSet.isOfficialReferenceSet === true)
const referenceLabel = computed(() => config.value?.referenceSet.label ?? '')
const referenceCount = computed(() => config.value?.referenceSet.count ?? 0)
const referenceStatus = computed(() => config.value?.referenceSet.status ?? '')
const referenceWarningText = computed(() => {
  const referenceSet = config.value?.referenceSet
  if (!referenceSet) return ''
  const warning = referenceSet.warning?.trim() ?? ''
  if (warning !== '') return warning
  if (!referenceSet.isOfficialReferenceSet) return REFERENCE_FALLBACK_WARNING
  return ''
})
const showReferenceWarning = computed(() => config.value !== null && (referenceWarningText.value !== '' || !referenceIsOfficial.value))

const selectedSpacesSummary = computed(() => {
  if (selectedSpaces.value.length === 0) return '未选择'
  return selectedSpaces.value.map((space) => spaceShortLabel(space)).join(' + ')
})


const candidateCountAll = computed(() => candidateCounts.value.base + candidateCounts.value.tuned)
const candidatesHasMore = computed(() => candidatesTotal.value > candidates.value.length)
const candidatesRemaining = computed(() => Math.max(0, candidatesTotal.value - candidates.value.length))
const spaceFilterLabel = computed(() => (spaceFilter.value === 'all' ? '全部空间' : spaceShortLabel(spaceFilter.value)))

const hasActiveJob = computed(() => jobs.value.some((job) => job.status === 'queued' || job.status === 'running'))
const selectedJob = computed<AudioJobItem | null>(() => {
  if (selectedJobId.value === null) return null
  return jobs.value.find((job) => job.jobId === selectedJobId.value) ?? null
})
const isTrackingSelectedJob = computed(() => selectedJob.value !== null && pollJobId.value === selectedJob.value.jobId)

const defaultIntervalLabel = computed(() => {
  const defaults = config.value?.defaults
  if (!defaults) return '3000 / 30000 ms'
  return `${formatCompactNumber(defaults.minIntervalMs)} / ${formatCompactNumber(defaults.maxIntervalMs)} ms`
})

const submitDisabled = computed(() => submitting.value || hasActiveJob.value || config.value === null || jobsLoading.value)
const submitButtonText = computed(() => (submitting.value ? '正在提交…' : '提交分析任务'))
const submitBlockedHint = computed(() => {
  if (submitting.value) return '正在提交分析任务，请稍候…'
  if (hasActiveJob.value) return '已有排队或运行中的分析任务，完成或失败后才能再次提交。'
  if (config.value === null) return configLoading.value ? '正在读取音频工作台配置，暂不能提交。' : '音频工作台配置尚未加载，暂不能提交分析；请先重试读取配置。'
  if (jobsLoading.value) return '正在读取内存任务列表，确认是否存在排队/运行中的任务…'
  return ''
})

const rangeProgressPercent = computed(() => {
  const candidate = previewCandidate.value
  if (!candidate) return 0
  const duration = candidate.endMs - candidate.startMs
  if (!Number.isFinite(duration) || duration <= 0) return 0
  const current = Math.min(candidate.endMs, Math.max(candidate.startMs, previewCurrentMs.value))
  return Math.min(100, Math.max(0, Math.round(((current - candidate.startMs) / duration) * 100)))
})


// ---------- 配置加载 ----------
function formatThresholdInput(value: number, fallback: string): string {
  if (!Number.isFinite(value)) return fallback
  const text = String(value)
  return /^\d+(\.\d{1,2})?$/.test(text) ? value.toFixed(2) : text
}

function applyConfigDefaults(cfg: AudioWorkbenchConfig): void {
  const spaces = cfg.defaults.spaces.filter((space) => cfg.spaces.includes(space))
  selectedSpaces.value = spaces.length > 0 ? spaces : [...cfg.spaces]
  lowThresholdInput.value = formatThresholdInput(cfg.defaults.lowThreshold, '0.40')
  highThresholdInput.value = formatThresholdInput(cfg.defaults.highThreshold, '0.70')
  minIntervalInput.value = Number.isFinite(cfg.defaults.minIntervalMs) ? String(Math.round(cfg.defaults.minIntervalMs)) : '3000'
  maxIntervalInput.value = Number.isFinite(cfg.defaults.maxIntervalMs) ? String(Math.round(cfg.defaults.maxIntervalMs)) : '30000'
  device.value = cfg.devices.includes(cfg.defaults.device) ? cfg.defaults.device : cfg.devices[0] ?? 'cuda'
}

async function loadConfig(): Promise<void> {
  if (disposed || !isSuperAdmin.value) return
  const requestId = ++configRequestId
  configLoading.value = true
  configError.value = ''
  try {
    const response = await http.get<unknown>('/audio/config', { timeout: REQUEST_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value || requestId !== configRequestId) return
    const parsed = extractWorkbenchConfig(response.data)
    if (!parsed) {
      configError.value = '音频工作台配置响应格式不正确，请稍后重试。'
      return
    }
    config.value = parsed
    if (!defaultsApplied) {
      applyConfigDefaults(parsed)
      defaultsApplied = true
    }
  } catch (cause) {
    if (disposed || !isSuperAdmin.value || requestId !== configRequestId) return
    configError.value = apiFailure(cause, '读取音频工作台配置失败，请稍后重试。').message
  } finally {
    if (!disposed && requestId === configRequestId) configLoading.value = false
  }
}

// ---------- 扫描 ----------
function onFolderInput(): void {
  scanError.value = ''
  fieldErrors.files = ''
}

function applyAllowedRoot(root: string): void {
  if (scanning.value) return
  folderInput.value = root
  scanError.value = ''
  fieldErrors.files = ''
}

function toggleFile(path: string, event: Event): void {
  const input = event.target as HTMLInputElement
  const next = new Set(selectedPaths.value)
  if (input.checked) next.add(path)
  else next.delete(path)
  selectedPaths.value = scanFiles.value.filter((file) => next.has(file.path)).map((file) => file.path)
  fieldErrors.files = ''
}

function selectAllFiles(): void {
  selectedPaths.value = scanFiles.value.map((file) => file.path)
  fieldErrors.files = ''
}

function deselectAllFiles(): void {
  selectedPaths.value = []
  fieldErrors.files = ''
}

function clearScanResults(): void {
  scanFiles.value = []
  selectedPaths.value = []
  scannedFolder.value = ''
  scanError.value = ''
  fieldErrors.files = ''
}

async function runScan(): Promise<void> {
  if (disposed || !isSuperAdmin.value || scanning.value) return
  scanError.value = ''
  fieldErrors.files = ''
  const folder = folderInput.value.trim()
  if (folder === '') {
    scanError.value = '请先填写受管文件夹路径。'
    document.getElementById('audio-scan-folder')?.focus()
    return
  }
  scanFiles.value = []
  selectedPaths.value = []
  scannedFolder.value = ''
  scanning.value = true
  const requestId = ++scanRequestId
  try {
    const response = await http.post<unknown>('/audio/scan', { folder }, { timeout: SCAN_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value || requestId !== scanRequestId) return
    const parsed = extractScanResponse(response.data)
    if (!parsed) {
      scanError.value = '扫描接口返回格式不正确，请稍后重试。'
      return
    }
    scannedFolder.value = parsed.folder || folder
    scanFiles.value = parsed.files
    selectedPaths.value = parsed.files.map((file) => file.path)
    if (parsed.files.length === 0) {
      scanError.value = parsed.message || '该文件夹内没有受支持的视频或音频文件；请检查路径或换一个文件夹。'
    }
  } catch (cause) {
    if (disposed || !isSuperAdmin.value || requestId !== scanRequestId) return
    scanError.value = apiFailure(cause, '扫描文件夹失败，请检查路径后重试。').message
  } finally {
    if (!disposed && requestId === scanRequestId) scanning.value = false
  }
}

// ---------- 参数与校验 ----------
function resetFieldErrors(): void {
  for (const key of FIELD_ORDER) fieldErrors[key] = ''
}

function clearFieldError(key: FieldKey): void {
  fieldErrors[key] = ''
}

function toggleSpace(space: EmbeddingSpace, event: Event): void {
  const input = event.target as HTMLInputElement
  const next = new Set(selectedSpaces.value)
  if (input.checked) next.add(space)
  else next.delete(space)
  selectedSpaces.value = configSpaces.value.filter((item) => next.has(item))
  fieldErrors.spaces = ''
}

function onThresholdInput(key: 'lowThreshold' | 'highThreshold', event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (key === 'lowThreshold') lowThresholdInput.value = value
  else highThresholdInput.value = value
  fieldErrors[key] = ''
}

function onIntervalInput(key: 'minIntervalMs' | 'maxIntervalMs', event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (key === 'minIntervalMs') minIntervalInput.value = value
  else maxIntervalInput.value = value
  fieldErrors[key] = ''
}

function parseNumberInput(raw: string): number | null {
  const text = raw.trim()
  if (text === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function parseIntegerInput(raw: string): number | null {
  const text = raw.trim()
  if (!/^-?\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

async function focusFirstInvalidField(): Promise<void> {
  await nextTick()
  if (disposed) return
  const firstKey = FIELD_ORDER.find((key) => fieldErrors[key] !== '')
  if (!firstKey) return
  let targetId = 'audio-max-interval'
  if (firstKey === 'files') targetId = 'audio-files-error'
  else if (firstKey === 'spaces') targetId = `audio-space-${configSpaces.value[0] ?? 'base'}`
  else if (firstKey === 'device') targetId = `audio-device-${configDevices.value[0] ?? 'cuda'}`
  else if (firstKey === 'lowThreshold') targetId = 'audio-low-threshold'
  else if (firstKey === 'highThreshold') targetId = 'audio-high-threshold'
  else if (firstKey === 'minIntervalMs') targetId = 'audio-min-interval'
  const target = document.getElementById(targetId)
  if (!(target instanceof HTMLElement)) return
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'center' })
}

function validateAnalyzeForm(): AnalyzePayload | null {
  const cfg = config.value
  resetFieldErrors()
  submitError.value = ''
  if (!cfg) {
    submitError.value = '音频工作台配置尚未加载，暂时无法提交分析。'
    return null
  }
  const files = selectedFiles.value.map((file) => file.path)
  if (files.length === 0) {
    fieldErrors.files = '请先扫描文件夹并至少选择一个待分析文件。'
  } else if (files.length > cfg.limits.maxFiles) {
    fieldErrors.files = `单次分析最多 ${cfg.limits.maxFiles} 个文件，当前已选 ${files.length} 个。`
  }
  const spaces = cfg.spaces.filter((space) => selectedSpaces.value.includes(space))
  if (spaces.length === 0) {
    fieldErrors.spaces = '请至少勾选一个 Embedding 空间（base 冻结 BEATs 或 tuned 微调狗头）。'
  }
  const low = parseNumberInput(lowThresholdInput.value)
  const high = parseNumberInput(highThresholdInput.value)
  if (low === null) {
    fieldErrors.lowThreshold = '请输入有效的低阈值数字。'
  } else if (low < cfg.limits.thresholdMin || low > cfg.limits.thresholdMax) {
    fieldErrors.lowThreshold = `低阈值需在 ${formatCompactNumber(cfg.limits.thresholdMin)} – ${formatCompactNumber(cfg.limits.thresholdMax)} 之间。`
  }
  if (high === null) {
    fieldErrors.highThreshold = '请输入有效的高阈值数字。'
  } else if (high < cfg.limits.thresholdMin || high > cfg.limits.thresholdMax) {
    fieldErrors.highThreshold = `高阈值需在 ${formatCompactNumber(cfg.limits.thresholdMin)} – ${formatCompactNumber(cfg.limits.thresholdMax)} 之间。`
  }
  if (fieldErrors.lowThreshold === '' && fieldErrors.highThreshold === '' && low !== null && high !== null && low >= high) {
    fieldErrors.highThreshold = '低阈值必须严格小于高阈值；低于低阈值不写候选。'
  }
  const bounds = intervalBounds.value
  const minMs = parseIntegerInput(minIntervalInput.value)
  const maxMs = parseIntegerInput(maxIntervalInput.value)
  if (minMs === null) {
    fieldErrors.minIntervalMs = `最短区间需为 ${bounds.minFloor} – ${bounds.minCeil} 的整数毫秒。`
  } else if (minMs < bounds.minFloor) {
    fieldErrors.minIntervalMs = `最短区间至少 ${bounds.minFloor} 毫秒。`
  } else if (minMs > bounds.minCeil) {
    fieldErrors.minIntervalMs = `最短区间不能超过 ${bounds.minCeil} 毫秒。`
  }
  if (maxMs === null) {
    fieldErrors.maxIntervalMs = `最长区间需为 ${bounds.maxFloor} – ${bounds.maxCeil} 的整数毫秒。`
  } else if (maxMs < bounds.maxFloor) {
    fieldErrors.maxIntervalMs = `最长区间不能小于 ${bounds.maxFloor} 毫秒（模型窗长）。`
  } else if (maxMs > bounds.maxCeil) {
    fieldErrors.maxIntervalMs = `最长区间不能超过 ${bounds.maxCeil} 毫秒。`
  }
  if (fieldErrors.minIntervalMs === '' && fieldErrors.maxIntervalMs === '' && minMs !== null && maxMs !== null && minMs > maxMs) {
    fieldErrors.maxIntervalMs = '最短区间不能大于最长区间。'
  }
  if (!cfg.devices.includes(device.value)) {
    fieldErrors.device = '请选择可用的推理设备。'
  }
  const hasError = FIELD_ORDER.some((key) => fieldErrors[key] !== '')
  if (hasError) {
    void focusFirstInvalidField()
    return null
  }
  if (low === null || high === null || minMs === null || maxMs === null) return null
  return {
    files,
    spaces,
    lowThreshold: low,
    highThreshold: high,
    minIntervalMs: minMs,
    maxIntervalMs: maxMs,
    device: device.value,
  }
}

async function submitAnalysis(): Promise<void> {
  if (disposed || !isSuperAdmin.value || submitting.value) return
  if (hasActiveJob.value) {
    submitError.value = '已有排队或运行中的分析任务，请等待其完成或失败后再提交。'
    return
  }
  const payload = validateAnalyzeForm()
  if (!payload) return
  submitting.value = true
  submitError.value = ''
  jobNotice.value = ''
  lostJobNotice.value = ''
  try {
    const response = await http.post<unknown>('/audio/analyze', payload, { timeout: ANALYZE_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value) return
    const job = extractJobPayload(response.data)
    if (!job) {
      submitError.value = '后端未返回有效的分析任务信息，请刷新任务列表确认任务是否已创建。'
      void loadJobs({ silent: true })
      return
    }
    upsertJob(job)
    selectedJobId.value = job.jobId
    if (job.status === 'queued' || job.status === 'running') {
      startPolling(job.jobId)
    } else {
      clearPersistedTrackedJob()
      if (job.status === 'completed') await Promise.all([loadJobs({ silent: true }), loadCandidates()])
      else await loadJobs({ silent: true })
      if (disposed || !isSuperAdmin.value) return
      if (job.status === 'completed') {
        jobNotice.value = candidatesError.value === ''
          ? '任务已完成，候选列表与任务列表已刷新。'
          : '任务已完成，但候选列表刷新失败，请点击“刷新候选”重试。'
      }
    }
  } catch (cause) {
    if (disposed || !isSuperAdmin.value) return
    const failure = apiFailure(cause, '提交分析任务失败，请稍后重试。')
    submitError.value = failure.message
    if (failure.status === 409 || failure.status === 429) void loadJobs({ silent: true })
  } finally {
    if (!disposed) submitting.value = false
  }
}

// ---------- 候选列表 ----------
async function loadCandidates(): Promise<void> {
  if (disposed || !isSuperAdmin.value) return
  const requestId = ++candidateRequestId
  const filter = spaceFilter.value
  candidatesLoading.value = true
  candidatesError.value = ''
  try {
    const params: { limit: number; space?: EmbeddingSpace } = { limit: CANDIDATE_FETCH_LIMIT }
    if (filter !== 'all') params.space = filter
    const response = await http.get<unknown>('/audio/candidates', { params, timeout: REQUEST_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value || requestId !== candidateRequestId || filter !== spaceFilter.value) return
    const parsed = extractCandidatesResponse(response.data)
    if (!parsed) {
      candidates.value = []
      candidatesTotal.value = 0
      candidatesOffset.value = 0
      candidateCounts.value = { base: 0, tuned: 0 }
      candidatesError.value = '候选列表响应格式不正确，请稍后重试。'
      return
    }
    candidates.value = parsed.candidates
    candidatesTotal.value = parsed.total
    candidatesOffset.value = parsed.offset
    candidateLimitUsed.value = parsed.limit
    candidateCounts.value = parsed.counts
  } catch (cause) {
    if (disposed || !isSuperAdmin.value || requestId !== candidateRequestId || filter !== spaceFilter.value) return
    candidates.value = []
    candidatesTotal.value = 0
    candidatesOffset.value = 0
    candidateCounts.value = { base: 0, tuned: 0 }
    candidatesError.value = apiFailure(cause, '读取候选区间失败，请稍后重试。').message
  } finally {
    if (!disposed && requestId === candidateRequestId) candidatesLoading.value = false
  }
}

function refreshCandidates(): void {
  if (candidatesLoading.value) return
  void loadCandidates()
}

function setSpaceFilter(next: SpaceFilter): void {
  if (spaceFilter.value === next) return
  spaceFilter.value = next
  candidates.value = []
  candidatesTotal.value = 0
  candidatesOffset.value = 0
  candidatesError.value = ''
  void loadCandidates()
}

function isPreviewing(candidate: AudioCandidateItem): boolean {
  return previewCandidate.value !== null && previewCandidate.value.audioId === candidate.audioId
}

function candidateAriaLabel(candidate: AudioCandidateItem): string {
  const state = isPreviewing(candidate) ? '当前正在预览，点击从区间起点重听' : '点击预览该区间'
  return `${spaceShortLabel(candidate.embeddingSpace)}，${mediaKindLabel(candidate.mediaKind)}候选，来源 ${candidate.sourceDisplayPath}，区间 ${formatMs(candidate.startMs)} 至 ${formatMs(candidate.endMs)}，时长 ${formatDurationMs(candidate.endMs - candidate.startMs)}，score ${formatScore(candidate.score)}；${state}`
}

// ---------- 内存任务 ----------
function upsertJob(job: AudioJobItem): void {
  jobsError.value = ''
  const index = jobs.value.findIndex((item) => item.jobId === job.jobId)
  if (index >= 0) {
    const next = jobs.value.slice()
    next[index] = job
    jobs.value = sortJobs(next)
  } else {
    jobs.value = sortJobs([job, ...jobs.value])
  }
}

function findActiveJob(): AudioJobItem | null {
  return jobs.value.find((job) => job.status === 'running') ?? jobs.value.find((job) => job.status === 'queued') ?? null
}

function clearPollTimer(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
    pollTimer = null
  }
}

function stopPolling(): void {
  pollSequence += 1
  clearPollTimer()
  pollJobId.value = null
}

function reconcilePersistedTrackedJob(): void {
  const tracked = readPersistedTrackedJob()
  if (!tracked) return
  const existing = jobs.value.find((job) => job.jobId === tracked.jobId)
  if (!existing) {
    clearPersistedTrackedJob()
    lostJobNotice.value = `页面上次跟踪的任务 ${tracked.jobId} 已不在当前内存任务列表中。任务队列只保存在 API 内存中，API 重启后排队/运行中的任务会丢失；已写入的候选仍保留在数据库，可刷新候选列表查看。请重新提交分析。`
    return
  }
  if (existing.status !== 'queued' && existing.status !== 'running') clearPersistedTrackedJob()
}

function ensureActiveJobPolling(): void {
  if (disposed || !isSuperAdmin.value || pollJobId.value !== null) return
  const active = findActiveJob()
  if (!active) return
  if (selectedJobId.value === null) selectedJobId.value = active.jobId
  startPolling(active.jobId)
}

async function loadJobs(options: { silent?: boolean } = {}): Promise<void> {
  if (disposed || !isSuperAdmin.value) return
  const requestId = ++jobsRequestId
  // 若请求期间启动了新的任务轮询，旧快照可能尚未包含新任务，丢弃这次列表结果以避免误判任务丢失或覆盖新任务。
  const pollAtStart = pollJobId.value
  if (!options.silent) jobsLoading.value = true
  jobsError.value = ''
  try {
    const response = await http.get<unknown>('/audio/jobs', { timeout: REQUEST_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value || requestId !== jobsRequestId) return
    if (pollJobId.value !== null && pollJobId.value !== pollAtStart) return
    const parsed = extractJobsResponse(response.data)
    if (parsed === null) {
      if (!options.silent) jobsError.value = '内存任务列表响应格式不正确，请稍后重试。'
      return
    }
    jobs.value = sortJobs(parsed)
    if (selectedJobId.value !== null && !jobs.value.some((job) => job.jobId === selectedJobId.value)) {
      selectedJobId.value = null
    }
    if (!trackedJobChecked) {
      trackedJobChecked = true
      reconcilePersistedTrackedJob()
    }
    if (pollJobId.value !== null && !jobs.value.some((job) => job.jobId === pollJobId.value)) {
      handleLostJob(pollJobId.value, '', false)
    }
    if (pollRetryJobId.value !== null) {
      const retryJob = jobs.value.find((job) => job.jobId === pollRetryJobId.value)
      if (!retryJob || (retryJob.status !== 'queued' && retryJob.status !== 'running')) {
        pollRetryJobId.value = null
        pollError.value = ''
      }
    }
    if (selectedJobId.value === null) {
      const active = findActiveJob()
      if (active) selectedJobId.value = active.jobId
    }
    ensureActiveJobPolling()
  } catch (cause) {
    if (disposed || !isSuperAdmin.value || requestId !== jobsRequestId) return
    if (!options.silent) jobsError.value = apiFailure(cause, '读取内存任务列表失败，请稍后重试。').message
  } finally {
    if (!disposed && requestId === jobsRequestId) jobsLoading.value = false
  }
}

function refreshJobs(): void {
  if (jobsLoading.value) return
  void loadJobs()
}

function startPolling(jobId: string): void {
  if (disposed || !isSuperAdmin.value) return
  if (pollJobId.value === jobId) return
  stopPolling()
  pollJobId.value = jobId
  const sequence = pollSequence
  pollError.value = ''
  pollRetryJobId.value = null
  persistTrackedJob(jobId)
  void pollJobOnce(jobId, sequence)
}

function scheduleNextPoll(jobId: string, sequence: number): void {
  if (disposed || sequence !== pollSequence || pollJobId.value !== jobId) return
  clearPollTimer()
  pollTimer = window.setTimeout(() => {
    pollTimer = null
    void pollJobOnce(jobId, sequence)
  }, POLL_INTERVAL_MS)
}

function handleLostJob(jobId: string, detail: string, refreshList = true): void {
  stopPolling()
  clearPersistedTrackedJob()
  pollError.value = ''
  pollRetryJobId.value = null
  if (selectedJobId.value === jobId) selectedJobId.value = null
  jobs.value = jobs.value.filter((job) => job.jobId !== jobId)
  const trimmedDetail = detail.trim()
  const detailText = trimmedDetail !== '' ? `后端返回：${/[。！？.!?]$/.test(trimmedDetail) ? trimmedDetail : `${trimmedDetail}。`}` : ''
  lostJobNotice.value = `当前跟踪的任务 ${jobId} 已不在后端内存任务队列中。${detailText}任务队列只保存在 API 内存中，API 重启后排队/运行中的任务会丢失且无法恢复；已写入的候选仍保留在数据库，可刷新候选后重新提交分析。`
  if (refreshList) void loadJobs({ silent: true })
}

function dismissLostJobNotice(): void {
  lostJobNotice.value = ''
}

function retryPolling(): void {
  const jobId = pollRetryJobId.value
  if (!jobId) return
  pollError.value = ''
  if (pollJobId.value === jobId) {
    // 自动重试等待期间点击“重试读取进度”：立即发起一次轮询，而不是继续等定时器。
    clearPollTimer()
    void pollJobOnce(jobId, pollSequence)
    return
  }
  startPolling(jobId)
}

async function pollJobOnce(jobId: string, sequence: number): Promise<void> {
  if (disposed || !isSuperAdmin.value || sequence !== pollSequence || pollJobId.value !== jobId) return
  try {
    const response = await http.get<unknown>(`/audio/jobs/${encodeURIComponent(jobId)}`, { timeout: REQUEST_TIMEOUT_MS })
    if (disposed || !isSuperAdmin.value || sequence !== pollSequence || pollJobId.value !== jobId) return
    const job = extractJobPayload(response.data)
    if (!job) {
      handleLostJob(jobId, '响应中未包含任务信息')
      return
    }
    upsertJob(job)
    if (job.status === 'queued' || job.status === 'running') {
      pollError.value = ''
      pollRetryJobId.value = null
      scheduleNextPoll(jobId, sequence)
      return
    }
    stopPolling()
    pollError.value = ''
    pollRetryJobId.value = null
    clearPersistedTrackedJob()
    jobNotice.value = ''
    if (job.status === 'completed') await Promise.all([loadJobs({ silent: true }), loadCandidates()])
    else await loadJobs({ silent: true })
    if (disposed || !isSuperAdmin.value) return
    if (job.status === 'completed') {
      jobNotice.value = candidatesError.value === ''
        ? `任务 ${shortJobId(jobId)} 已完成，候选列表与任务列表已刷新。`
        : `任务 ${shortJobId(jobId)} 已完成，但候选列表刷新失败，请点击“刷新候选”重试。`
    }
  } catch (cause) {
    if (disposed || !isSuperAdmin.value || sequence !== pollSequence || pollJobId.value !== jobId) return
    const failure = apiFailure(cause, '读取任务进度失败，请稍后重试。')
    if (failure.status === 404 || failure.code === 'AUDIO_JOB_NOT_FOUND') {
      handleLostJob(jobId, failure.message)
      return
    }
    if (failure.status === null || failure.status === 502 || failure.status === 503 || failure.status === 504) {
      // API 重启/短暂不可达期间继续约 1.2 秒轮询：恢复后若任务已丢失会收到 404 并给出明确提示。
      pollRetryJobId.value = jobId
      pollError.value = `读取任务 ${shortJobId(jobId)} 的进度失败：${failure.message} 约 1.2 秒后自动重试；若 API 已重启，任务会丢失并给出提示。`
      scheduleNextPoll(jobId, sequence)
      return
    }
    stopPolling()
    pollRetryJobId.value = jobId
    pollError.value = `读取任务 ${shortJobId(jobId)} 的进度失败：${failure.message}`
  }
}

function isJobInProgress(status: JobStatus): boolean {
  return status === 'queued' || status === 'running'
}

function showAllSpaces(): void {
  setSpaceFilter('all')
}

function showBaseSpace(): void {
  setSpaceFilter('base')
}

function showTunedSpace(): void {
  setSpaceFilter('tuned')
}

function onLowThresholdInput(event: Event): void {
  onThresholdInput('lowThreshold', event)
}

function onHighThresholdInput(event: Event): void {
  onThresholdInput('highThreshold', event)
}

function onMinIntervalInput(event: Event): void {
  onIntervalInput('minIntervalMs', event)
}

function onMaxIntervalInput(event: Event): void {
  onIntervalInput('maxIntervalMs', event)
}

function clearDeviceError(): void {
  fieldErrors.device = ''
}

function selectJob(jobId: string): void {
  selectedJobId.value = jobId
  const job = jobs.value.find((item) => item.jobId === jobId)
  if (!job) return
  if ((job.status === 'queued' || job.status === 'running') && pollJobId.value === null) {
    startPolling(jobId)
  }
}

// ---------- 区间预览 ----------
function setMediaElement(el: Element | ComponentPublicInstance | null): void {
  mediaEl.value = el instanceof HTMLMediaElement ? el : null
}

function pauseAndClearMedia(): void {
  previewRequestId += 1
  const el = mediaEl.value
  if (el) {
    el.pause()
    el.removeAttribute('src')
    try {
      el.load()
    } catch {
      // 元素已销毁时忽略；清理本身已尽力完成。
    }
  }
  mediaSrc.value = ''
  mediaReady.value = false
  mediaLoading.value = false
}

function resetPreviewFlags(candidate: AudioCandidateItem): void {
  mediaReady.value = false
  mediaLoading.value = true
  mediaError.value = false
  autoPlayBlocked.value = false
  rangeReached.value = false
  previewCurrentMs.value = candidate.startMs
}

function loadPreviewSource(candidate: AudioCandidateItem): void {
  const requestId = ++previewRequestId
  mediaSrc.value = ''
  void nextTick(() => {
    if (disposed || requestId !== previewRequestId || previewCandidate.value?.audioId !== candidate.audioId) return
    if (candidate.previewUrl === '') {
      mediaLoading.value = false
      mediaError.value = true
      return
    }
    mediaSrc.value = candidate.previewUrl
  })
}

function closePreview(): void {
  pauseAndClearMedia()
  previewCandidate.value = null
  mediaError.value = false
  autoPlayBlocked.value = false
  rangeReached.value = false
  previewCurrentMs.value = 0
}

async function scrollPreviewIntoViewOnNarrow(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  if (!window.matchMedia('(max-width: 980px)').matches) return
  await nextTick()
  if (disposed) return
  document.getElementById('audio-preview-card')?.scrollIntoView({ block: 'start' })
}

function selectCandidate(candidate: AudioCandidateItem): void {
  if (disposed || !isSuperAdmin.value) return
  const current = previewCandidate.value
  if (current !== null && current.audioId === candidate.audioId) {
    if (mediaError.value || (!mediaReady.value && !mediaLoading.value)) {
      retryPreview()
      return
    }
    if (!mediaReady.value) return
    const el = mediaEl.value
    if (!el) return
    rangeReached.value = false
    autoPlayBlocked.value = false
    seekToRangeStart(el, candidate)
    tryPlayMedia(el, candidate.audioId)
    return
  }
  pauseAndClearMedia()
  previewCandidate.value = candidate
  resetPreviewFlags(candidate)
  loadPreviewSource(candidate)
  void scrollPreviewIntoViewOnNarrow()
}

function seekToRangeStart(el: HTMLMediaElement, candidate: AudioCandidateItem): void {
  const startSec = candidate.startMs / 1000
  let targetSec = startSec
  const duration = el.duration
  if (Number.isFinite(duration) && duration > 0) targetSec = Math.min(startSec, Math.max(0, duration - 0.01))
  try {
    el.currentTime = targetSec
  } catch {
    // 元数据尚未就绪或浏览器拒绝定位时保持原状，后续 timeupdate 仍会按区间终点处理。
  }
  previewCurrentMs.value = Math.round(targetSec * 1000)
}

function tryPlayMedia(el: HTMLMediaElement, candidateId: string): void {
  try {
    const played = el.play()
    if (played && typeof played.catch === 'function') {
      played.catch(() => {
        if (!disposed && previewCandidate.value?.audioId === candidateId) autoPlayBlocked.value = true
      })
    }
  } catch {
    if (!disposed && previewCandidate.value?.audioId === candidateId) autoPlayBlocked.value = true
  }
}

function mediaElementSourceMatches(el: HTMLMediaElement): boolean {
  const expected = mediaSrc.value
  if (expected === '') return false
  const actual = el.getAttribute('src')
  if (actual === null) return false
  if (actual === expected) return true
  try {
    return new URL(actual, window.location.href).href === new URL(expected, window.location.href).href
  } catch {
    return false
  }
}

function handleLoadedMetadata(): void {
  const el = mediaEl.value
  const candidate = previewCandidate.value
  if (!el || !candidate || mediaSrc.value === '') return
  if (!mediaElementSourceMatches(el)) return
  mediaLoading.value = false
  mediaReady.value = true
  mediaError.value = false
  rangeReached.value = false
  autoPlayBlocked.value = false
  seekToRangeStart(el, candidate)
  tryPlayMedia(el, candidate.audioId)
}

function handleTimeUpdate(): void {
  const el = mediaEl.value
  const candidate = previewCandidate.value
  if (!el || !candidate || mediaSrc.value === '' || mediaError.value) return
  if (!mediaElementSourceMatches(el)) return
  const currentMs = Math.round(el.currentTime * 1000)
  previewCurrentMs.value = currentMs
  if (rangeReached.value) {
    if (currentMs < candidate.endMs - RANGE_END_GUARD_MS) rangeReached.value = false
    return
  }
  if (currentMs >= candidate.endMs - RANGE_END_GUARD_MS) {
    el.pause()
    rangeReached.value = true
  }
}

function handleMediaPlay(): void {
  const el = mediaEl.value
  const candidate = previewCandidate.value
  if (!el || !candidate || mediaError.value) return
  autoPlayBlocked.value = false
  if (rangeReached.value && el.currentTime * 1000 >= candidate.endMs - RANGE_END_GUARD_MS) {
    el.pause()
    rangeReached.value = true
  }
}

function handleMediaEnded(): void {
  const candidate = previewCandidate.value
  if (!candidate || mediaError.value) return
  rangeReached.value = true
  previewCurrentMs.value = candidate.endMs
}

function handleMediaError(): void {
  const el = mediaEl.value
  if (!el || !previewCandidate.value || mediaSrc.value === '') return
  if (!mediaElementSourceMatches(el)) return
  mediaError.value = true
  mediaReady.value = false
  mediaLoading.value = false
  rangeReached.value = false
  autoPlayBlocked.value = false
}

function replayRange(): void {
  const el = mediaEl.value
  const candidate = previewCandidate.value
  if (!el || !candidate || !mediaReady.value) return
  mediaError.value = false
  rangeReached.value = false
  autoPlayBlocked.value = false
  seekToRangeStart(el, candidate)
  tryPlayMedia(el, candidate.audioId)
}

function retryPreview(): void {
  const candidate = previewCandidate.value
  if (!candidate) return
  pauseAndClearMedia()
  resetPreviewFlags(candidate)
  loadPreviewSource(candidate)
}

// ---------- 初始化、重置与清理 ----------
function resetParamInputsToDefaults(): void {
  selectedSpaces.value = ['base', 'tuned']
  lowThresholdInput.value = '0.40'
  highThresholdInput.value = '0.70'
  minIntervalInput.value = '3000'
  maxIntervalInput.value = '30000'
  device.value = 'cuda'
}

function resetForDenied(): void {
  stopPolling()
  pollError.value = ''
  pollRetryJobId.value = null
  lostJobNotice.value = ''
  jobNotice.value = ''
  configRequestId += 1
  scanRequestId += 1
  candidateRequestId += 1
  jobsRequestId += 1
  configLoading.value = false
  configError.value = ''
  config.value = null
  defaultsApplied = false
  folderInput.value = ''
  scanning.value = false
  scanFiles.value = []
  selectedPaths.value = []
  scannedFolder.value = ''
  scanError.value = ''
  resetParamInputsToDefaults()
  resetFieldErrors()
  submitting.value = false
  submitError.value = ''
  candidates.value = []
  candidatesLoading.value = false
  candidatesError.value = ''
  candidatesTotal.value = 0
  candidatesOffset.value = 0
  candidateLimitUsed.value = CANDIDATE_FETCH_LIMIT
  candidateCounts.value = { base: 0, tuned: 0 }
  spaceFilter.value = 'all'
  jobs.value = []
  jobsLoading.value = false
  jobsError.value = ''
  selectedJobId.value = null
  trackedJobChecked = false
  closePreview()
}

async function initializeWorkbench(): Promise<void> {
  if (disposed || !isSuperAdmin.value) return
  trackedJobChecked = false
  await Promise.all([loadConfig(), loadCandidates(), loadJobs()])
}

watch(
  isSuperAdmin,
  (allowed) => {
    if (allowed) {
      if (initialized) return
      initialized = true
      void initializeWorkbench()
      return
    }
    if (initialized) resetForDenied()
    initialized = false
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  disposed = true
  stopPolling()
  configRequestId += 1
  scanRequestId += 1
  candidateRequestId += 1
  jobsRequestId += 1
  closePreview()
})
</script>

<template>
  <section class="audio-page" aria-labelledby="audio-title">
    <header class="page-heading">
      <div class="heading-copy">
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />音频筛选 · 候选区间 · 仅超级管理员</p>
        <h1 id="audio-title">音频候选工作台</h1>
        <p class="page-lead">
          从受管文件夹扫描视频/音频，选择 Embedding 空间与阈值参数提交分析，查看模型候选区间并按区间预览源媒体。仅超级管理员可用；候选只作筛选参考，不是人工作答，本页不提供标注、发布或丢弃入口。
        </p>
      </div>
      <div class="heading-side">
        <span class="access-pill"><span class="access-dot" aria-hidden="true" />仅超级管理员</span>
        <RouterLink to="/app" class="back-link">← 返回内部首页</RouterLink>
      </div>
    </header>

    <section v-if="!isSuperAdmin" class="state-card state-card--denied" role="alert" aria-labelledby="audio-denied-title">
      <p class="state-kicker">访问被拒绝</p>
      <h2 id="audio-denied-title">仅超级管理员可使用音频候选工作台</h2>
      <p>当前账号（{{ auth.user?.roleName ?? '非超级管理员' }}）不能查看受管来源路径或调用音频接口；本页不会发起任何音频请求。如需使用，请切换超级管理员账号。</p>
      <RouterLink to="/app" class="state-link">返回内部首页</RouterLink>
    </section>

    <template v-else>
      <section v-if="config && showReferenceWarning" class="reference-banner reference-banner--warning" role="alert" aria-labelledby="audio-reference-title">
        <span class="reference-icon" aria-hidden="true">!</span>
        <div class="reference-copy">
          <h2 id="audio-reference-title">临时参考集警告 · 不是正式参考集</h2>
          <p>{{ referenceWarningText }}</p>
          <p class="reference-meta">
            <span class="meta-tag">参考集：{{ referenceLabel }}</span>
            <span class="meta-tag">条数：{{ referenceCount }}</span>
            <span class="meta-tag">状态：{{ referenceStatus }}</span>
            <span class="meta-tag meta-tag--emphasis">当前默认阈值 {{ defaultThresholdLabel }} 仅为可调经验值；本轮不自动发布、不自动丢弃。</span>
          </p>
        </div>
      </section>
      <section v-else-if="config" class="reference-banner reference-banner--official" role="status">
        <span class="reference-icon reference-icon--official" aria-hidden="true">✓</span>
        <div class="reference-copy">
          <h2>参考集：{{ referenceLabel }}</h2>
          <p>共 {{ referenceCount }} 条，状态 {{ referenceStatus }}，为正式参考集。</p>
        </div>
      </section>

      <section v-if="configLoading && !config" class="inline-banner inline-banner--info" role="status" aria-live="polite">
        <span class="mini-spinner" aria-hidden="true" />
        <div><strong>正在读取音频工作台配置</strong><p>读取允许根、支持后缀、默认参数与参考集状态。</p></div>
      </section>
      <section v-else-if="configError" class="inline-banner inline-banner--error" role="alert">
        <div><strong>工作台配置读取失败</strong><p>{{ configError }}</p></div>
        <button type="button" class="ghost-button ghost-button--small" :disabled="configLoading" @click="loadConfig">{{ configLoading ? '重试中…' : '重试' }}</button>
      </section>

      <div class="workbench-grid">
        <!-- 步骤 01：扫描受管文件夹 -->
        <section class="card step-card step-scan" aria-labelledby="audio-step-01">
          <header class="step-head">
            <span class="step-index" aria-hidden="true">01</span>
            <div class="step-title">
              <p class="card-kicker">步骤 01 · 扫描</p>
              <h2 id="audio-step-01">扫描受管文件夹</h2>
            </div>
          </header>
          <p class="card-lead">输入受管根内的文件夹路径，递归列出其中的视频与音频文件。扫描只读取文件元数据：不传 CSV、不复制源文件、不落永久切片。</p>

          <div v-if="config" class="allowed-roots">
            <p class="field-label">允许扫描根（点击填入）</p>
            <div class="root-list" role="group" aria-label="允许扫描根，点击填入文件夹路径">
              <button
                v-for="root in allowedRoots"
                :key="root"
                type="button"
                class="root-chip"
                :class="{ 'is-selected': folderInput.trim() === root }"
                :title="`填入允许根：${root}`"
                :disabled="scanning"
                @click="applyAllowedRoot(root)"
              >
                <span class="root-path">{{ root }}</span>
              </button>
            </div>
            <p v-if="allowedRoots.length === 0" class="muted-line">配置未返回允许扫描根，请手动填写受管文件夹路径。</p>
          </div>

          <div v-if="config" class="extension-row">
            <span class="field-label">支持后缀</span>
            <span class="ext-list">
              <code v-for="ext in supportedExtensions" :key="ext" class="ext-chip">{{ ext }}</code>
            </span>
            <span class="limit-hint">单次最多扫描/分析 {{ maxFiles }} 个文件；超过时会显示后端提示。</span>
          </div>

          <form class="scan-form" novalidate @submit.prevent="runScan">
            <label class="field-block" for="audio-scan-folder">
              <span class="field-label">受管文件夹路径</span>
              <input
                id="audio-scan-folder"
                v-model="folderInput"
                class="text-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="填写受管文件夹路径，或点击上方允许根填入"
                :disabled="scanning"
                :aria-invalid="scanError !== ''"
                aria-describedby="audio-scan-hint audio-scan-error"
                @input="onFolderInput"
              />
            </label>
            <p id="audio-scan-hint" class="field-hint">支持允许根内的绝对路径或相对仓库根的受管路径；路径不存在、越界或没有媒体文件时会给出提示。</p>
            <p v-if="scanError" id="audio-scan-error" class="form-error" role="alert">{{ scanError }}</p>
            <div class="form-actions">
              <button type="submit" id="audio-scan-button" class="primary-button" :disabled="scanning" :aria-busy="scanning">{{ scanning ? '正在扫描…' : '扫描文件夹' }}</button>
              <span v-if="scanning" class="inline-spinner-note" role="status">正在递归读取文件夹，请稍候…</span>
            </div>
          </form>

          <p v-if="fieldErrors.files" id="audio-files-error" class="form-error form-error--focusable" role="alert" tabindex="-1">{{ fieldErrors.files }}</p>

          <div v-if="scanFiles.length > 0" class="scan-results">
            <div class="scan-results-head">
              <div>
                <p class="field-label">扫描结果</p>
                <p class="scan-summary" aria-live="polite">共 <strong>{{ scanFiles.length }}</strong> 个媒体文件 · 已选 <strong>{{ selectedFileCount }}</strong> 个<span v-if="scannedFolder"> · 来源：{{ scannedFolder }}</span></p>
              </div>
              <div class="button-row">
                <button type="button" class="ghost-button ghost-button--small" :disabled="selectedFileCount === scanFiles.length" @click="selectAllFiles">全选</button>
                <button type="button" class="ghost-button ghost-button--small" :disabled="selectedFileCount === 0" @click="deselectAllFiles">取消全选</button>
                <button type="button" class="ghost-button ghost-button--small ghost-button--danger" title="清空扫描结果与选择" @click="clearScanResults">清空</button>
              </div>
            </div>
            <ul class="file-list" aria-label="扫描到的媒体文件">
              <li v-for="file in scanFiles" :key="file.path" class="file-item">
                <label class="file-label">
                  <input type="checkbox" class="choice-input" :checked="selectedPathSet.has(file.path)" @change="toggleFile(file.path, $event)" />
                  <span class="file-main">
                    <span class="file-path" :title="file.path">{{ file.displayPath }}</span>
                    <span class="file-meta">
                      <span class="kind-pill" :class="`kind-pill--${file.kind}`">{{ mediaKindLabel(file.kind) }}</span>
                      <span>{{ fileSizeText(file.sizeBytes) }}</span>
                      <span class="file-ext">{{ file.extension }}</span>
                    </span>
                  </span>
                </label>
              </li>
            </ul>
          </div>
          <p v-else-if="!scanning && !scanError" class="empty-line">尚未扫描。填写受管文件夹路径后点击“扫描文件夹”，结果会在此处列出并默认全选。</p>
        </section>

        <!-- 步骤 02：分析参数 -->
        <section class="card step-card step-params" aria-labelledby="audio-step-02">
          <header class="step-head">
            <span class="step-index" aria-hidden="true">02</span>
            <div class="step-title">
              <p class="card-kicker">步骤 02 · 参数</p>
              <h2 id="audio-step-02">设置分析参数</h2>
            </div>
          </header>
          <p class="card-lead">选择 Embedding 空间、相似度阈值、区间长度与推理设备。提交前在本地校验，后端也会再次校验；阈值与区间均可调整，队列只在 API 内存中（重启会丢失排队/运行中任务）。</p>

          <div v-if="!config" class="config-missing">
            <p>{{ configLoading ? '正在等待音频工作台配置…' : '音频工作台配置尚未加载，参数暂不可用；请先重试读取配置。' }}</p>
            <button v-if="!configLoading" type="button" class="ghost-button ghost-button--small" @click="loadConfig">重试读取配置</button>
          </div>

          <form v-else id="audio-params-form" class="params-form" novalidate @submit.prevent="submitAnalysis">
            <fieldset class="field-group">
              <legend class="field-legend">Embedding 空间 <span class="legend-note">（至少选择一个；默认都选）</span></legend>
              <div class="space-options">
                <label
                  v-for="space in configSpaces"
                  :key="space"
                  class="choice-card"
                  :class="{ 'is-checked': selectedSpaces.includes(space) }"
                >
                  <input
                    :id="`audio-space-${space}`"
                    type="checkbox"
                    class="choice-input"
                    :checked="selectedSpaces.includes(space)"
                    :disabled="submitting"
                    aria-describedby="audio-spaces-hint audio-spaces-error"
                    @change="toggleSpace(space, $event)"
                  />
                  <span class="choice-copy">
                    <span class="choice-title">{{ spaceOptionTitle(space) }}</span>
                    <span class="choice-desc">{{ spaceOptionDesc(space) }}</span>
                  </span>
                </label>
              </div>
              <p id="audio-spaces-hint" class="field-hint">base 与 tuned 是两个不同的 768 维 embedding 空间：参考集与分数分别计算、不混算；同一区间可能在两个空间各产生候选，候选列表会分别标注空间。</p>
              <p v-if="fieldErrors.spaces" id="audio-spaces-error" class="form-error" role="alert">{{ fieldErrors.spaces }}</p>
            </fieldset>

            <fieldset class="field-group">
              <legend class="field-legend">相似度阈值 <span class="legend-note">（可调经验值，不是正式校准值）</span></legend>
              <div class="field-grid">
                <label class="field-block" for="audio-low-threshold">
                  <span class="field-label">低阈值 lowThreshold</span>
                  <input
                    id="audio-low-threshold"
                    class="text-input"
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    :min="thresholdMin"
                    :max="thresholdMax"
                    :value="lowThresholdInput"
                    :disabled="submitting"
                    :aria-invalid="fieldErrors.lowThreshold !== ''"
                    aria-describedby="audio-threshold-hint audio-low-threshold-error"
                    @input="onLowThresholdInput"
                  />
                  <span v-if="fieldErrors.lowThreshold" id="audio-low-threshold-error" class="form-error" role="alert">{{ fieldErrors.lowThreshold }}</span>
                </label>
                <label class="field-block" for="audio-high-threshold">
                  <span class="field-label">高阈值 highThreshold</span>
                  <input
                    id="audio-high-threshold"
                    class="text-input"
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    :min="thresholdMin"
                    :max="thresholdMax"
                    :value="highThresholdInput"
                    :disabled="submitting"
                    :aria-invalid="fieldErrors.highThreshold !== ''"
                    aria-describedby="audio-threshold-hint audio-high-threshold-error"
                    @input="onHighThresholdInput"
                  />
                  <span v-if="fieldErrors.highThreshold" id="audio-high-threshold-error" class="form-error" role="alert">{{ fieldErrors.highThreshold }}</span>
                </label>
              </div>
              <p id="audio-threshold-hint" class="field-hint">
                低于低阈值不写候选；低阈值及以上（中档 / 高档）写入候选：中档为低阈值 ≤ score &lt; 高阈值，高档为 score ≥ 高阈值。可填范围 {{ formatCompactNumber(thresholdMin) }} – {{ formatCompactNumber(thresholdMax) }}。当前默认 <strong>{{ defaultThresholdLabel }}</strong> 只是可调经验值；本轮不自动发布、不自动丢弃。
              </p>
            </fieldset>

            <fieldset class="field-group">
              <legend class="field-legend">候选区间长度 <span class="legend-note">（毫秒）</span></legend>
              <div class="field-grid">
                <label class="field-block" for="audio-min-interval">
                  <span class="field-label">最短区间 minIntervalMs</span>
                  <input
                    id="audio-min-interval"
                    class="text-input"
                    type="number"
                    inputmode="numeric"
                    step="1"
                    :min="intervalBounds.minFloor"
                    :max="intervalBounds.minCeil"
                    :value="minIntervalInput"
                    :disabled="submitting"
                    :aria-invalid="fieldErrors.minIntervalMs !== ''"
                    aria-describedby="audio-interval-hint audio-min-interval-error"
                    @input="onMinIntervalInput"
                  />
                  <span v-if="fieldErrors.minIntervalMs" id="audio-min-interval-error" class="form-error" role="alert">{{ fieldErrors.minIntervalMs }}</span>
                </label>
                <label class="field-block" for="audio-max-interval">
                  <span class="field-label">最长区间 maxIntervalMs</span>
                  <input
                    id="audio-max-interval"
                    class="text-input"
                    type="number"
                    inputmode="numeric"
                    step="1"
                    :min="intervalBounds.maxFloor"
                    :max="intervalBounds.maxCeil"
                    :value="maxIntervalInput"
                    :disabled="submitting"
                    :aria-invalid="fieldErrors.maxIntervalMs !== ''"
                    aria-describedby="audio-interval-hint audio-max-interval-error"
                    @input="onMaxIntervalInput"
                  />
                  <span v-if="fieldErrors.maxIntervalMs" id="audio-max-interval-error" class="form-error" role="alert">{{ fieldErrors.maxIntervalMs }}</span>
                </label>
              </div>
              <p id="audio-interval-hint" class="field-hint">默认 <strong>{{ defaultIntervalLabel }}</strong>。最短区间范围 {{ intervalBounds.minFloor }} – {{ intervalBounds.minCeil }} ms，最长区间范围 {{ intervalBounds.maxFloor }} – {{ intervalBounds.maxCeil }} ms；后端模型窗长约束要求最长区间不小于 3000 ms，最短区间不能大于最长区间。</p>
            </fieldset>

            <fieldset class="field-group">
              <legend class="field-legend">推理设备</legend>
              <div class="device-options">
                <label
                  v-for="option in configDevices"
                  :key="option"
                  class="choice-card choice-card--radio"
                  :class="{ 'is-checked': device === option }"
                >
                  <input
                    :id="`audio-device-${option}`"
                    v-model="device"
                    class="choice-input"
                    type="radio"
                    name="audio-device"
                    :value="option"
                    :disabled="submitting"
                    aria-describedby="audio-device-hint"
                    @change="clearDeviceError"
                  />
                  <span class="choice-copy">
                    <span class="choice-title">{{ deviceOptionTitle(option) }}</span>
                    <span class="choice-desc">{{ deviceOptionDesc(option) }}</span>
                  </span>
                </label>
              </div>
              <p id="audio-device-hint" class="field-hint">默认 GPU（cuda）。选择 GPU（cuda）时，若 CUDA 不可用，任务会明确失败并返回错误码/错误信息，不会静默回退到 CPU；只有显式选择 CPU（cpu）才会用 CPU 推理。</p>
              <p v-if="fieldErrors.device" class="form-error" role="alert">{{ fieldErrors.device }}</p>
            </fieldset>
          </form>
        </section>

        <!-- 步骤 03：分析任务 -->
        <section class="card step-card step-jobs" aria-labelledby="audio-step-03">
          <header class="step-head">
            <span class="step-index" aria-hidden="true">03</span>
            <div class="step-title">
              <p class="card-kicker">步骤 03 · 任务</p>
              <h2 id="audio-step-03">提交并跟踪分析任务</h2>
            </div>
          </header>
          <p class="card-lead">校验通过后提交到 API 内存队列；本页约每 1.2 秒轮询一次任务状态，任务完成或失败后自动刷新候选与任务列表。</p>

          <div class="queue-notice" role="note">
            <strong>队列只存在于 API 内存中</strong>
            <p>{{ queueNote }}</p>
            <p class="queue-meta">并发数：{{ queueConcurrency }}（串行执行） · API 重启后排队/运行中的任务会丢失且无法恢复，已写入的候选保留在数据库。</p>
          </div>

          <div class="submit-panel">
            <div class="submit-summary">
              <span>已选文件 <strong>{{ selectedFileCount }}</strong> 个</span>
              <span>Embedding 空间：<strong>{{ selectedSpacesSummary }}</strong></span>
              <span>推理设备：<strong>{{ deviceOptionTitle(device) }}</strong></span>
            </div>
            <p v-if="submitError" class="form-error" role="alert">{{ submitError }}</p>
            <p v-if="jobNotice" class="form-notice" role="status" aria-live="polite">{{ jobNotice }}</p>
            <div class="submit-actions">
              <button type="submit" form="audio-params-form" class="primary-button primary-button--lg" :disabled="submitDisabled" :aria-busy="submitting">{{ submitButtonText }}</button>
              <p v-if="submitBlockedHint" class="submit-hint" role="status">{{ submitBlockedHint }}</p>
              <p v-else class="submit-hint">提交后自动轮询任务进度；离开本页会停止轮询，任务仍在 API 内存中继续执行。刷新页面会从内存任务列表恢复正在运行的任务。</p>
            </div>
          </div>

          <div v-if="lostJobNotice" class="inline-banner inline-banner--warning" role="alert">
            <div><strong>任务可能已因 API 重启丢失</strong><p>{{ lostJobNotice }}</p></div>
            <button type="button" class="ghost-button ghost-button--small" @click="dismissLostJobNotice">知道了</button>
          </div>
          <div v-if="pollError" class="inline-banner inline-banner--error" role="alert">
            <div><strong>任务进度读取失败</strong><p>{{ pollError }}</p></div>
            <button v-if="pollRetryJobId" type="button" class="ghost-button ghost-button--small" :disabled="jobsLoading" @click="retryPolling">重试读取进度</button>
          </div>

          <div class="jobs-head">
            <div>
              <p class="card-kicker">内存任务</p>
              <h3>任务列表</h3>
              <p class="jobs-sub">来自 <code>GET /audio/jobs</code>，最近的在前；点击任务查看详情。任务列表仅存于 API 进程内，重启后清空。</p>
            </div>
            <button type="button" class="ghost-button ghost-button--small" :disabled="jobsLoading" @click="refreshJobs">{{ jobsLoading ? '刷新中…' : '刷新任务列表' }}</button>
          </div>

          <div v-if="jobsError" class="inline-banner inline-banner--error" role="alert">
            <div><strong>任务列表读取失败</strong><p>{{ jobsError }}</p></div>
            <button type="button" class="ghost-button ghost-button--small" :disabled="jobsLoading" @click="refreshJobs">重试</button>
          </div>
          <p v-if="jobsLoading && jobs.length === 0" class="loading-line" role="status" aria-busy="true"><span class="mini-spinner" aria-hidden="true" />正在读取内存任务列表…</p>
          <p v-else-if="jobs.length === 0 && !jobsError" class="empty-line">暂无内存任务。提交分析后，任务会显示在这里；API 重启后历史任务列表会清空。</p>
          <ul v-else class="job-list" aria-label="内存任务列表，最近的在前">
            <li v-for="job in jobs" :key="job.jobId">
              <button
                type="button"
                class="job-row"
                :class="{ 'is-active': selectedJobId === job.jobId }"
                :aria-pressed="selectedJobId === job.jobId"
                @click="selectJob(job.jobId)"
              >
                <span class="job-row-top">
                  <span class="status-pill" :class="`status-pill--${job.status}`">{{ jobStatusLabel(job.status) }}</span>
                  <span class="job-id" :title="job.jobId">{{ shortJobId(job.jobId) }}</span>
                  <span class="job-time">{{ formatDateTime(job.createdAt) }}</span>
                </span>
                <span class="job-row-meta">
                  <span>{{ job.files.length }} 个文件</span>
                  <span>{{ jobSpacesText(job) }}</span>
                  <span>进度 {{ job.progress.completedFiles }} / {{ job.progress.totalFiles }}</span>
                  <span v-if="pollJobId === job.jobId" class="job-tracking">自动刷新中</span>
                </span>
              </button>
            </li>
          </ul>

          <div class="job-detail" aria-label="任务详情">
            <p v-if="!selectedJob" class="job-placeholder">点击上方任务查看详情；提交新任务后会自动选中并轮询进度。</p>
            <template v-else>
              <div class="job-detail-head">
                <div>
                  <p class="card-kicker">任务详情</p>
                  <h3>
                    任务 {{ shortJobId(selectedJob.jobId) }}
                    <span class="status-pill" :class="`status-pill--${selectedJob.status}`">{{ jobStatusLabel(selectedJob.status) }}</span>
                  </h3>
                  <p class="job-detail-id" :title="selectedJob.jobId">{{ selectedJob.jobId }}</p>
                </div>
                <p v-if="isTrackingSelectedJob" class="tracking-chip" role="status">正在自动刷新进度（约 1.2 秒）</p>
              </div>

              <dl class="job-facts">
                <div><dt>创建时间</dt><dd>{{ formatDateTime(selectedJob.createdAt) }}</dd></div>
                <div><dt>开始时间</dt><dd>{{ selectedJob.startedAt ? formatDateTime(selectedJob.startedAt) : '—' }}</dd></div>
                <div><dt>结束时间</dt><dd>{{ selectedJob.finishedAt ? formatDateTime(selectedJob.finishedAt) : '—' }}</dd></div>
                <div><dt>请求设备（device）</dt><dd>{{ deviceOptionTitle(selectedJob.device) }}</dd></div>
                <div><dt>Embedding 空间</dt><dd>{{ jobSpacesText(selectedJob) }}</dd></div>
                <div><dt>阈值（低 / 高）</dt><dd>{{ formatCompactNumber(selectedJob.lowThreshold) }} / {{ formatCompactNumber(selectedJob.highThreshold) }}</dd></div>
                <div><dt>区间（最短 – 最长）</dt><dd>{{ formatMilliseconds(selectedJob.minIntervalMs) }} – {{ formatMilliseconds(selectedJob.maxIntervalMs) }}</dd></div>
                <div><dt>文件数</dt><dd>{{ selectedJob.files.length }} 个</dd></div>
              </dl>

              <div v-if="isJobInProgress(selectedJob.status)" class="progress-block" aria-live="polite">
                <div class="progress-head">
                  <span>{{ selectedJob.status === 'queued' ? '排队中，等待前序任务完成' : '运行中' }} · 已处理 progress.completedFiles / progress.totalFiles：{{ selectedJob.progress.completedFiles }} / {{ selectedJob.progress.totalFiles }}</span>
                  <span>{{ jobProgressPercent(selectedJob) }}%</span>
                </div>
                <div
                  class="progress-track"
                  role="progressbar"
                  :aria-valuemin="0"
                  :aria-valuemax="selectedJob.progress.totalFiles"
                  :aria-valuenow="selectedJob.progress.completedFiles"
                  :aria-label="`任务进度：已处理 ${selectedJob.progress.completedFiles} / ${selectedJob.progress.totalFiles} 个文件`"
                >
                  <span :style="{ width: `${jobProgressPercent(selectedJob)}%` }" />
                </div>
                <p class="field-hint">进度取自任务视图的 progress.completedFiles / totalFiles，随轮询更新；任务结束后显示最终进度与结果。</p>
              </div>

              <div v-if="selectedJob.status === 'failed'" class="job-failure" role="alert">
                <p class="job-failure-title">任务失败</p>
                <p><span class="meta-label">errorCode</span><code>{{ selectedJob.errorCode ?? '—' }}</code></p>
                <p><span class="meta-label">error</span>{{ selectedJob.error ?? '—' }}</p>
              </div>
              <p v-if="selectedJob.status === 'completed' && !selectedJob.result" class="job-result-missing">任务已完成，但未返回结果摘要；请刷新任务列表或查看运行报告。</p>

              <section v-if="selectedJob.result" class="job-result" aria-labelledby="audio-job-result-title">
                <h4 id="audio-job-result-title">{{ selectedJob.status === 'completed' ? '完成结果' : '失败时返回的部分结果' }}</h4>
                <dl class="result-grid">
                  <div><dt>写入候选（candidateCount）</dt><dd><strong>{{ selectedJob.result.candidateCount }}</strong> 条</dd></div>
                  <div><dt>替换移除旧候选（removedCandidateCount）</dt><dd><strong>{{ selectedJob.result.removedCandidateCount }}</strong> 条</dd></div>
                  <div><dt>提交文件数（fileCount）</dt><dd><strong>{{ selectedJob.result.fileCount }}</strong> 个</dd></div>
                  <div><dt>实际推理设备（actualDevice）</dt><dd><code>{{ selectedJob.result.actualDevice ?? '—' }}</code></dd></div>
                  <div><dt>耗时（elapsedSeconds）</dt><dd>{{ elapsedSecondsText(selectedJob.result.elapsedSeconds) }}</dd></div>
                  <div><dt>分数缓存（scoreCache）</dt><dd>{{ scoreCacheText(selectedJob.result.scoreCache) }}</dd></div>
                  <div class="result-wide"><dt>参考集（referenceSet）</dt><dd>{{ referenceSetResultText(selectedJob.result.referenceSet) }}</dd></div>
                  <div class="result-wide"><dt>运行报告（reportPath）</dt><dd class="result-path">{{ selectedJob.result.reportPath ?? '—' }}</dd></div>
                  <div class="result-wide">
                    <dt>警告（warnings）</dt>
                    <dd>
                      <ul v-if="selectedJob.result.warnings.length > 0" class="warning-list">
                        <li v-for="(warning, index) in selectedJob.result.warnings" :key="index">{{ warning }}</li>
                      </ul>
                      <span v-else>无</span>
                    </dd>
                  </div>
                </dl>
                <p class="field-hint">removedCandidateCount 为同源同空间重跑时被替换移除的旧候选数；低于低阈值不写候选，该字段不等于低于低阈值的数量。</p>
              </section>

              <details v-if="selectedJob.files.length > 0" class="job-files">
                <summary>查看本任务文件（{{ selectedJob.files.length }} 个）</summary>
                <ul>
                  <li v-for="(file, index) in selectedJob.files" :key="`${file.displayPath}-${index}`">
                    <span class="file-path">{{ file.displayPath }}</span>
                    <span class="kind-pill" :class="`kind-pill--${file.kind}`">{{ mediaKindLabel(file.kind) }}</span>
                    <span>{{ fileSizeText(file.sizeBytes) }}</span>
                  </li>
                </ul>
              </details>
            </template>
          </div>
        </section>

        <!-- 步骤 04：候选列表 -->
        <section class="card step-card step-candidates" aria-labelledby="audio-step-04">
          <header class="step-head">
            <span class="step-index" aria-hidden="true">04</span>
            <div class="step-title">
              <p class="card-kicker">步骤 04 · 候选</p>
              <h2 id="audio-step-04">候选列表与区间预览</h2>
            </div>
          </header>
          <p class="card-lead">候选区间来自模型评分，读取 <code>data_audio</code> 中已写入的候选（单次最多 500 条）。候选不是人工作答，本页不提供标注、发布或丢弃入口；本轮不会自动发布或自动丢弃。</p>

          <div class="candidate-toolbar">
            <div class="space-filter" role="group" aria-label="按 Embedding 空间筛选候选">
              <button type="button" class="filter-chip" :class="{ 'is-active': spaceFilter === 'all' }" :aria-pressed="spaceFilter === 'all'" @click="showAllSpaces">
                全部 <span class="filter-count">{{ candidateCountAll }}</span>
              </button>
              <button type="button" class="filter-chip" :class="{ 'is-active': spaceFilter === 'base' }" :aria-pressed="spaceFilter === 'base'" @click="showBaseSpace">
                base · 冻结 BEATs <span class="filter-count">{{ candidateCounts.base }}</span>
              </button>
              <button type="button" class="filter-chip" :class="{ 'is-active': spaceFilter === 'tuned' }" :aria-pressed="spaceFilter === 'tuned'" @click="showTunedSpace">
                tuned · 微调狗头 <span class="filter-count">{{ candidateCounts.tuned }}</span>
              </button>
            </div>
            <button type="button" class="ghost-button ghost-button--small" :disabled="candidatesLoading" @click="refreshCandidates">{{ candidatesLoading ? '刷新中…' : '刷新候选' }}</button>
          </div>

          <div v-if="!candidatesError && !(candidatesLoading && candidates.length === 0)" class="candidate-summary" aria-live="polite">
            <p>当前筛选：<strong>{{ spaceFilterLabel }}</strong> · 共 <strong>{{ candidatesTotal }}</strong> 条 · 已加载 <strong>{{ candidates.length }}</strong> 条<span v-if="candidatesOffset > 0"> · offset {{ candidatesOffset }}</span></p>
            <p v-if="candidatesHasMore" class="candidate-more-hint" role="status">总条数（{{ candidatesTotal }}）大于已加载条数（{{ candidates.length }}）：当前仅请求 limit={{ candidateLimitUsed }}、offset={{ candidatesOffset }}，还有 {{ candidatesRemaining }} 条未加载。可切换空间筛选缩小范围；本页不自动翻页。</p>
          </div>

          <p v-if="candidatesLoading && candidates.length === 0" class="loading-line" role="status" aria-busy="true"><span class="mini-spinner" aria-hidden="true" />正在读取候选区间…</p>
          <div v-else-if="candidatesError" class="inline-banner inline-banner--error" role="alert">
            <div><strong>候选区间读取失败</strong><p>{{ candidatesError }}</p></div>
            <button type="button" class="ghost-button ghost-button--small" :disabled="candidatesLoading" @click="refreshCandidates">重试</button>
          </div>
          <div v-else-if="candidates.length === 0" class="candidate-empty">
            <p class="candidate-empty-title">暂无候选区间</p>
            <p>{{ spaceFilter === 'all' ? '完成一次分析任务后，达到低阈值的区间会写入候选并显示在这里。' : '当前 Embedding 空间下没有候选；可切换到其他空间或查看全部。' }}</p>
          </div>
          <template v-else>
            <p v-if="candidatesLoading" class="refreshing-note" role="status">正在刷新候选列表…</p>
            <ul class="candidate-list" aria-label="候选区间列表">
              <li v-for="candidate in candidates" :key="candidate.audioId">
                <button
                  type="button"
                  class="candidate-row"
                  :class="{ 'is-active': isPreviewing(candidate) }"
                  :aria-pressed="isPreviewing(candidate)"
                  :aria-label="candidateAriaLabel(candidate)"
                  @click="selectCandidate(candidate)"
                >
                  <span class="candidate-row-top">
                    <span class="candidate-path" :title="candidate.sourceDisplayPath">{{ candidate.sourceDisplayPath }}</span>
                    <span class="candidate-badges">
                      <span class="space-pill" :class="`space-pill--${candidate.embeddingSpace}`">{{ spaceShortLabel(candidate.embeddingSpace) }}</span>
                      <span class="kind-pill" :class="`kind-pill--${candidate.mediaKind}`">{{ mediaKindLabel(candidate.mediaKind) }}</span>
                      <span v-if="isPreviewing(candidate)" class="previewing-pill">预览中</span>
                    </span>
                  </span>
                  <span class="candidate-row-meta">
                    <span class="meta-item"><span class="meta-label">区间</span>{{ formatMs(candidate.startMs) }} – {{ formatMs(candidate.endMs) }}</span>
                    <span class="meta-item"><span class="meta-label">时长</span>{{ formatDurationMs(candidate.endMs - candidate.startMs) }}</span>
                    <span class="meta-item meta-item--score"><span class="meta-label">score</span>{{ formatScore(candidate.score) }}</span>
                    <span class="meta-item"><span class="meta-label">写入</span>{{ formatDateTime(candidate.createdAt) }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </template>
        </section>

        <!-- 区间预览（桌面 sticky） -->
        <aside id="audio-preview-card" class="preview-column" aria-label="区间预览面板">
          <section class="card preview-card" aria-labelledby="audio-preview-title">
            <header class="preview-head">
              <div>
                <p class="card-kicker">Range 流式预览</p>
                <h2 id="audio-preview-title">区间预览</h2>
              </div>
              <button v-if="previewCandidate" type="button" class="ghost-button ghost-button--small" @click="closePreview">关闭预览</button>
            </header>

            <div v-if="!previewCandidate" class="preview-empty">
              <span class="preview-empty-icon" aria-hidden="true">▷</span>
              <p>从步骤 04 的候选列表选择一条区间，这里会加载对应源媒体，把播放位置定位到区间起点并尝试播放。</p>
              <p class="preview-empty-sub">候选只作筛选参考，不是人工作答；本页没有标注入口。</p>
            </div>

            <template v-else>
              <div class="preview-meta">
                <div class="preview-title-row">
                  <span class="space-pill" :class="`space-pill--${previewCandidate.embeddingSpace}`">{{ spaceShortLabel(previewCandidate.embeddingSpace) }}</span>
                  <span class="kind-pill" :class="`kind-pill--${previewCandidate.mediaKind}`">{{ mediaKindLabel(previewCandidate.mediaKind) }}</span>
                  <span class="score-chip">score {{ formatScore(previewCandidate.score) }}</span>
                </div>
                <p class="preview-source" :title="previewCandidate.sourceDisplayPath">{{ previewCandidate.sourceDisplayPath }}</p>
                <p class="preview-range-text">区间 {{ formatMs(previewCandidate.startMs) }} – {{ formatMs(previewCandidate.endMs) }} · 时长 {{ formatDurationMs(previewCandidate.endMs - previewCandidate.startMs) }}</p>
              </div>

              <div class="preview-stage" :class="`preview-stage--${previewCandidate.mediaKind}`">
                <video
                  v-if="previewCandidate.mediaKind === 'video'"
                  :ref="setMediaElement"
                  class="preview-media preview-media--video"
                  :src="mediaSrc || undefined"
                  controls
                  playsinline
                  preload="metadata"
                  :aria-label="`候选区间预览视频：${previewCandidate.sourceDisplayPath}`"
                  @loadedmetadata="handleLoadedMetadata"
                  @timeupdate="handleTimeUpdate"
                  @play="handleMediaPlay"
                  @ended="handleMediaEnded"
                  @error="handleMediaError"
                >
                  当前浏览器不支持 HTML5 视频播放。
                </video>
                <audio
                  v-else
                  :ref="setMediaElement"
                  class="preview-media preview-media--audio"
                  :src="mediaSrc || undefined"
                  controls
                  preload="metadata"
                  :aria-label="`候选区间预览音频：${previewCandidate.sourceDisplayPath}`"
                  @loadedmetadata="handleLoadedMetadata"
                  @timeupdate="handleTimeUpdate"
                  @play="handleMediaPlay"
                  @ended="handleMediaEnded"
                  @error="handleMediaError"
                >
                  当前浏览器不支持 HTML5 音频播放。
                </audio>
                <span v-if="mediaLoading && !mediaError" class="preview-loading-chip" role="status">正在载入源文件…</span>
              </div>

              <div class="range-progress" aria-hidden="true">
                <div class="range-track"><span :style="{ width: `${rangeProgressPercent}%` }" /></div>
                <div class="range-times">
                  <span>{{ formatMs(previewCandidate.startMs) }}</span>
                  <span class="range-current">当前 {{ formatMs(previewCurrentMs) }}</span>
                  <span>{{ formatMs(previewCandidate.endMs) }}</span>
                </div>
              </div>

              <div v-if="mediaError" class="preview-error" role="alert">
                <strong>源文件不可读</strong>
                <p>无法加载该候选的来源媒体：可能源文件已被移动或删除、不在允许的受管根内、格式不受浏览器支持，或登录状态已失效。可重试预览或切换其他候选。</p>
                <div class="preview-error-actions">
                  <button type="button" class="ghost-button ghost-button--small ghost-button--danger" @click="retryPreview">重试预览</button>
                </div>
              </div>
              <div v-else class="preview-status" aria-live="polite">
                <template v-if="rangeReached">
                  <span class="range-end-badge">到达区间终点</span>
                  <button type="button" class="replay-button" @click="replayRange">重听</button>
                  <span class="preview-status-note">已自动暂停；点击重听会回到区间起点。</span>
                </template>
                <template v-else-if="mediaLoading">
                  <span>正在读取源文件并定位到区间起点…</span>
                </template>
                <template v-else-if="autoPlayBlocked">
                  <span>已定位到区间起点；浏览器阻止了自动播放，请点击播放器播放。</span>
                </template>
                <template v-else>
                  <span>已定位到区间起点并尝试播放；到达区间终点前 15 ms 会自动暂停。</span>
                </template>
              </div>
            </template>

            <p class="preview-note">预览地址由后端按 Range 流式读取完整源文件，只在播放器内定位到候选区间，不复制源文件、不落永久切片。候选只用于筛选参考，不是人工作答。</p>
          </section>
        </aside>
      </div>
    </template>
  </section>
</template>

<style scoped>
.audio-page {
  --ink: #20322b;
  --ink-soft: #5b7165;
  --line: rgba(70, 104, 91, 0.14);
  --line-strong: rgba(70, 104, 91, 0.24);
  --mint: #7ebda4;
  --mint-deep: #3e7560;
  --gold: #c59a5b;
  --cream: #fffef9;
  --danger: #a04b3c;
  --serif: "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", "宋体", serif;
  --sans: "Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif;
  --mono: "JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
  padding: 34px 0 76px;
  color: var(--ink);
  font-family: var(--sans);
}

.audio-page :where(button, input, summary, a):focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

.page-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 20px;
}
.heading-copy { min-width: 0; }
.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 9px;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
}
.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gold);
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}
h1, h2, h3, h4 {
  margin: 0;
  font-family: var(--serif);
  font-weight: 700;
}
h1 {
  font-size: clamp(2rem, 3.6vw, 2.75rem);
  line-height: 1.24;
  letter-spacing: 0.015em;
}
.page-lead {
  max-width: 820px;
  margin: 10px 0 0;
  color: var(--ink-soft);
  font-size: 13px;
  line-height: 1.85;
}
.heading-side {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 11px;
}
.access-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid rgba(197, 154, 91, 0.36);
  border-radius: 999px;
  background: rgba(255, 254, 249, 0.74);
  color: #876637;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
}
.access-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--gold);
  box-shadow: 0 0 0 2px rgba(197, 154, 91, 0.16);
}
.back-link {
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
  border-bottom: 1px solid transparent;
}
.back-link:hover { border-color: currentColor; }

.state-card {
  padding: 26px 28px;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.84);
}
.state-card--denied {
  border-color: rgba(197, 154, 91, 0.36);
  background: #fffaf0;
}
.state-kicker {
  margin: 0 0 7px;
  color: #8d6e3f;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
}
.state-card h2 { font-size: 22px; }
.state-card p { margin: 9px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
.state-link {
  display: inline-flex;
  margin-top: 14px;
  padding: 7px 13px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
}
.state-link:hover { background: rgba(126, 189, 164, 0.12); }

.reference-banner {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 16px;
  padding: 13px 16px;
  border: 1px solid rgba(197, 154, 91, 0.4);
  border-radius: 15px;
  background: linear-gradient(120deg, #fff8ea, #fffdf6);
  box-shadow: 0 8px 22px rgba(93, 72, 36, 0.05);
}
.reference-banner--official {
  border-color: rgba(126, 189, 164, 0.4);
  background: linear-gradient(120deg, #f2faf5, #fbfefb);
}
.reference-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: rgba(197, 154, 91, 0.22);
  color: #8a642f;
  font-family: var(--serif);
  font-size: 15px;
  font-weight: 700;
}
.reference-icon--official { background: rgba(126, 189, 164, 0.2); color: #2e6b52; }
.reference-copy { min-width: 0; }
.reference-copy h2 { font-size: 16px; letter-spacing: 0.01em; }
.reference-copy p { margin: 5px 0 0; color: #6d5a3e; font-size: 12px; line-height: 1.75; }
.reference-banner--official .reference-copy p { color: #4c6e5e; }
.reference-meta { display: flex; flex-wrap: wrap; gap: 5px 7px; margin-top: 8px !important; }
.meta-tag {
  display: inline-flex;
  padding: 2px 8px;
  border: 1px solid rgba(197, 154, 91, 0.28);
  border-radius: 999px;
  background: rgba(255, 254, 249, 0.68);
  color: #7f6238;
  font-size: 10.5px;
  line-height: 1.6;
}
.meta-tag--emphasis { border-color: rgba(190, 92, 74, 0.26); color: #93503f; background: #fff7f4; }

.inline-banner {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 14px;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: rgba(255, 254, 249, 0.8);
  font-size: 12px;
  line-height: 1.7;
}
.inline-banner strong { display: block; color: #354f42; font-size: 12px; }
.inline-banner p { margin: 3px 0 0; color: #647a6e; overflow-wrap: anywhere; }
.inline-banner--info { align-items: center; justify-content: flex-start; border-color: rgba(126, 189, 164, 0.34); background: #f3faf6; }
.inline-banner--error { border-color: rgba(190, 92, 74, 0.3); background: #fff7f4; }
.inline-banner--error strong { color: #914437; }
.inline-banner--error p { color: #9b5b4e; }
.inline-banner--warning { border-color: rgba(197, 154, 91, 0.38); background: #fffaf0; }
.inline-banner--warning strong { color: #7d5c2c; }
.inline-banner--warning p { color: #7c6748; }
.mini-spinner {
  display: inline-block;
  flex: none;
  width: 15px;
  height: 15px;
  border: 2px solid rgba(62, 117, 96, 0.24);
  border-top-color: #3e7560;
  border-radius: 50%;
  animation: audio-spin 0.8s linear infinite;
}
@keyframes audio-spin { to { transform: rotate(360deg); } }

.primary-button, .ghost-button, .replay-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font: inherit;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}
.primary-button {
  min-height: 38px;
  padding: 8px 16px;
  border: 1px solid #356853;
  border-radius: 11px;
  background: linear-gradient(135deg, #1f4a39, #3e7560);
  color: #fffef9;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  box-shadow: 0 6px 16px rgba(31, 74, 57, 0.16);
}
.primary-button:hover:not(:disabled) { background: linear-gradient(135deg, #245441, #467f68); }
.primary-button--lg { min-height: 42px; padding: 9px 20px; font-size: 13px; }
.primary-button:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; }
.ghost-button {
  min-height: 34px;
  padding: 6px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: rgba(255, 254, 249, 0.72);
  color: #486c5c;
  font-size: 12px;
}
.ghost-button:hover:not(:disabled) { background: rgba(126, 189, 164, 0.13); border-color: rgba(126, 189, 164, 0.6); }
.ghost-button--small { min-height: 30px; padding: 4px 10px; font-size: 11.5px; border-radius: 9px; }
.ghost-button--danger { border-color: rgba(190, 92, 74, 0.3); color: #974b3d; }
.ghost-button--danger:hover:not(:disabled) { background: #fff3ef; border-color: rgba(190, 92, 74, 0.5); }
.ghost-button:disabled { opacity: 0.45; cursor: not-allowed; }

.workbench-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 366px;
  grid-template-areas:
    "scan preview"
    "params preview"
    "jobs preview"
    "candidates preview";
  gap: 18px;
  align-items: start;
}
.step-scan { grid-area: scan; }
.step-params { grid-area: params; }
.step-jobs { grid-area: jobs; }
.step-candidates { grid-area: candidates; }
.preview-column {
  grid-area: preview;
  position: sticky;
  top: 92px;
  min-width: 0;
  scroll-margin-top: 98px;
}
.card {
  border: 1px solid var(--line);
  border-radius: 20px;
  background: rgba(255, 254, 249, 0.86);
  box-shadow: 0 12px 30px rgba(36, 70, 55, 0.05);
}
.step-card { padding: 20px 22px 22px; }
.step-head { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.step-index {
  display: grid;
  flex: none;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 14px;
  background: linear-gradient(140deg, #1f4738, #467c67);
  color: #f6e7c4;
  font-family: var(--serif);
  font-size: 18px;
  font-weight: 700;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14), 0 6px 14px rgba(31, 71, 56, 0.16);
}
.step-title { min-width: 0; }
.card-kicker {
  margin: 0 0 3px;
  color: #7e9286;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
}
.step-title h2 { font-size: 23px; line-height: 1.3; }
.card-lead { margin: 0 0 14px; color: var(--ink-soft); font-size: 12.5px; line-height: 1.82; }
.card-lead code, .jobs-sub code, .field-hint code {
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(126, 189, 164, 0.13);
  color: #365f4c;
  font-family: var(--mono);
  font-size: 10.5px;
}
code { font-family: var(--mono); }

/* 扫描 */
.allowed-roots { margin-bottom: 11px; }
.field-label { display: block; margin: 0; color: #5f766a; font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
.root-list { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 6px; }
.root-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 6px 10px;
  border: 1px solid rgba(126, 189, 164, 0.4);
  border-radius: 10px;
  background: rgba(234, 247, 240, 0.66);
  color: #2f5b48;
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.6;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.root-chip:hover:not(:disabled) { background: rgba(219, 241, 229, 0.9); border-color: rgba(79, 147, 120, 0.6); }
.root-chip.is-selected { border-color: #4f9378; background: #e4f4eb; box-shadow: inset 0 0 0 1px rgba(79, 147, 120, 0.24); }
.root-chip:disabled { opacity: 0.55; cursor: not-allowed; }
.root-icon { flex: none; color: #6e9c86; font-size: 11px; line-height: 1.6; }
.root-path { min-width: 0; }
.muted-line { margin: 6px 0 0; color: #82948a; font-size: 11.5px; line-height: 1.7; }
.extension-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-bottom: 13px; }
.ext-list { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.ext-chip {
  padding: 1px 6px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.6);
  color: #4f6b5c;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.65;
}
.limit-hint { color: #82948a; font-size: 10.5px; line-height: 1.6; }
.scan-form, .params-form { display: flex; flex-direction: column; gap: 11px; }
.field-block { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.text-input {
  width: 100%;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid rgba(70, 104, 91, 0.22);
  border-radius: 10px;
  background: #fffef9;
  color: #263c31;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.text-input:hover:not(:disabled) { border-color: rgba(126, 189, 164, 0.7); }
.text-input:focus { border-color: #4f9378; box-shadow: 0 0 0 3px rgba(126, 189, 164, 0.16); outline: none; }
.text-input:disabled { opacity: 0.6; cursor: not-allowed; }
.text-input[aria-invalid="true"] { border-color: rgba(190, 92, 74, 0.6); }
.field-hint { margin: 0; color: #7b8f83; font-size: 10.8px; line-height: 1.72; }
.field-hint strong { color: #4b6a59; }
.form-error {
  margin: 5px 0 0;
  padding: 6px 9px;
  border: 1px solid rgba(190, 92, 74, 0.28);
  border-radius: 9px;
  background: #fff7f4;
  color: #9f4738;
  font-size: 11px;
  line-height: 1.65;
}
.form-error--focusable:focus { outline: 2px solid #4f9378; outline-offset: 2px; }
.form-notice {
  margin: 5px 0 0;
  padding: 6px 9px;
  border: 1px solid rgba(126, 189, 164, 0.36);
  border-radius: 9px;
  background: #f3faf6;
  color: #356b54;
  font-size: 11px;
  line-height: 1.65;
}
.form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.inline-spinner-note { color: #6a8174; font-size: 11px; }
.scan-results { margin-top: 16px; padding-top: 14px; border-top: 1px dashed var(--line); }
.scan-results-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 9px; }
.scan-summary { margin: 4px 0 0; color: #637a6d; font-size: 11.5px; line-height: 1.65; overflow-wrap: anywhere; }
.scan-summary strong { color: #2e5544; }
.button-row { display: flex; flex: none; flex-wrap: wrap; gap: 5px; }
.file-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 320px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.5);
}
.file-item + .file-item { border-top: 1px solid rgba(70, 104, 91, 0.08); }
.file-label { display: flex; align-items: flex-start; gap: 9px; padding: 8px 11px; cursor: pointer; }
.file-label:hover { background: rgba(126, 189, 164, 0.08); }
.choice-input { flex: none; width: 15px; height: 15px; margin: 2px 0 0; accent-color: #3e7560; cursor: pointer; }
.file-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.file-path { color: #2c4639; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.file-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; color: #7d9085; font-size: 10.5px; }
.file-ext { font-family: var(--mono); font-size: 10px; }
.empty-line {
  margin: 14px 0 0;
  padding: 18px 14px;
  border: 1px dashed var(--line-strong);
  border-radius: 12px;
  color: #7c9084;
  font-size: 12px;
  line-height: 1.72;
  text-align: center;
}

/* 参数 */
.config-missing { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 13px; border: 1px dashed var(--line-strong); border-radius: 12px; color: #6d8276; font-size: 12px; line-height: 1.7; }
.config-missing p { margin: 0; }
.params-form { gap: 16px; }
.field-group { min-width: 0; margin: 0; padding: 0; border: 0; }
.field-legend { margin: 0 0 7px; padding: 0; color: #2d483a; font-family: var(--serif); font-size: 15px; font-weight: 700; }
.legend-note { color: #87998e; font-family: var(--sans); font-size: 10.5px; font-weight: 400; }
.space-options, .device-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-bottom: 8px; }
.choice-card {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid rgba(70, 104, 91, 0.16);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.55);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}
.choice-card:hover { border-color: rgba(126, 189, 164, 0.6); background: rgba(247, 252, 248, 0.9); }
.choice-card.is-checked {
  border-color: rgba(79, 147, 120, 0.72);
  background: rgba(232, 246, 238, 0.84);
  box-shadow: inset 0 0 0 1px rgba(79, 147, 120, 0.22);
}
.choice-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.choice-title { color: #274436; font-size: 12.5px; font-weight: 600; line-height: 1.45; }
.choice-desc { color: #7b8f83; font-size: 10.5px; line-height: 1.55; }
.field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; margin-bottom: 8px; }
.field-grid .form-error { margin-top: 2px; }

/* 任务 */
.queue-notice {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid rgba(197, 154, 91, 0.34);
  border-radius: 12px;
  background: #fffaf0;
  color: #6f5a3c;
  font-size: 11.5px;
  line-height: 1.75;
}
.queue-notice strong { color: #7c5d2f; }
.queue-notice p { margin: 4px 0 0; }
.queue-meta { color: #8a7656; font-size: 10.8px; }
.submit-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.46);
}
.submit-summary { display: flex; flex-wrap: wrap; gap: 5px 14px; color: #5e7467; font-size: 11.5px; line-height: 1.65; }
.submit-summary strong { color: #2c4a3b; }
.submit-panel .form-error, .submit-panel .form-notice { margin-top: 0; }
.submit-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 2px; }
.submit-hint { flex: 1 1 200px; margin: 0; color: #788c80; font-size: 10.8px; line-height: 1.65; }
.jobs-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin: 18px 0 8px; padding-top: 15px; border-top: 1px dashed var(--line); }
.jobs-head h3 { font-size: 18px; line-height: 1.4; }
.jobs-sub { margin: 4px 0 0; color: #7d9085; font-size: 10.8px; line-height: 1.65; }
.loading-line { display: flex; align-items: center; gap: 8px; margin: 10px 0; color: #71867a; font-size: 11.5px; line-height: 1.7; }
.job-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 8px 0 0;
  padding: 0 2px 0 0;
  list-style: none;
  max-height: 264px;
  overflow-y: auto;
}
.job-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 9px 11px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.55);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.job-row:hover { border-color: rgba(126, 189, 164, 0.62); background: rgba(247, 252, 248, 0.92); }
.job-row.is-active { border-color: #4f9378; background: rgba(232, 246, 238, 0.86); box-shadow: 0 0 0 1px rgba(79, 147, 120, 0.26); }
.job-row-top { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; }
.job-id { color: #3a5548; font-family: var(--mono); font-size: 11px; }
.job-time { margin-left: auto; color: #84968b; font-size: 10.5px; white-space: nowrap; }
.job-row-meta { display: flex; flex-wrap: wrap; gap: 3px 12px; color: #73877c; font-size: 10.5px; line-height: 1.55; }
.job-tracking { color: #2f7358; font-weight: 600; }
.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-family: var(--sans);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}
.status-pill--queued { background: rgba(197, 154, 91, 0.2); color: #855f29; }
.status-pill--running { background: rgba(79, 147, 120, 0.18); color: #2c6a51; }
.status-pill--completed { background: #3e7560; color: #fffef9; }
.status-pill--failed { background: rgba(190, 92, 74, 0.16); color: #9a4334; }
.job-detail {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.48);
}
.job-placeholder { margin: 0; padding: 6px 2px; color: #7c9084; font-size: 12px; line-height: 1.75; }
.job-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.job-detail-head h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 18px; line-height: 1.4; }
.job-detail-id { margin: 4px 0 0; color: #7f9287; font-family: var(--mono); font-size: 10px; line-height: 1.6; overflow-wrap: anywhere; }
.tracking-chip {
  flex: none;
  margin: 0;
  padding: 4px 9px;
  border: 1px solid rgba(126, 189, 164, 0.42);
  border-radius: 999px;
  background: rgba(234, 246, 239, 0.72);
  color: #2d6b53;
  font-size: 10.5px;
  line-height: 1.55;
  white-space: nowrap;
}
.job-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 16px; margin: 12px 0; }
.job-facts dt, .result-grid dt { color: #899b90; font-size: 10px; line-height: 1.5; }
.job-facts dd, .result-grid dd { margin: 2px 0 0; color: #345043; font-size: 11.5px; line-height: 1.65; overflow-wrap: anywhere; }
.progress-block { margin: 9px 0 4px; padding: 10px 12px; border: 1px solid rgba(126, 189, 164, 0.32); border-radius: 12px; background: rgba(234, 246, 239, 0.6); }
.progress-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 10px; color: #365a49; font-size: 11.5px; font-weight: 600; line-height: 1.6; }
.progress-track { height: 6px; margin: 7px 0 6px; overflow: hidden; border-radius: 999px; background: rgba(70, 104, 91, 0.12); }
.progress-track > span { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #5b9d82, #8fc5ad); transition: width 0.3s ease; }
.job-failure { margin-top: 10px; padding: 11px 12px; border: 1px solid rgba(190, 92, 74, 0.3); border-radius: 12px; background: #fff7f4; color: #914437; font-size: 11.5px; line-height: 1.7; }
.job-failure-title { margin: 0 0 5px; font-family: var(--serif); font-size: 15px; font-weight: 700; color: #8d3f32; }
.job-failure p { margin: 3px 0 0; overflow-wrap: anywhere; }
.meta-label { display: inline-block; margin-right: 6px; color: #a66a5d; font-family: var(--mono); font-size: 9.5px; letter-spacing: 0.02em; }
.job-result-missing { margin: 10px 0 0; padding: 9px 11px; border: 1px dashed rgba(197, 154, 91, 0.42); border-radius: 10px; color: #7d5e31; font-size: 11.5px; line-height: 1.7; }
.job-result { margin-top: 13px; padding-top: 12px; border-top: 1px dashed var(--line); }
.job-result h4 { margin: 0 0 8px; font-size: 16px; }
.result-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 16px; margin: 0; }
.result-wide { grid-column: 1 / -1; }
.result-grid strong { color: #244536; }
.result-path { font-family: var(--mono); font-size: 10.5px !important; color: #425f50 !important; }
.warning-list { display: flex; flex-direction: column; gap: 3px; margin: 0; padding-left: 16px; color: #7b5c2d; font-size: 11px; line-height: 1.65; }
.job-files { margin-top: 12px; font-size: 11.5px; }
.job-files summary { color: #4a6b5a; font-weight: 600; cursor: pointer; }
.job-files ul { display: flex; flex-direction: column; gap: 5px; margin: 8px 0 0; padding: 0; list-style: none; max-height: 180px; overflow-y: auto; }
.job-files li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; padding: 5px 8px; border-radius: 8px; background: rgba(126, 189, 164, 0.08); color: #667e71; font-size: 10.5px; }
.job-files .file-path { flex: 1 1 200px; font-size: 11px; }

/* 候选 */
.candidate-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 10px; margin: 0 0 9px; }
.space-filter { display: flex; flex-wrap: wrap; gap: 5px; }
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.55);
  color: #4e6b5c;
  font: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.filter-chip:hover { border-color: rgba(126, 189, 164, 0.7); background: rgba(242, 250, 246, 0.9); }
.filter-chip.is-active { border-color: #2f604c; background: #2f604c; color: #fffef9; box-shadow: 0 5px 12px rgba(47, 96, 76, 0.16); }
.filter-count { display: inline-block; min-width: 18px; padding: 0 5px; border-radius: 999px; background: rgba(126, 189, 164, 0.18); color: inherit; font-family: var(--mono); font-size: 10px; line-height: 1.6; text-align: center; }
.filter-chip.is-active .filter-count { background: rgba(255, 254, 249, 0.22); }
.candidate-summary { margin: 0 0 8px; color: #6b8074; font-size: 11.5px; line-height: 1.7; }
.candidate-summary p { margin: 0; }
.candidate-summary strong { color: #314f40; }
.candidate-more-hint {
  margin-top: 5px !important;
  padding: 7px 10px;
  border: 1px solid rgba(197, 154, 91, 0.3);
  border-radius: 9px;
  background: #fffaf0;
  color: #7d5e31;
  font-size: 11px;
}
.refreshing-note { margin: 0 0 6px; color: #6f8578; font-size: 11px; }
.candidate-empty { padding: 24px 16px; border: 1px dashed var(--line-strong); border-radius: 13px; color: #788c80; font-size: 12px; line-height: 1.75; text-align: center; }
.candidate-empty-title { margin: 0 0 4px; color: #3c5a4b; font-family: var(--serif); font-size: 18px; font-weight: 700; }
.candidate-empty p { margin: 0; }
.candidate-list { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0 3px 0 0; list-style: none; max-height: 600px; overflow-y: auto; }
.candidate-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.58);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.candidate-row:hover { border-color: rgba(126, 189, 164, 0.62); background: rgba(247, 252, 248, 0.92); }
.candidate-row.is-active { border-color: #4f9378; background: rgba(232, 246, 238, 0.88); box-shadow: 0 0 0 1px rgba(79, 147, 120, 0.3); }
.candidate-row-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 5px 8px; }
.candidate-path { flex: 1 1 200px; min-width: 0; color: #2a4639; font-size: 12.5px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; }
.candidate-badges { display: inline-flex; flex: none; flex-wrap: wrap; align-items: center; gap: 4px; }
.space-pill { display: inline-flex; padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 1.6; white-space: nowrap; }
.space-pill--base { border: 1px solid rgba(126, 189, 164, 0.4); background: rgba(126, 189, 164, 0.16); color: #2f6a53; }
.space-pill--tuned { border: 1px solid rgba(197, 154, 91, 0.38); background: rgba(197, 154, 91, 0.16); color: #855f2a; }
.kind-pill { display: inline-flex; padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 1.65; white-space: nowrap; }
.kind-pill--video { background: rgba(88, 124, 166, 0.14); color: #40608a; }
.kind-pill--audio { background: rgba(197, 154, 91, 0.16); color: #845f2d; }
.previewing-pill { display: inline-flex; padding: 2px 7px; border-radius: 999px; background: #2f604c; color: #fffef9; font-size: 10px; font-weight: 600; line-height: 1.6; white-space: nowrap; }
.candidate-row-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 5px 14px; color: #5e7568; font-size: 11px; line-height: 1.6; }
.meta-item { display: inline-flex; align-items: baseline; gap: 5px; font-variant-numeric: tabular-nums; }
.meta-label { color: #8b9d92; font-size: 9.5px; letter-spacing: 0.02em; }
.meta-item--score { color: #2f5a47; font-family: var(--mono); font-size: 11px; font-weight: 600; }

/* 预览 */
.preview-card { padding: 18px 18px 16px; }
.preview-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 11px; }
.preview-head h2 { font-size: 22px; line-height: 1.3; }
.preview-empty { padding: 24px 16px; border: 1px dashed var(--line-strong); border-radius: 14px; color: #7b8f83; font-size: 12px; line-height: 1.75; text-align: center; }
.preview-empty-icon { display: grid; place-items: center; width: 40px; height: 40px; margin: 0 auto 9px; border-radius: 50%; background: rgba(126, 189, 164, 0.16); color: #3e7560; font-size: 16px; }
.preview-empty p { margin: 0; }
.preview-empty-sub { margin-top: 6px !important; color: #8a9c91; font-size: 10.8px; }
.preview-meta { margin-bottom: 9px; }
.preview-title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.score-chip { display: inline-flex; padding: 2px 8px; border: 1px solid var(--line); border-radius: 999px; background: rgba(255, 255, 255, 0.6); color: #476455; font-family: var(--mono); font-size: 10px; line-height: 1.6; }
.preview-source { margin: 8px 0 0; color: #2a4639; font-size: 12.5px; font-weight: 600; line-height: 1.55; overflow-wrap: anywhere; }
.preview-range-text { margin: 4px 0 0; color: #667d70; font-size: 11px; line-height: 1.6; font-variant-numeric: tabular-nums; }
.preview-stage { position: relative; display: flex; align-items: center; justify-content: center; min-height: 176px; margin-top: 10px; overflow: hidden; border: 1px solid rgba(32, 50, 43, 0.24); border-radius: 14px; background: #10231c; }
.preview-stage--audio { min-height: 96px; padding: 10px; background: linear-gradient(135deg, #204236, #2f5b49); }
.preview-media { display: block; width: 100%; }
.preview-media--video { max-height: 330px; background: #0d1d17; }
.preview-media--audio { background: transparent; }
.preview-loading-chip { position: absolute; top: 8px; right: 8px; padding: 3px 8px; border-radius: 999px; background: rgba(12, 28, 22, 0.74); color: #eef7f1; font-size: 10px; line-height: 1.55; }
.range-progress { margin-top: 9px; }
.range-track { height: 5px; overflow: hidden; border-radius: 999px; background: rgba(70, 104, 91, 0.12); }
.range-track > span { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #5b9d82, #c5a05b); transition: width 0.12s linear; }
.range-times { display: flex; justify-content: space-between; gap: 6px; margin-top: 5px; color: #7e9286; font-size: 10px; line-height: 1.5; font-variant-numeric: tabular-nums; }
.range-current { color: #3c5e4d; font-weight: 600; }
.preview-error { margin-top: 10px; padding: 10px 11px; border: 1px solid rgba(190, 92, 74, 0.32); border-radius: 12px; background: #fff7f4; color: #934639; font-size: 11.5px; line-height: 1.7; }
.preview-error strong { display: block; margin-bottom: 3px; font-family: var(--serif); font-size: 14px; }
.preview-error p { margin: 0; }
.preview-error-actions { margin-top: 7px; }
.preview-status { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-height: 30px; margin-top: 9px; color: #60786b; font-size: 11.5px; line-height: 1.65; }
.range-end-badge { display: inline-flex; padding: 3px 9px; border: 1px solid rgba(197, 154, 91, 0.38); border-radius: 999px; background: rgba(197, 154, 91, 0.18); color: #7c5a28; font-size: 11px; font-weight: 600; line-height: 1.6; }
.replay-button { min-height: 30px; padding: 4px 12px; border: 1px solid #3e7560; border-radius: 999px; background: #fffef9; color: #2f6a53; font-size: 11.5px; font-weight: 600; }
.replay-button:hover { background: rgba(126, 189, 164, 0.16); }
.preview-status-note { color: #8a9c91; font-size: 10.5px; }
.preview-note { margin: 12px 0 0; padding-top: 10px; border-top: 1px dashed var(--line); color: #7f9286; font-size: 10.5px; line-height: 1.72; }

/* 响应式 */
@media (max-width: 980px) {
  .workbench-grid {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "scan"
      "params"
      "jobs"
      "candidates"
      "preview";
  }
  .preview-column { position: static; scroll-margin-top: 124px; }
  .candidate-list { max-height: 60vh; }
  .preview-stage { min-height: 200px; }
}

@media (max-width: 760px) {
  .audio-page { width: min(100% - 28px, 1180px); padding: 24px 0 56px; }
  .page-heading { align-items: flex-start; flex-direction: column; gap: 10px; }
  .heading-side { align-items: flex-start; flex-direction: row; flex-wrap: wrap; gap: 9px 12px; }
  .step-card { padding: 16px 15px 18px; }
  .step-index { width: 36px; height: 36px; border-radius: 12px; font-size: 16px; }
  .step-title h2 { font-size: 20px; }
  .scan-results-head { flex-direction: column; }
  .job-detail-head { flex-direction: column; }
  .job-time { margin-left: 0; }
  .preview-column { scroll-margin-top: 148px; }
}

@media (max-width: 620px) {
  .field-grid, .space-options, .device-options { grid-template-columns: 1fr; }
  .result-grid { grid-template-columns: 1fr; }
  .candidate-toolbar { align-items: stretch; }
  .candidate-badges { flex: 1 1 100%; }
  .job-row-meta { gap: 3px 10px; }
  .preview-head { align-items: center; }
  .reference-banner { padding: 11px 12px; }
  .inline-banner { flex-direction: column; }
  .file-list { max-height: 280px; }
  .job-list { max-height: 240px; }
}

@media (prefers-reduced-motion: reduce) {
  .primary-button, .ghost-button, .replay-button, .root-chip, .choice-card, .job-row, .candidate-row, .filter-chip, .progress-track > span, .range-track > span { transition: none; }
  .mini-spinner { animation: none; }
}
</style>

