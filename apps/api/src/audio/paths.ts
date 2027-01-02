/**
 * 模块：音频工作台受管路径、后缀扫描与媒体类型（音频候选工作台 · 2027-01-02）
 * 职责：定义音频允许扫描根（model_data、受管音频目录与 env 追加根）；解析/校验文件路径（realpath + 根边界）；递归扫描视频/音频后缀并返回稳定元数据；识别预览 Content-Type。
 * 边界：只做路径与文件系统只读校验，不读写数据库、不启动模型、不返回受管源内容；不跟随符号链接；不把源路径用于非超管接口。
 * 关联：routes/audio.ts、audio/analysisJobs.ts、ADR-0031、docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md。
 */
import { readdir, realpath, stat } from 'node:fs/promises'
import { delimiter, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv, type AppEnv } from '../config/env.ts'

const AUDIO_MODULE_DIR = dirname(fileURLToPath(import.meta.url))
/** 仓库根：src/audio 与 dist/audio 向上四级。 */
export const REPO_ROOT = resolve(AUDIO_MODULE_DIR, '../../../..')

export const AUDIO_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v'] as const
export const AUDIO_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac'] as const
export const AUDIO_MEDIA_EXTENSIONS = [...AUDIO_VIDEO_EXTENSIONS, ...AUDIO_AUDIO_EXTENSIONS] as const

/** 单次扫描/任务最多文件数，避免误扫整个盘造成长时间阻塞。 */
export const AUDIO_MAX_SCAN_FILES = 1000

export type AudioMediaKind = 'video' | 'audio'

export interface AudioAllowedRoots {
  /** 绝对真实路径（允许根本身不存在时保留解析后路径，扫描时再报 NOT_FOUND）。 */
  roots: string[]
  /** 受管音频目录绝对路径。 */
  libraryRoot: string
}

export interface AudioScanFile {
  path: string
  displayPath: string
  name: string
  extension: string
  kind: AudioMediaKind
  sizeBytes: number
}

export type AudioPathErrorCode =
  | 'INVALID_PATH'
  | 'NOT_FOUND'
  | 'OUTSIDE_ALLOWED_ROOTS'
  | 'NOT_DIRECTORY'
  | 'NOT_FILE'
  | 'UNSUPPORTED_FILE'
  | 'TOO_MANY_FILES'

export class AudioPathError extends Error {
  code: AudioPathErrorCode

