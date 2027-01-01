/**
 * 模块：切分执行 manifest 与逐窗进度（CSV 切分可靠性 · 2027-01-02）
 * 职责：在计划目录原子读写 execution-manifest.json；在 staging 下为每个已完成窗口写带三份哈希的进度标记；提供 staging/路径推导。
 * 边界：不执行 ffmpeg、不写业务数据库；manifest 只描述本计划窗口与阶段，调用方仍需验证与 plan/windows 一致；不存用户输入以外的展示文案。
 * 关联：split/executor.ts、split/planRunner.ts、split/planStore.ts、ADR-0021。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { atomicWriteText, planDirectory } from './planStore.ts'

export type ExecutionPhase = 'staging' | 'staged' | 'publishing' | 'files_ready' | 'committed'

export interface WindowHashes {
  txt: string
  clip: string
  poster: string
}

export interface ExecutionManifestWindow {
  winId: number
  txtId: string
  txtName: string
  clipName: string
  posterName: string
  hashes?: WindowHashes
}

export interface ExecutionManifest {
  schemaVersion: 1
  planId: string
  planHash: string
  groupName: string
  groupDir: string
  stagingDir: string
  phase: ExecutionPhase
  createdAt: string
  updatedAt: string
  windows: ExecutionManifestWindow[]
}

export function executionManifestPath(planId: string): string {
  return join(planDirectory(planId), 'execution-manifest.json')
}

/** staging 与输出根同父目录、同卷，便于硬链接原子发布。 */
export function stagingDirectory(outputDir: string, planId: string): string {
  return resolve(`${resolve(outputDir)}.staging-${planId}`)
}

export function windowProgressDirectory(stagingDir: string): string {
  return join(stagingDir, '.progress')
}

export function windowProgressPath(stagingDir: string, winId: number): string {
  return join(windowProgressDirectory(stagingDir), `win_${String(winId).padStart(6, '0')}.json`)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/** 返回 null 表示不存在；存在但 JSON 不可读时抛 EXECUTION_STATE_INVALID，交给执行器按“不可清理”处理。 */
export async function readExecutionManifest(planId: string): Promise<ExecutionManifest | null> {
  let text: string
  try {
    text = await readFile(executionManifestPath(planId), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const error = new Error('执行 manifest 损坏，不能自动清理') as Error & { code?: string }
    error.code = 'EXECUTION_STATE_INVALID'
    throw error
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    const error = new Error('执行 manifest 结构无效，不能自动清理') as Error & { code?: string }
    error.code = 'EXECUTION_STATE_INVALID'
    throw error
  }
  const candidate = parsed as Partial<ExecutionManifest>
  if (
    candidate.schemaVersion !== 1 ||
    !isString(candidate.planId) ||
    !isString(candidate.planHash) ||
    !isString(candidate.groupName) ||
    !isString(candidate.groupDir) ||
    !isString(candidate.stagingDir) ||
    !['staging', 'staged', 'publishing', 'files_ready', 'committed'].includes(candidate.phase as string) ||
    !isString(candidate.createdAt) ||
    !isString(candidate.updatedAt) ||
    !Array.isArray(candidate.windows)
  ) {
    const error = new Error('执行 manifest 缺少必要字段，不能自动清理') as Error & { code?: string }
    error.code = 'EXECUTION_STATE_INVALID'
    throw error
  }
  const windows: ExecutionManifestWindow[] = []
  for (const raw of candidate.windows) {
    if (
      typeof raw !== 'object' || raw === null ||
      !Number.isInteger((raw as ExecutionManifestWindow).winId) ||
      !isString((raw as ExecutionManifestWindow).txtId) ||
      !isString((raw as ExecutionManifestWindow).txtName) ||
      !isString((raw as ExecutionManifestWindow).clipName) ||
      !isString((raw as ExecutionManifestWindow).posterName)
    ) {
      const error = new Error('执行 manifest 的窗口清单无效，不能自动清理') as Error & { code?: string }
      error.code = 'EXECUTION_STATE_INVALID'
      throw error
    }
    const item = raw as ExecutionManifestWindow
    let hashes: WindowHashes | undefined
    if (item.hashes !== undefined) {
      if (
        !isHash(item.hashes.txt) || !isHash(item.hashes.clip) || !isHash(item.hashes.poster)
      ) {
        const error = new Error('执行 manifest 的窗口哈希无效，不能自动清理') as Error & { code?: string }
        error.code = 'EXECUTION_STATE_INVALID'
        throw error
      }
      hashes = { txt: item.hashes.txt, clip: item.hashes.clip, poster: item.hashes.poster }
    }
    windows.push({
      winId: item.winId,
      txtId: item.txtId,
      txtName: item.txtName,
      clipName: item.clipName,
      posterName: item.posterName,
      ...(hashes ? { hashes } : {}),
    })
  }
  return {
    schemaVersion: 1,
    planId: candidate.planId,
    planHash: candidate.planHash,
    groupName: candidate.groupName,
    groupDir: candidate.groupDir,
    stagingDir: candidate.stagingDir,
    phase: candidate.phase as ExecutionPhase,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    windows,
  }
}

export async function writeExecutionManifest(manifest: ExecutionManifest): Promise<void> {
  const next = { ...manifest, updatedAt: new Date().toISOString() }
  await atomicWriteText(executionManifestPath(manifest.planId), `${JSON.stringify(next, null, 2)}\n`)
}

export async function removeExecutionManifest(planId: string): Promise<void> {
  await rm(executionManifestPath(planId), { force: true }).catch(() => undefined)
}

export function sha256OfText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** 读取一个窗口的进度标记；损坏/不存在的标记返回 null，由执行器重做该窗口。 */
export async function readWindowProgress(stagingDir: string, winId: number): Promise<WindowHashes | null> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(windowProgressPath(stagingDir, winId), 'utf8'))
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const candidate = raw as Partial<WindowHashes>
  if (!isHash(candidate.txt) || !isHash(candidate.clip) || !isHash(candidate.poster)) return null
  return { txt: candidate.txt, clip: candidate.clip, poster: candidate.poster }
}

/** 仅在临时文件已落盘并校验后调用，记录完成窗口的三份 SHA-256。 */
export async function writeWindowProgress(stagingDir: string, winId: number, hashes: WindowHashes): Promise<void> {
  const directory = windowProgressDirectory(stagingDir)
  await mkdir(directory, { recursive: true })
  await atomicWriteText(windowProgressPath(stagingDir, winId), `${JSON.stringify({ winId, ...hashes }, null, 2)}\n`)
}
