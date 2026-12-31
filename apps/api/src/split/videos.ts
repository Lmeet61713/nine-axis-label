/**
 * 模块：视频文件夹扫描与起点识别（CSV 切分计划 · 2026-12-28）
 * 职责：读取顶层视频文件，用 ffprobe 取视频流/时长/creation_time；按 video_starts.csv、文件名 14 位时间、creation_time 的优先级确定起点。
 * 边界：只读源视频；不使用 GPU/不切片；不从视频时长反推起点；视频开始时间精度由文件名/元数据/覆盖文件决定。
 * 关联：split/types.ts、split/time.ts、split/planner.ts、media/ffmpegTools.ts（ffprobe 路径解析）。
 */
import { spawn } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { parse } from 'csv-parse/sync'
import { ffmpegSetupHint, resolveFfprobe } from '../media/ffmpegTools.ts'
import { naiveCstMs, parseSingleDateTime } from './time.ts'
import { SplitPlanError, type VideoInfo, type VideoStartSource } from './types.ts'

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.m4v',
  '.ts',
  '.mts',
  '.m2ts',
  '.webm',
  '.flv',
  '.wmv',
  '.mpg',
  '.mpeg',
  '.3gp',
])

interface StartOverride {
  startMs: number | null
  offsetSec: number | null
}

interface ProbeResult {
  durationMs: number
  creationMs: number | null
  hasVideo: boolean
  error: string | null
}

export interface VideoScanResult {
  videos: VideoInfo[]
  warnings: string[]
  ignoredFiles: number
  subdirectories: number
}

function runProcess(command: string, args: string[], timeoutMs = 60_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${command} 超时`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr })
    })
  })
}

function parseCreationTime(value: string | undefined): number | null {
  if (!value) return null
  let text = value.trim().replace(/(\.\d{3})\d+/, '$1')
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) text += 'Z'
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? ms : null
}

async function probeVideo(filePath: string): Promise<ProbeResult> {
  const ffprobe = resolveFfprobe()
  let result: { code: number | null; stdout: string; stderr: string }
  try {
    result = await runProcess(ffprobe, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ])
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    return {
      durationMs: 0,
      creationMs: null,
      hasVideo: false,
      error: missing ? `ffprobe 调用失败（${ffprobe}）：${ffmpegSetupHint('ffprobe')}` : `ffprobe 调用失败：${reason}`,
    }
  }
  if (result.code !== 0) {
    return {
      durationMs: 0,
      creationMs: null,
      hasVideo: false,
      error: `ffprobe 无法解析：${result.stderr.trim().slice(0, 240) || '无错误输出'}`,
    }
  }
  let parsed: {
    format?: { duration?: string; tags?: Record<string, string> }
    streams?: Array<{ codec_type?: string; duration?: string }>
  }
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed
  } catch {
    return { durationMs: 0, creationMs: null, hasVideo: false, error: 'ffprobe 输出不是合法 JSON' }
  }
  const streams = parsed.streams ?? []
  const videoStream = streams.find((stream) => stream.codec_type === 'video')
  const durationSeconds = Number(parsed.format?.duration ?? videoStream?.duration)
  const tags = parsed.format?.tags ?? {}
  return {
    durationMs: Number.isFinite(durationSeconds) && durationSeconds > 0 ? Math.round(durationSeconds * 1000) : 0,
    creationMs: parseCreationTime(tags.creation_time),
    hasVideo: Boolean(videoStream),
    error: null,
  }
}

function parseVideoFilenameStart(name: string): number | null {
  const matches = name.matchAll(/(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/g)
  for (const match of matches) {
    const ms = naiveCstMs(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    )
    if (ms !== null) return ms
  }
  return null
}

async function readStartOverrides(videoDir: string): Promise<Record<string, StartOverride>> {
  const path = join(videoDir, 'video_starts.csv')
  let fileStat
  try {
    fileStat = await stat(path)
  } catch {
    return {}
  }
  if (!fileStat.isFile()) return {}
  let records: string[][]
  try {
    records = parse(await readFile(path), {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: false,
      trim: false,
    }) as string[][]
  } catch (error) {
    throw new SplitPlanError(
      'VIDEO_STARTS_INVALID',
      `video_starts.csv 解析失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const header = (records[0] ?? []).map((cell) => cell.replace(/^\uFEFF/, '').trim().toLowerCase())
  if (header.length === 0) throw new SplitPlanError('VIDEO_STARTS_INVALID', 'video_starts.csv 缺少表头')
  const nameIndex = header.findIndex((cell) => cell === 'video' || cell === 'name')
  const startIndex = header.findIndex((cell) => cell === 'start')
  const offsetIndex = header.findIndex((cell) => cell === 'offset_sec')
  if (nameIndex < 0) throw new SplitPlanError('VIDEO_STARTS_INVALID', 'video_starts.csv 缺少 video/name 列')
  const overrides: Record<string, StartOverride> = {}
  for (let i = 1; i < records.length; i += 1) {
    const row = records[i]
    if (!row) continue
    const name = (row[nameIndex] ?? '').trim()
    if (!name) continue
    const startText = startIndex >= 0 ? (row[startIndex] ?? '').trim() : ''
    const offsetText = offsetIndex >= 0 ? (row[offsetIndex] ?? '').trim() : ''
    const startMs = startText ? parseSingleDateTime(startText) : null
    if (startText && startMs === null) {
      throw new SplitPlanError('VIDEO_STARTS_INVALID', `video_starts.csv 第 ${i} 行 start 无效：${startText}`)
    }
    let offsetSec: number | null = null
    if (offsetText) {
      offsetSec = Number(offsetText)
      if (!Number.isFinite(offsetSec)) {
        throw new SplitPlanError('VIDEO_STARTS_INVALID', `video_starts.csv 第 ${i} 行 offset_sec 无效：${offsetText}`)
      }
    }
    overrides[name] = { startMs, offsetSec }
  }
  return overrides
}