  constructor(code: AudioPathErrorCode, message: string) {
    super(message)
    this.name = 'AudioPathError'
    this.code = code
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of paths) {
    const key = process.platform === 'win32' ? item.toLowerCase() : item
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

/** 计算允许根：默认 model_data + 受管音频目录，再追加 AUDIO_ALLOWED_ROOTS；相对路径相对仓库根。 */
export function resolveAudioRoots(env: AppEnv = loadEnv()): AudioAllowedRoots {
  const libraryRoot = resolve(REPO_ROOT, env.AUDIO_LIBRARY_ROOT ?? 'runtime-data/audio-library')
  const extra = (env.AUDIO_ALLOWED_ROOTS ?? '')
    .split(delimiter)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => resolve(REPO_ROOT, item))
  return { roots: dedupePaths([resolve(REPO_ROOT, 'model_data'), libraryRoot, ...extra]), libraryRoot }
}

/** 将路径转为展示用相对路径（仓库内用 / 分隔；仓库外保留绝对路径）。 */
export function displayAudioPath(target: string): string {
  const rel = relative(REPO_ROOT, target)
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split(sep).join('/')
  return target
}

async function realOrResolved(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

function isInsideRoot(target: string, root: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 解析客户端输入路径并要求其真实路径位于允许根内；路径不存在/越界分别给出明确错误。 */
export async function resolveAllowedAudioPath(input: string, env: AppEnv = loadEnv()): Promise<string> {
  if (typeof input !== 'string') throw new AudioPathError('INVALID_PATH', '路径必须是字符串')
  const raw = input.trim()
  if (raw === '' || raw.includes('\0')) throw new AudioPathError('INVALID_PATH', '路径不能为空或包含非法字符')
  const candidate = isAbsolute(raw) ? resolve(raw) : resolve(REPO_ROOT, raw)
  let real: string
  try {
    real = await realpath(candidate)
  } catch {
    throw new AudioPathError('NOT_FOUND', '路径不存在或无法读取')
  }
  const { roots } = resolveAudioRoots(env)
  const realRoots = await Promise.all(roots.map((root) => realOrResolved(root)))
  if (!realRoots.some((root) => isInsideRoot(real, root))) {
    throw new AudioPathError('OUTSIDE_ALLOWED_ROOTS', '路径不在允许扫描的受管根内')
  }
  return real
}

export function audioMediaKindOf(path: string): AudioMediaKind | null {
  const extension = extname(path).toLowerCase()
  if ((AUDIO_VIDEO_EXTENSIONS as readonly string[]).includes(extension)) return 'video'
  if ((AUDIO_AUDIO_EXTENSIONS as readonly string[]).includes(extension)) return 'audio'
  return null
}

/** 由扩展名映射预览 MIME；未知后缀返回 application/octet-stream。 */
export function audioMediaMime(path: string): string {
  const extension = extname(path).toLowerCase()
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
  }
  return map[extension] ?? 'application/octet-stream'
}

/** 校验单个音频/视频文件（真实路径、受管根、受支持后缀、常规文件）并返回扫描元数据。 */
export async function inspectAudioFile(input: string, env: AppEnv = loadEnv()): Promise<AudioScanFile> {
  const real = await resolveAllowedAudioPath(input, env)
  const kind = audioMediaKindOf(real)
  if (!kind) {
    throw new AudioPathError('UNSUPPORTED_FILE', `仅支持视频/音频后缀：${AUDIO_MEDIA_EXTENSIONS.join(' ')}`)
  }
  const info = await stat(real)
  if (!info.isFile()) throw new AudioPathError('NOT_FILE', '所选路径不是文件')
  return {
    path: real,
    displayPath: displayAudioPath(real),
    name: real.split(/[\\/]/).pop() ?? real,
    extension: extname(real).toLowerCase(),
    kind,
    sizeBytes: info.size,
  }
}

/** 递归扫描受管文件夹中的常见视频/音频文件；跳过符号链接，按展示路径稳定排序。 */
export async function scanAudioFolder(folderInput: string, env: AppEnv = loadEnv()): Promise<AudioScanFile[]> {
  const folder = await resolveAllowedAudioPath(folderInput, env)
  const folderInfo = await stat(folder)
  if (!folderInfo.isDirectory()) throw new AudioPathError('NOT_DIRECTORY', '扫描路径不是文件夹')
  const files: AudioScanFile[] = []
  let tooMany = false
  const stack = [folder]
  while (stack.length > 0 && !tooMany) {
    const current = stack.pop()!
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const child = resolve(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(child)
        continue
      }
      if (!entry.isFile()) continue
      const kind = audioMediaKindOf(child)
      if (!kind) continue
      if (files.length >= AUDIO_MAX_SCAN_FILES) {
        tooMany = true
        break
      }
      try {
        const info = await stat(child)
        if (!info.isFile()) continue
        files.push({
          path: child,
          displayPath: displayAudioPath(child),
          name: entry.name,
          extension: extname(child).toLowerCase(),
          kind,
          sizeBytes: info.size,
        })
      } catch {
        // 扫描过程中文件被移除/无权限：跳过，不返回半条记录。
      }
    }
  }
  if (tooMany) {
    throw new AudioPathError('TOO_MANY_FILES', `文件夹内媒体文件超过 ${AUDIO_MAX_SCAN_FILES} 个，请缩小扫描范围`)
  }
  return files.sort((left, right) => left.displayPath.localeCompare(right.displayPath))
}

/** 校验分析请求中显式选择的文件列表并去重；未按 UI 相对路径传值时也接受绝对路径。 */
export async function resolveSelectedAudioFiles(inputs: unknown, env: AppEnv = loadEnv()): Promise<AudioScanFile[]> {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new AudioPathError('INVALID_PATH', '请至少选择一个待分析文件')
  }
  if (inputs.length > AUDIO_MAX_SCAN_FILES) {
    throw new AudioPathError('TOO_MANY_FILES', `单次分析最多 ${AUDIO_MAX_SCAN_FILES} 个文件`)
  }
  const files: AudioScanFile[] = []
  const seen = new Set<string>()
  for (const item of inputs) {
    if (typeof item !== 'string') throw new AudioPathError('INVALID_PATH', '文件路径必须是字符串')
    const file = await inspectAudioFile(item, env)
    const key = process.platform === 'win32' ? file.path.toLowerCase() : file.path
    if (seen.has(key)) continue
    seen.add(key)
    files.push(file)
  }
  return files
}
