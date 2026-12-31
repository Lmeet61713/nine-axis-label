/**
 * 模块：离线 MP4 切片与本地落盘（离线数据切分第一版 · 2026-12-23）
 * 职责：校验操作者超管权限、读取 MP4 时长/哈希/源时间戳，按源哈希12位+pet_size+segment_seconds 去重，按 1–10 秒逐段调用 FastAPI GPU 切片服务（NVDEC+NVENC），成功后原子写入 data_video 表。
 * 边界：离线切片编排层（CLI 与 HTTP 导入任务共用）；权限/去重/命名/落盘/data_video 写库在 Fastify；ffmpeg GPU 编码由 services/inference FastAPI 完成；不修改原视频，不写旧 data。
 * 关联：scripts/import-video.ts、HTTP video-imports 路由、services/inference/main.py、media/ffmpegTools.ts（ffprobe 路径解析）、prisma data_video；切分命名 small|large_{hash12}_{源时间}_{序号4}.mp4。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadEnv } from '../config/env.ts'
import { prisma } from '../db/prisma.ts'
import { ffmpegSetupHint, resolveFfprobe } from './ffmpegTools.ts'

export type PetSize = 'small' | 'large'
export type TimestampSource = 'filename' | 'override' | 'mtime'

export interface VideoSplitOptions {
  inputFile: string
  outputDir: string
  seconds: number
  petSize: PetSize
  /** 执行者用户名；必须是 active 且 role.canImportSplit=true（当前即 super_admin）。 */
  operatorUsername?: string
  /** 写入 data.video_url 的 URL 前缀；省略时使用输出目录的 file:// URL。 */
  urlPrefix?: string
  /** 可选：手动覆盖源视频时间戳（14 位 YYYYMMDDHHmmss）。 */
  timestamp?: string
  /** 逻辑源文件名（浏览器上传时临时文件可能改名；用于时间戳与 raw_video）；默认取 inputFile 的 basename。 */
  sourceFilename?: string
  /** 可选：调用方已计算的源文件 SHA-256（64 位小写十六进制）；省略时由本服务读取文件计算。 */
  sourceHash?: string
  /** 时长/命名/防重检查完成、即将开始逐段转码时回调总段数。 */
  onPlan?: (totalClips: number) => void
  onProgress?: (progress: VideoSplitProgress) => void
}

export interface VideoSplitProgress {
  completed: number
  total: number
  currentFile: string
}

export interface SplitClip {
  filename: string
  sequence: number
  path: string
  url: string
  startSeconds: number
  endSeconds: number
}

export interface VideoSplitResult {
  inputFile: string
  sourceFilename: string
  outputDir: string
  operator: { userId: string; username: string }
  sourceHash: string
  shortHash: string
  timestamp: string
  timestampSource: TimestampSource
  seconds: number
  petSize: PetSize
  durationSeconds: number
  totalClips: number
  clips: SplitClip[]
}

export class VideoSplitError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'VideoSplitError'
    this.code = code
  }
}

export interface ExistingVideoSplit {
  videoId: number
  rawVideo: string
  petSize: string
  segmentSeconds: number
  filePath: string
}

/**
 * 按「源视频哈希前 12 位 + 体型 + 窗口秒数」查已有切片。
 * 哈希不新增列：从 data_video.file_path 的文件名 `{petSize}_{hash12}_` 段识别；本次源哈希仍由源 MP4 的 SHA-256 前 12 位得出。
 */
export async function findExistingVideoSplit(input: { shortHash: string; petSize: PetSize; seconds: number }): Promise<ExistingVideoSplit | null> {
  return await prisma.dataVideo.findFirst({
    where: {
      petSize: input.petSize,
      segmentSeconds: input.seconds,
      filePath: { contains: `${input.petSize}_${input.shortHash}_` },
    },
    select: { videoId: true, rawVideo: true, petSize: true, segmentSeconds: true, filePath: true },
    orderBy: { videoId: 'asc' },
  })
}

export function duplicateVideoMessage(existing: ExistingVideoSplit): string {
  const sizeLabel = existing.petSize === 'small' ? '小体型' : existing.petSize === 'large' ? '大体型' : existing.petSize
  return `该视频已经按 ${existing.segmentSeconds} 秒 / ${sizeLabel} 切分过，请更换视频源，或调整秒数/体型后再试。`
}

