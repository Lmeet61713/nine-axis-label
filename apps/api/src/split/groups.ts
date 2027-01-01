/**
 * 模块：切分分组、组内窗口快照与追加去重（CSV 切分计划 · 2026-12-29）
 * 职责：解析 {宠物名}_{small|large}_{14位时间} 源文件名得到组；读取组目录已有 txt 窗口快照并可选校验 clips/posters 完整；校验输出根为受管目录；
 *       按真实窗口 endMs 计算追加去重（区间相交即跳过）；重建 collections.txt 注册表。
 * 边界：只读源 CSV 文件名与输出根文件；不访问数据库、不渲染 txt、不依赖计划目录；扫描/执行要求三类产物完整，重建注册表不因历史缺片崩溃。
 * 关联：split/planStore.ts、split/planRunner.ts、split/executor.ts、split/types.ts、docs/adr/ADR-0015。
 */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { formatCst, parseSingleDateTime } from './time.ts'
import { SplitPlanError, type PetSize } from './types.ts'

export interface GroupInfo {
  /** 组目录名，也是窗口归属键：{宠物名}_{体型}，例如 qiqi_large。 */
  name: string
  pet: string
  size: PetSize
}

export interface GroupWindow {
  winId: number
  startMs: number
  endMs: number
  file: string
}

export interface GroupSnapshot {
  group: GroupInfo
  groupDir: string
  /** 按 t_start 升序；winId 保留磁盘原值，不重排。 */
  windows: GroupWindow[]
  lastEndMs: number | null
  nextWinId: number
  windowsSha256: string
}

export interface WindowSpan {
  startMs: number
  endMs: number
}

export interface WindowDiff {
  /** 需要跳过的计划窗口下标（0-based，对应传入的 planned 顺序）。 */
  skip: Set<number>
  newCount: number
}

export interface GroupSnapshotOptions {
  /** 为 true 时逐个校验已有窗口的 clips/win_*.mp4 与 posters/win_*.jpg；注册表重建默认不启用，避免历史缺片阻断展示。 */
  requireArtifacts?: boolean
  /** 仅用于执行器识别本计划已发布窗口时，将本计划 txt 从基线快照中排除。 */
  ignoreTxtFiles?: ReadonlySet<string>
}

export const REGISTRY_FILE = 'collections.txt'

// 宠物名必须以字母开头，避免与 14 位时间数字粘连；时间后允许一个可选后缀区分同秒多机位。
const SOURCE_NAME_RE = /^([A-Za-z][A-Za-z0-9_-]{0,31})_(small|large)_(20\d{12})(?:_[A-Za-z0-9]+)?\.csv$/i
const GROUP_DIR_RE = /^([A-Za-z][A-Za-z0-9_-]{0,31})_(small|large)$/i
const TXT_NAME_RE = /^win_\d{6}\.txt$/
// 组目录下受管子目录与文件名：labels_txt（窗口 txt）、clips（实体切片 mp4）、posters（首帧 jpg）。
const MANAGED_SUBDIRS: Record<string, RegExp> = {
  labels_txt: TXT_NAME_RE,
  clips: /^win_\d{6}\.mp4$/,
  posters: /^win_\d{6}\.jpg$/,
}

export function parseSourceFilename(filename: string): GroupInfo {
  const match = SOURCE_NAME_RE.exec(filename.trim())
  if (!match) {
    throw new SplitPlanError(
      'INVALID_SOURCE_FILENAME',
      `CSV 文件名必须为 {宠物名}_{small|large}_{14位时间}.csv，例如 qiqi_large_20261228123022.csv；当前文件名：${filename}`,
    )
  }
  const pet = match[1] ?? ''
  const size = (match[2] ?? '').toLowerCase() as PetSize
  return { name: `${pet}_${size}`, pet, size }
}

/** 视频文件名必须以 {组名}_ 开头，防止把不同狗的视频混进同一文件夹。 */
export function matchesGroupPrefix(videoName: string, group: GroupInfo): boolean {
  return videoName.toLowerCase().startsWith(`${group.name.toLowerCase()}_`)
}

export function groupDirOf(outputRoot: string, group: GroupInfo): string {
  return join(resolve(outputRoot), group.name)
}