/**
 * 扫描视频文件夹顶层文件，返回按起点排序的视频列表；不可用视频保留在列表里，供计划展示。
 * 只读源文件；不复制、不切片、不推断视频时长与起点的相位关系。
 */
export async function discoverVideos(videoDir: string): Promise<VideoScanResult> {
  let entries
  try {
    entries = await readdir(videoDir, { withFileTypes: true })
  } catch (error) {
    throw new SplitPlanError(
      'VIDEO_DIR_UNREADABLE',
      `视频文件夹无法读取：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const overrides = await readStartOverrides(videoDir)
  const warnings: string[] = []
  let ignoredFiles = 0
  let subdirectories = 0
  const names: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      subdirectories += 1
      continue
    }
    if (!entry.isFile()) {
      ignoredFiles += 1
      continue
    }
    if (!VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      ignoredFiles += 1
      continue
    }
    names.push(entry.name)
  }
  names.sort()
  if (subdirectories > 0) warnings.push(`视频文件夹下有 ${subdirectories} 个子文件夹未扫描（仅扫描顶层）`)

  const videos: VideoInfo[] = []
  for (const name of names) {
    const path = join(videoDir, name)
    let fileStat
    try {
      fileStat = await stat(path)
    } catch (error) {
      videos.push({
        name,
        path,
        size: 0,
        mtimeMs: 0,
        durationMs: 0,
        startMs: null,
        endMs: null,
        startSource: 'none',
        creationMs: null,
        warnings: [],
        usable: false,
        error: `读取文件信息失败：${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }
    const probe = await probeVideo(path)
    const filenameMs = parseVideoFilenameStart(name)
    const creationMs = probe.creationMs
    const override = overrides[name]
    const startWarnings: string[] = []
    if (filenameMs !== null && creationMs !== null) {
      const diff = Math.abs(filenameMs - creationMs) / 1000
      if (diff > 0.5) startWarnings.push(`文件名起点与 creation_time 相差 ${diff.toFixed(1)} 秒`)
    }

    let startMs: number | null = null
    let startSource: VideoStartSource = 'none'
    if (override?.startMs != null) {
      startMs = override.startMs
      startSource = 'video_starts'
    } else if (filenameMs !== null) {
      startMs = filenameMs + Math.round((override?.offsetSec ?? 0) * 1000)
      startSource = 'filename'
    } else if (creationMs !== null) {
      startMs = creationMs
      startSource = 'creation_time'
    }

    let error: string | null = probe.error
    if (!error && !probe.hasVideo) error = '文件里没有视频流'
    if (!error && probe.durationMs <= 0) error = '读不到视频时长'
    if (!error && startMs === null) error = '没有可用起点（文件名无 14 位时间、creation_time 无效且无 video_starts 覆盖）'
    const durationMs = probe.durationMs
    const usable = error === null && startMs !== null && durationMs > 0
    videos.push({
      name,
      path,
      size: fileStat.size,
      mtimeMs: Math.round(fileStat.mtimeMs),
      durationMs,
      startMs,
      endMs: startMs !== null && durationMs > 0 ? startMs + durationMs : null,
      startSource,
      creationMs,
      warnings: startWarnings,
      usable,
      error,
    })
  }
  videos.sort((left, right) => {
    const leftStart = left.startMs ?? Number.POSITIVE_INFINITY
    const rightStart = right.startMs ?? Number.POSITIVE_INFINITY
    if (leftStart !== rightStart) return leftStart - rightStart
    return left.name.localeCompare(right.name)
  })
  return { videos, warnings, ignoredFiles, subdirectories }
}
