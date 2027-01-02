/**
 * 模块：音频分析的领域类型（音频候选工作台 · 2027-01-02）
 * 职责：定义受管文件分析请求、Python `audio_dog segment` 映射结果、候选区间、参考集与任务视图共享的 TypeScript 类型；保持 base/tuned 分开、不包含门控/四分类输出。
 * 边界：只有类型与纯数据结构，不读写数据库/文件，不包含队列实现或 HTTP 路由。
 * 关联：segmentCli.ts、analysisJobs.ts、routes/audio.ts、web AppAudioView.vue；ADR-0031。
 */
import type { AudioMediaKind, AudioScanFile } from './paths.ts'

export type AudioEmbeddingSpace = 'base' | 'tuned'
export type AudioInferenceDevice = 'cuda' | 'cpu'

export interface AudioAnalysisOptions {
  spaces: AudioEmbeddingSpace[]
  lowThreshold: number
  highThreshold: number
  minIntervalMs: number
  maxIntervalMs: number
  device: AudioInferenceDevice
}

export interface AudioCandidate {
  source: string
  embeddingSpace: AudioEmbeddingSpace
  startMs: number
  endMs: number
  score: number
}

export interface AudioSucceededPair {
  source: string
  embeddingSpace: AudioEmbeddingSpace
  durationMs: number | null
  windowCount: number | null
  cacheHit: boolean | null
}

export interface AudioSourceError {
  source: string | null
  embeddingSpace: string | null
  code: string
  message: string
}

export interface AudioReferenceSet {
  status: string
  isOfficialReferenceSet: boolean
  label: string
  count: number
  warning: string | null
}

export interface AudioScoreCacheSummary {
  hits: number
  misses: number
}

/** Python CLI 的领域映射结果；raw 只用于运行报告，不通过 API 返回。 */
export interface AudioSegmentRunResult {
  candidates: AudioCandidate[]
  succeededPairs: AudioSucceededPair[]
  errors: AudioSourceError[]
  warnings: string[]
  actualDevice: string
  referenceSet: AudioReferenceSet
  elapsedSeconds: number | null
  scoreCache: AudioScoreCacheSummary | null
  raw: Record<string, unknown>
}

export interface AudioJobFileView {
  displayPath: string
  kind: AudioMediaKind
  sizeBytes: number
}

export interface AudioJobResultView {
  candidateCount: number
  removedCandidateCount: number
  fileCount: number
  elapsedSeconds: number | null
  actualDevice: string | null
  referenceSet: AudioReferenceSet | null
  warnings: string[]
  reportPath: string | null
  scoreCache: AudioScoreCacheSummary | null
}

export type AudioJobStatus = 'queued' | 'running' | 'completed' | 'failed'

export interface AudioAnalysisJobView {
  jobId: string
  status: AudioJobStatus
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  files: AudioJobFileView[]
  spaces: AudioEmbeddingSpace[]
  lowThreshold: number
  highThreshold: number
  minIntervalMs: number
  maxIntervalMs: number
  device: AudioInferenceDevice
  progress: { completedFiles: number; totalFiles: number }
  result: AudioJobResultView | null
  errorCode: string | null
  error: string | null
}

export interface AudioJobInput {
  files: AudioScanFile[]
  options: AudioAnalysisOptions
  actorUserId: string
}
