/**
 * 模块：本机 ffmpeg / ffprobe 可执行文件定位（本地部署与跨环境适配 · 2026-12-29）
 * 职责：按「环境变量（FFMPEG_BIN / FFPROBE_BIN）→ 项目内 tools/ffmpeg/bin → 系统 PATH」顺序解析 ffmpeg / ffprobe，供切分计划扫描与离线切片探测共用。
 * 边界：只做路径解析与存在性检查；不下载、不执行媒体命令、不读写数据库；解析结果不保证可执行，由调用方在 ENOENT 时给出可操作提示。
 * 关联：split/videos.ts、media/videoSplit.ts、apps/api/.env(.example)。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 本文件位于 apps/api/src/media，向上四级即仓库根（tools/、runtime-data/ 都在根下）。 */
const PROJECT_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const EXECUTABLE_SUFFIX = process.platform === 'win32' ? '.exe' : ''

function projectLocalTool(name: 'ffmpeg' | 'ffprobe'): string {
  return join(PROJECT_ROOT, 'tools', 'ffmpeg', 'bin', `${name}${EXECUTABLE_SUFFIX}`)
}

function resolveTool(name: 'ffmpeg' | 'ffprobe', envKey: 'FFMPEG_BIN' | 'FFPROBE_BIN'): string {
  const override = process.env[envKey]?.trim()
  if (override) return override
  const local = projectLocalTool(name)
  if (existsSync(local)) return local
  // 回退到 PATH：部署机若已全局安装 ffmpeg 仍可直接使用。
  return name
}

/** ffprobe 解析顺序：FFPROBE_BIN → 项目内 tools/ffmpeg/bin → PATH。 */
export function resolveFfprobe(): string {
  return resolveTool('ffprobe', 'FFPROBE_BIN')
}

/** ffmpeg 解析顺序：FFMPEG_BIN → 项目内 tools/ffmpeg/bin → PATH。 */
export function resolveFfmpeg(): string {
  return resolveTool('ffmpeg', 'FFMPEG_BIN')
}

/** 缺少可执行文件时的可操作提示（只含路径与环境变量名，不含敏感信息）。 */
export function ffmpegSetupHint(tool: 'ffmpeg' | 'ffprobe'): string {
  const envKey = tool === 'ffmpeg' ? 'FFMPEG_BIN' : 'FFPROBE_BIN'
  return `未找到 ${tool}：请安装 ffmpeg 并加入 PATH，或在 apps/api/.env 设置 ${envKey}=${tool} 的绝对路径（本地部署可直接用项目内 tools/ffmpeg/bin）`
}