export function groupDirName(name: string): GroupInfo | null {
  const match = GROUP_DIR_RE.exec(name)
  if (!match) return null
  const pet = match[1] ?? ''
  const size = (match[2] ?? '').toLowerCase() as PetSize
  return { name: `${pet}_${size}`, pet, size }
}

function txtValue(text: string, key: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index < 0) continue
    if (line.slice(0, index).trim() === key) return line.slice(index + 1).trim()
  }
  return null
}

/** 窗口快照哈希：执行前用它确认组目录在审阅后没有被改动。 */
export function windowsSha(windows: GroupWindow[]): string {
  const text = windows.length === 0 ? '' : `${windows.map((w) => `${w.winId}:${w.startMs}:${w.endMs}`).join('\n')}\n`
  return createHash('sha256').update(text).digest('hex')
}

export async function readGroupSnapshot(
  outputRoot: string,
  group: GroupInfo,
  options: GroupSnapshotOptions = {},
): Promise<GroupSnapshot> {
  const groupDir = groupDirOf(outputRoot, group)
  const labelsDir = join(groupDir, 'labels_txt')
  let entries: string[]
  try {
    entries = await readdir(labelsDir)
  } catch {
    return { group, groupDir, windows: [], lastEndMs: null, nextWinId: 0, windowsSha256: windowsSha([]) }
  }
  const windows: GroupWindow[] = []
  for (const file of entries.sort()) {
    if (!TXT_NAME_RE.test(file)) {
      throw new SplitPlanError('OUTPUT_NOT_MANAGED', `组目录 ${groupDir} 中存在非窗口文件：${file}`)
    }
    if (options.ignoreTxtFiles?.has(file)) continue
    const text = await readFile(join(labelsDir, file), 'utf8')
    const winIdText = txtValue(text, 'win_id')
    const startText = txtValue(text, 't_start')
    const endText = txtValue(text, 't_end')
    const winId = winIdText === null ? Number.NaN : Number(winIdText)
    const startMs = startText === null ? null : parseSingleDateTime(startText)
    const endMs = endText === null ? null : parseSingleDateTime(endText)
    if (!Number.isInteger(winId) || winId < 0 || startMs === null || endMs === null) {
      throw new SplitPlanError('OUTPUT_NOT_MANAGED', `已有窗口文件内容不完整：${join(groupDir, 'labels_txt', file)}`)
    }
    windows.push({ winId, startMs, endMs, file })
  }
  windows.sort((left, right) => left.startMs - right.startMs || left.winId - right.winId)
  const lastEndMs = windows.length > 0 ? Math.max(...windows.map((window) => window.endMs)) : null
  const nextWinId = windows.reduce((max, window) => Math.max(max, window.winId), -1) + 1
  if (options.requireArtifacts) {
    const clipNames = new Set(await readdir(join(groupDir, 'clips')).catch(() => [] as string[]))
    const posterNames = new Set(await readdir(join(groupDir, 'posters')).catch(() => [] as string[]))
    const missing: string[] = []
    for (const window of windows) {
      const base = window.file.replace(/\.txt$/, '')
      if (!clipNames.has(`${base}.mp4`)) missing.push(`${window.file} 缺少 clips/${base}.mp4`)
      if (!posterNames.has(`${base}.jpg`)) missing.push(`${window.file} 缺少 posters/${base}.jpg`)
    }
    if (missing.length > 0) {
      throw new SplitPlanError(
        'OUTPUT_INCOMPLETE',
        `组 ${group.name} 的已有窗口缺少切片或海报，不能按完整窗口继续追加：${missing.slice(0, 3).join('；')}${missing.length > 3 ? ` 等 ${missing.length} 项` : ''}`,
        missing.slice(0, 20),
      )
    }
  }
  return { group, groupDir, windows, lastEndMs, nextWinId, windowsSha256: windowsSha(windows) }
}

