/**
 * 模块名：姿态窗口片段缓存（CSV 切分标注预览）
 * 职责：把 data_video 的逻辑窗口（materialized=false）按 start/end 秒数用 ffmpeg 抽成独立小 mp4，缓存到本地目录后返回路径，供接口流式下发。
 * 边界：只处理单窗口抽片；不做去重入库、不写 data_pose/annotation_result、不改 schema；不把源视频整段返回给前端；实体切片（materialized=true）直接返回原路径。
 * 关联：ADR-0014、ADR-0015；routes/pose-clips.ts。
 */
import { spawn } from 'node:child_process'
import { mkdir, rename, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveFfmpeg } from './ffmpegTools.ts'

export interface PoseSegmentSource {
  videoId: number
  filePath: string
  startSeconds: number
  endSeconds: number
}

export const poseSegmentCacheDir = resolve(
  process.env.POSE_SEGMENT_CACHE_DIR ?? fileURLToPath(new URL('../../../../runtime-data/media/pose-cache', import.meta.url)),
)

const pending = new Map<string, Promise<{ path: string; cacheHit: boolean; durationMs: number }>>()

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(resolveFfmpeg(), args, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8')
    })
    child.on('error', fail)
    child.on('close', (code) => {
      if (code === 0) done()
      else fail(new Error(`ffmpeg 退出码 ${code}：${stderr.trim().split('\n').slice(-2).join(' | ')}`))
    })
  })
}

/** 确保窗口片段存在并返回缓存路径；同一窗口并发请求只抽一次。cacheHit=false 表示本次现场抽片。 */
export async function ensurePoseSegment(
  source: PoseSegmentSource,
): Promise<{ path: string; cacheHit: boolean; durationMs: number }> {
  const started = performance.now()
  const sourceStat = await stat(source.filePath)
  const startMs = Math.round(source.startSeconds * 1000)
  const endMs = Math.round(source.endSeconds * 1000)
  const key = `${source.videoId}-${startMs}-${endMs}-${sourceStat.size}`
  const target = join(poseSegmentCacheDir, `${key}.mp4`)

  const cached = await stat(target).catch(() => null)
  if (cached?.isFile() && cached.size > 0) {
    return { path: target, cacheHit: true, durationMs: Math.round(performance.now() - started) }
  }

  const running = pending.get(key)
  if (running) return running

  const task = (async () => {
    await mkdir(poseSegmentCacheDir, { recursive: true })
    const temp = join(poseSegmentCacheDir, `${key}.tmp-${process.pid}-${Date.now()}.mp4`)
    await runFfmpeg([
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-ss',
      source.startSeconds.toFixed(3),
      '-t',
      Math.max(0.2, source.endSeconds - source.startSeconds).toFixed(3),
      '-i',
      source.filePath,
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      temp,
    ])
    await rename(temp, target)
    return { path: target, cacheHit: false, durationMs: Math.round(performance.now() - started) }
  })()

  pending.set(key, task)
  try {
    return await task
  } finally {
    pending.delete(key)
  }
}