interface ProbeResult {
  durationSeconds: number
  width: number
  height: number
  hasAudio: boolean
}

interface ClipPlan {
  sequence: number
  filename: string
  startSeconds: number
  endSeconds: number
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/** 解析 14 位 YYYYMMDDHHmmss，并做日历合法性校验。 */
export function isValidSourceTimestamp(value: string): boolean {
  if (!/^\d{14}$/.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(4, 6))
  const day = Number(value.slice(6, 8))
  const hour = Number(value.slice(8, 10))
  const minute = Number(value.slice(10, 12))
  const second = Number(value.slice(12, 14))
  if (year < 2000 || year > 2099 || hour > 23 || minute > 59 || second > 59) return false
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  )
}

/** 从原视频文件名提取第一个合法的 14 位年月日时分秒（如 DJI_20261201135614_0055_D.MP4）。 */
export function extractSourceTimestamp(filename: string): string | null {
  for (const match of filename.matchAll(/(?<!\d)(\d{14})(?!\d)/g)) {
    const candidate = match[1]
    if (candidate && isValidSourceTimestamp(candidate)) return candidate
  }
  return null
}

function shanghaiParts(date: Date): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value ?? 0)
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  }
}

/** 文件名的 14 位时间（优先）→ 显式覆盖 → 文件修改时间（上海时区）回退。 */
export function resolveSourceTimestamp(filename: string, mtime: Date, override?: string): { timestamp: string; source: TimestampSource } {
  if (override) {
    if (!isValidSourceTimestamp(override)) throw new VideoSplitError('INVALID_TIMESTAMP', '--timestamp 必须是合法的 14 位 YYYYMMDDHHmmss')
    return { timestamp: override, source: 'override' }
  }
  const fromName = extractSourceTimestamp(filename)
  if (fromName) return { timestamp: fromName, source: 'filename' }
  const parts = shanghaiParts(mtime)
  const fallback = `${parts.year}${pad(parts.month)}${pad(parts.day)}${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}`
  return { timestamp: fallback, source: 'mtime' }
}

export function buildClipName(petSize: PetSize, shortHash: string, timestamp: string, sequence: number): string {
  return `${petSize}_${shortHash}_${timestamp}_${pad(sequence, 4)}.mp4`
}

function buildVideoUrl(urlPrefix: string | undefined, outputDir: string, filename: string): string {
  const prefix = urlPrefix?.trim()
  if (prefix) return `${prefix.replace(/\/+$/, '')}/${encodeURIComponent(filename)}`
  return pathToFileURL(join(outputDir, filename)).href
}

function runProcess(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => reject(error))
    child.on('close', (code) => {
      if (code === 0) resolvePromise({ stdout, stderr })
      else reject(new VideoSplitError('FFMPEG_FAILED', `${command} 退出码 ${code ?? '未知'}：${stderr.trim().slice(-800) || '无错误输出'}`))
    })
  })
}

export async function sha256File(filePath: string): Promise<string> {
  return await new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}

async function probeVideo(filePath: string): Promise<ProbeResult> {
  const ffprobe = resolveFfprobe()
  let result: { stdout: string; stderr: string }
  try {
    result = await runProcess(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath])
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new VideoSplitError('FFPROBE_NOT_FOUND', `ffprobe 不可用（${ffprobe}）。${ffmpegSetupHint('ffprobe')}`)
    }
    throw error
  }
  let parsed: { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[] }
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed
  } catch {
    throw new VideoSplitError('INVALID_VIDEO', 'ffprobe 无法解析该 MP4；请确认文件是有效视频。')
  }
  const streams = parsed.streams ?? []
  const videoStream = streams.find((stream) => stream.codec_type === 'video')
  const durationSeconds = Number(parsed.format?.duration ?? videoStream?.duration)
  if (!videoStream || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new VideoSplitError('INVALID_VIDEO', '文件中没有可切分的视频流，或时长无效。')
  }
  return {
    durationSeconds,
    width: Number(videoStream.width ?? 0),
    height: Number(videoStream.height ?? 0),
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
  }
}