/** 输出根可以非空，但只能是本系统产出的组目录与 collections.txt。 */
export async function assertManagedOutputRoot(outputRoot: string): Promise<void> {
  const root = resolve(outputRoot)
  let info
  try {
    info = await stat(root)
  } catch {
    return
  }
  if (!info.isDirectory()) throw new SplitPlanError('OUTPUT_NOT_DIRECTORY', '输出路径已存在但不是文件夹')
  const problems: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === REGISTRY_FILE) continue
    if (entry.isDirectory() && GROUP_DIR_RE.test(entry.name)) {
      for (const item of await readdir(join(root, entry.name), { withFileTypes: true })) {
        const allowedFiles = item.isDirectory() ? MANAGED_SUBDIRS[item.name] : undefined
        if (!item.isDirectory() || !allowedFiles) {
          problems.push(`${entry.name}/${item.name}`)
          continue
        }
        for (const file of await readdir(join(root, entry.name, item.name))) {
          if (!allowedFiles.test(file)) problems.push(`${entry.name}/${item.name}/${file}`)
        }
      }
      continue
    }
    problems.push(entry.name)
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 5).join('、')
    throw new SplitPlanError(
      'OUTPUT_NOT_MANAGED',
      `输出根目录只允许本系统生成的组目录（如 qiqi_large/labels_txt/win_000001.txt、clips/win_000001.mp4、posters/win_000001.jpg）与 ${REGISTRY_FILE}；发现：${shown}${problems.length > 5 ? ` 等 ${problems.length} 项` : ''}`,
      problems.slice(0, 20),
    )
  }
}

/** 组内已有窗口在时间上首尾相接（无空洞）；作为诊断/测试辅助保留，diffWindows 现直接双指针按真实 endMs 判交叠。 */
export function isContiguous(windows: GroupWindow[]): boolean {
  for (let index = 1; index < windows.length; index += 1) {
    if (windows[index]?.startMs !== windows[index - 1]?.endMs) return false
  }
  return true
}

/**
 * 计算需要跳过的计划窗口：与组内已有窗口起点相同或时间区间相交即跳过。
 * 直接用每个计划窗口的真实 endMs（不再用 2 秒常量），双指针适用于连续组和含空洞的组。
 */
export function diffWindows(planned: WindowSpan[], existing: GroupWindow[]): WindowDiff {
  const skip = new Set<number>()
  if (existing.length === 0 || planned.length === 0) return { skip, newCount: planned.length }
  let pointer = 0
  for (let index = 0; index < planned.length; index += 1) {
    const window = planned[index]
    if (!window) continue
    while (pointer < existing.length && (existing[pointer]?.endMs ?? 0) <= window.startMs) pointer += 1
    const candidate = existing[pointer]
    if (candidate && candidate.startMs < window.endMs) skip.add(index)
  }
  return { skip, newCount: planned.length - skip.size }
}

async function atomicWriteText(filePath: string, text: string): Promise<void> {
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`
  await writeFile(temporary, text, 'utf8')
  let lastError: unknown
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      await rename(temporary, filePath)
      return
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25))
    }
  }
  throw lastError
}

/** 以磁盘为准重建注册表文本：group|pet|size|windows|last_win|last_t_end|updated_at。 */
export async function rebuildRegistryText(outputRoot: string, now = Date.now()): Promise<string> {
  const root = resolve(outputRoot)
  const groups: GroupSnapshot[] = []
  let entries: Dirent[] = []
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const group = groupDirName(entry.name)
    if (!group) continue
    groups.push(await readGroupSnapshot(root, group))
  }
  groups.sort((left, right) => left.group.name.localeCompare(right.group.name))
  const lines = [
    '# nine-axis split collections v1',
    '# group|pet|size|windows|last_win|last_t_end|updated_at',
  ]
  for (const snapshot of groups) {
    const last = snapshot.windows[snapshot.windows.length - 1]
    const lastWin = last ? `win_${String(last.winId).padStart(6, '0')}` : ''
    const lastEnd = snapshot.lastEndMs === null ? '' : formatCst(snapshot.lastEndMs)
    lines.push(`${snapshot.group.name}|${snapshot.group.pet}|${snapshot.group.size}|${snapshot.windows.length}|${lastWin}|${lastEnd}|${formatCst(now)}`)
  }
  return `${lines.join('\n')}\n`
}

export async function writeRegistry(outputRoot: string): Promise<void> {
  const root = resolve(outputRoot)
  await mkdir(root, { recursive: true })
  await atomicWriteText(join(root, REGISTRY_FILE), await rebuildRegistryText(root))
}
