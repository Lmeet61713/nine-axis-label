/**
 * 模块：姿态窗口切片与首帧海报的本地编码（姿态标注预览 · 2026-12-31）
 * 职责：按推荐参数（1280×720 · 30fps · 1200k · preset medium · 无音轨 · +faststart）用本地 ffmpeg 从源视频切出窗口 mp4；由 mp4 第一帧生成 640 宽 poster JPG。
 * 边界：只负责单窗口编码、写临时文件并原子改名；不读写数据库、不决定组目录与命名、不校验计划；调用方传入合法源/目标路径。
 * 关联：split/executor.ts、scripts/backfill-pose-clips.ts、scripts/backfill-pose-posters.ts、docs/视频切片参数取舍指南.md。
 */
import { spawn } from 'node:child_process'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { resolveFfmpeg } from './ffmpegTools.ts'

export const POSE_CLIP_WIDTH = 1280
const POSTER_SCALE = 'scale=640:-2'
const POSTER_QUALITY = '4'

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

/** 写临时文件 → 校验非空 → 原子改名覆盖；失败只留原目标不动。 */
async function runAtomic(targetPath: string, argsFor: (temp: string) => string[]): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  // 临时文件保留目标扩展名：ffmpeg 靠扩展名识别输出容器（.mp4 / .jpg）。
  const temp = `${targetPath}.tmp-${process.pid}-${Date.now().toString(36)}${extname(targetPath)}`
  try {
    await runFfmpeg(argsFor(temp))
    const info = await stat(temp)
    if (!info.isFile() || info.size === 0) throw new Error(`编码输出为空：${temp}`)
    await rename(temp, targetPath)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export interface CutWindowClipOptions {
  sourcePath: string
  startSeconds: number
  endSeconds: number
  targetPath: string
}

/** 从源视频按窗口起止秒切出实体切片（1280×720 · 30fps · 1200k · preset medium · 无音轨 · faststart）。 */
export async function cutWindowClip(options: CutWindowClipOptions): Promise<void> {
  const durationSeconds = Math.max(0.05, options.endSeconds - options.startSeconds)
  await runAtomic(options.targetPath, (temp) => [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-ss',
    options.startSeconds.toFixed(3),
    '-t',
    durationSeconds.toFixed(3),
    '-i',
    options.sourcePath,
    '-vf',
    `scale=${POSE_CLIP_WIDTH}:-2`,
    '-an',
    '-c:v',
    'libx264',
    '-b:v',
    '1200k',
    '-maxrate',
    '1800k',
    '-bufsize',
    '3600k',
    '-preset',
    'medium',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    temp,
  ])
}

export interface RenderWindowPosterOptions {
  clipPath: string
  posterPath: string
}

/** 由实体切片第一帧生成 poster JPG（640 宽 · q4）。 */
export async function renderWindowPoster(options: RenderWindowPosterOptions): Promise<void> {
  await runAtomic(options.posterPath, (temp) => [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-i',
    options.clipPath,
    '-frames:v',
    '1',
    '-vf',
    POSTER_SCALE,
    '-q:v',
    POSTER_QUALITY,
    temp,
  ])
}