/**
 * 调用 FastAPI GPU 切片服务（NVDEC/NVENC）完成单个片段编码；本函数不做本地 CPU 回退。
 * 超时 315s：FastAPI 内部单段超时 300s，留出网络与序列化余量。
 */
export async function sliceClip(gpuSplitUrl: string, inputFile: string, outputFile: string, startSeconds: number, durationSeconds: number): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${gpuSplitUrl.replace(/\/+$/, '')}/api/split-clip`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input_path: inputFile,
        output_path: outputFile,
        start_seconds: startSeconds,
        duration_seconds: durationSeconds,
      }),
      signal: AbortSignal.timeout(315_000),
    })
  } catch (error) {
    const reason = error instanceof Error ? (error.name === 'TimeoutError' ? '请求超时' : error.message) : String(error)
    throw new VideoSplitError('GPU_SPLIT_UNAVAILABLE', `GPU 切片服务不可用（${gpuSplitUrl}）：${reason}。请确认 FastAPI 切片服务已启动（pnpm dev:inference）。`)
  }
  if (!response.ok) {
    let detail = ''
    try {
      const payload = (await response.json()) as { detail?: unknown }
      if (typeof payload.detail === 'string') detail = payload.detail
    } catch {
      detail = (await response.text().catch(() => '')).slice(0, 800)
    }
    throw new VideoSplitError('GPU_SPLIT_FAILED', `GPU 切片服务失败（HTTP ${response.status}）：${detail || '无详情'}`)
  }
}

/** 主要服务入口：幂等/防重、临时目录切分、写入 data_video；任一步失败清理临时产物。 */
export async function splitVideoFile(options: VideoSplitOptions): Promise<VideoSplitResult> {
  if (!Number.isInteger(options.seconds) || options.seconds < 1 || options.seconds > 10) {
    throw new VideoSplitError('INVALID_SECONDS', '--seconds 必须是 1 到 10 的整数')
  }
  if (options.petSize !== 'small' && options.petSize !== 'large') {
    throw new VideoSplitError('INVALID_PET_SIZE', '--size 只能是 small 或 large')
  }

  const inputFile = resolve(options.inputFile)
  const outputDir = resolve(options.outputDir)
  const sourceFilename = basename(options.sourceFilename ?? inputFile)
  let inputStat
  try {
    inputStat = await stat(inputFile)
  } catch {
    throw new VideoSplitError('INPUT_NOT_FOUND', `找不到输入视频：${inputFile}`)
  }
  if (!inputStat.isFile()) throw new VideoSplitError('INPUT_NOT_FILE', `输入不是文件：${inputFile}`)
  if (extname(inputFile).toLowerCase() !== '.mp4') throw new VideoSplitError('INVALID_EXTENSION', '只接受 .mp4 文件')
  if (extname(sourceFilename).toLowerCase() !== '.mp4') throw new VideoSplitError('INVALID_EXTENSION', '源文件名必须是 .mp4')

  const operatorUsername = options.operatorUsername ?? 'superadmin'
  const operator = await prisma.user.findUnique({ where: { username: operatorUsername }, include: { role: true } })
  if (!operator || operator.status !== 'active' || !operator.role.canImportSplit) {
    throw new VideoSplitError('FORBIDDEN', '当前操作者没有 can_import_split 权限（需要启用的超级管理员）')
  }

  const sourceHash = options.sourceHash ?? (await sha256File(inputFile))
  if (!/^[0-9a-f]{64}$/.test(sourceHash)) throw new VideoSplitError('INVALID_SOURCE_HASH', '源文件哈希必须是 64 位小写十六进制')
  const shortHash = sourceHash.slice(0, 12)
  const duplicate = await findExistingVideoSplit({ shortHash, petSize: options.petSize, seconds: options.seconds })
  if (duplicate) throw new VideoSplitError('ALREADY_SPLIT', duplicateVideoMessage(duplicate))

  const probe = await probeVideo(inputFile)
  const timestampInfo = resolveSourceTimestamp(sourceFilename, inputStat.mtime, options.timestamp)
  const durationSeconds = Math.round(probe.durationSeconds * 1000) / 1000
  const totalClips = Math.max(1, Math.ceil(durationSeconds / options.seconds))
  const plans: ClipPlan[] = []
  for (let index = 0; index < totalClips; index += 1) {
    const startSeconds = Math.round(index * options.seconds * 1000) / 1000
    const endSeconds = Math.round(Math.min((index + 1) * options.seconds, durationSeconds) * 1000) / 1000
    if (endSeconds <= startSeconds) continue
    const filename = buildClipName(options.petSize, shortHash, timestampInfo.timestamp, index + 1)
    plans.push({
      sequence: index + 1,
      filename,
      startSeconds,
      endSeconds,
    })
  }
  if (plans.length === 0) throw new VideoSplitError('EMPTY_PLAN', '视频过短，无法生成有效切片')

  const clips: SplitClip[] = plans.map((plan) => ({
    filename: plan.filename,
    sequence: plan.sequence,
    path: join(outputDir, plan.filename),
    url: buildVideoUrl(options.urlPrefix, outputDir, plan.filename),
    startSeconds: plan.startSeconds,
    endSeconds: plan.endSeconds,
  }))

  // 同名文件或 data_video 已记录的 file_path 均拒绝，避免覆盖本地文件或重复入库。
  const existing = await prisma.dataVideo.findFirst({
    where: { filePath: { in: clips.map((clip) => clip.path) } },
    select: { videoId: true, filePath: true },
  })
  if (existing) {
    throw new VideoSplitError(
      'ALREADY_SPLIT',
      `输出路径已在 data_video 中有记录（video_id=${existing.videoId}）：${existing.filePath}。为避免重复入库，本次不执行；请更换输出文件夹或清理旧记录后重试。`,
    )
  }

  for (const clip of clips) {
    if (existsSync(clip.path)) {
      throw new VideoSplitError('FILE_EXISTS', `输出目录已有同名文件：${clip.filename}；请清空/更换输出目录后重试。`)
    }
  }

  await mkdir(outputDir, { recursive: true })
  options.onPlan?.(clips.length)
  const gpuSplitUrl = loadEnv().GPU_SPLIT_URL

  const stagingDir = join(outputDir, `.video-split-${shortHash}-${Date.now().toString(36)}`)
  await mkdir(stagingDir)
  const movedFiles: string[] = []
  try {
    for (let index = 0; index < plans.length; index += 1) {
      const plan = plans[index]!
      await sliceClip(gpuSplitUrl, inputFile, join(stagingDir, plan.filename), plan.startSeconds, Math.max(0.001, plan.endSeconds - plan.startSeconds))
      await stat(join(stagingDir, plan.filename))
      options.onProgress?.({ completed: index + 1, total: plans.length, currentFile: plan.filename })
    }

    for (const clip of clips) {
      await rename(join(stagingDir, clip.filename), clip.path)
      movedFiles.push(clip.path)
    }

    await prisma.$transaction(async (tx) => {
      await tx.dataVideo.createMany({
        data: clips.map((clip) => ({
          rawVideo: sourceFilename.slice(0, 255),
          startSeconds: clip.startSeconds,
          endSeconds: clip.endSeconds,
          filePath: clip.path,
          url: clip.url,
          petSize: options.petSize,
          segmentSeconds: options.seconds,
        })),
      })
    })
  } catch (error) {
    // 只有“事务尚未提交”的失败才能回删已移动成品；提交成功后的清理放在 try 外，避免误删已入库文件。
    for (const moved of movedFiles) await rm(moved, { force: true }).catch(() => undefined)
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }

  // 数据库已提交：staging 清理失败只记录，绝不回删正式目录成品（否则会留下有 data_video 行、无文件的悬挂记录）。
  await rm(stagingDir, { recursive: true, force: true }).catch((error: unknown) => {
    console.warn(`[videoSplit] 临时目录清理失败（切片与 data_video 已提交，成品保留）：${stagingDir}`, error)
  })

  return {
    inputFile,
    sourceFilename,
    outputDir,
    operator: { userId: operator.userId, username: operator.username },
    sourceHash,
    shortHash,
    timestamp: timestampInfo.timestamp,
    timestampSource: timestampInfo.source,
    seconds: options.seconds,
    petSize: options.petSize,
    durationSeconds,
    totalClips: clips.length,
    clips,
  }
}
