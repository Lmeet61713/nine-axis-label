/**
 * 模块：切分计划文件存储、哈希与路径校验（CSV 切分计划 · 2026-12-28）
 * 职责：读写 split-plans/<planId>/ 下的 plan.json、state.json、windows.jsonl 与源 CSV 快照；计算计划哈希；校验视频/输出目录。
 * 边界：只操作服务端计划目录与路径检查；不写数据库、不渲染 txt、不执行切分；输出目录最终只承载 txt。
 * 关联：split/types.ts、split/planRunner.ts、split/executor.ts、routes/split-plans.ts。
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  SplitPlanError,
  type PlanDocument,
  type PlanDocumentWithoutHash,
  type PlanState,
  type WindowRecord,
} from './types.ts'

const DEFAULT_PLAN_ROOT = 'D:\\nine-axis-label-data\\split-plans'
const PLAN_ID_RE = /^sp-\d{14}-[0-9a-f]{8}$/

export function getPlanRoot(): string {
  const override = process.env.SPLIT_PLAN_ROOT?.trim()
  return resolve(override && override.length > 0 ? override : DEFAULT_PLAN_ROOT)
}

export function isValidPlanId(planId: string): boolean {
  return PLAN_ID_RE.test(planId)
}

export function planDirectory(planId: string): string {
  if (!isValidPlanId(planId)) throw new SplitPlanError('INVALID_PLAN_ID', '计划 ID 不合法')
  return join(getPlanRoot(), planId)
}

export function sourceFilePath(planId: string): string {
  return join(planDirectory(planId), 'source.csv')
}

export function planFilePath(planId: string): string {
  return join(planDirectory(planId), 'plan.json')
}

export function stateFilePath(planId: string): string {
  return join(planDirectory(planId), 'state.json')
}

export function windowsFilePath(planId: string): string {
  return join(planDirectory(planId), 'windows.jsonl')
}

export async function ensurePlanDirectory(planId: string): Promise<string> {
  const directory = planDirectory(planId)
  await mkdir(directory, { recursive: true })
  return directory
}

async function atomicWriteText(filePath: string, text: string): Promise<void> {
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  await writeFile(temporary, text, 'utf8')
  try {
    // Windows 上轮询读取目标文件时，rename 可能短暂 EPERM/EBUSY；短暂重试即可，避免把读取并发误判为计划失败。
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
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export async function writeState(state: PlanState): Promise<void> {
  await atomicWriteText(stateFilePath(state.planId), jsonText(state))
}

export async function readState(planId: string): Promise<PlanState | null> {
  if (!isValidPlanId(planId)) return null
  try {
    return JSON.parse(await readFile(stateFilePath(planId), 'utf8')) as PlanState
  } catch {
    return null
  }
}

export async function writePlan(plan: PlanDocument): Promise<void> {
  await atomicWriteText(planFilePath(plan.planId), jsonText(plan))
}

export async function readPlan(planId: string): Promise<PlanDocument | null> {
  if (!isValidPlanId(planId)) return null
  try {
    return JSON.parse(await readFile(planFilePath(planId), 'utf8')) as PlanDocument
  } catch {
    return null
  }
}

export async function writeWindows(planId: string, windows: WindowRecord[]): Promise<string> {
  const text = windows.length === 0 ? '' : `${windows.map((window) => JSON.stringify(window)).join('\n')}\n`
  const filePath = windowsFilePath(planId)
  await atomicWriteText(filePath, text)
  return createHash('sha256').update(text).digest('hex')
}

export async function readWindows(planId: string): Promise<WindowRecord[]> {
  try {
    const text = await readFile(windowsFilePath(planId), 'utf8')
    return text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as WindowRecord)
  } catch {
    return []
  }
}

export function computePlanHash(plan: PlanDocumentWithoutHash): string {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex')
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

export function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export async function listPlanIds(): Promise<string[]> {
  let entries
  try {
    entries = await readdir(getPlanRoot(), { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory() && isValidPlanId(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
}

export async function listPlanStates(): Promise<PlanState[]> {
  const ids = await listPlanIds()
  const states: PlanState[] = []
  for (const id of ids) {
    const state = await readState(id)
    if (state) states.push(state)
  }
  states.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.planId.localeCompare(left.planId))
  return states
}

export async function removePlanDirectory(planId: string): Promise<void> {
  await rm(planDirectory(planId), { recursive: true, force: true })
}

export async function removeSourceSnapshot(planId: string): Promise<void> {
  await rm(sourceFilePath(planId), { force: true }).catch(() => undefined)
}

function normalizeForCompare(value: string): string {
  return resolve(value).replace(/[\\/]+$/, '').toLowerCase()
}

function isSameOrInside(parent: string, child: string): boolean {
  const relativePath = relative(normalizeForCompare(parent), normalizeForCompare(child))
  return (
    relativePath === '' ||
    (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${sep}`))
  )
}

/** 输出目录必须是绝对路径、不是盘符根目录，且不能与视频目录或计划目录互相包含。 */
export function assertSafeOutputPath(videoDir: string, outputDir: string): void {
  if (!isAbsolute(outputDir)) throw new SplitPlanError('INVALID_OUTPUT_DIR', '输出文件夹必须是绝对路径')
  const resolvedOutput = resolve(outputDir)
  if (dirname(resolvedOutput) === resolvedOutput) {
    throw new SplitPlanError('INVALID_OUTPUT_DIR', '输出文件夹不能是驱动器根目录')
  }
  const resolvedVideo = resolve(videoDir)
  if (isSameOrInside(resolvedVideo, resolvedOutput) || isSameOrInside(resolvedOutput, resolvedVideo)) {
    throw new SplitPlanError('OUTPUT_OVERLAPS_INPUT', '输出文件夹不能与视频文件夹相同或互相包含')
  }
  const planRoot = getPlanRoot()
  if (isSameOrInside(planRoot, resolvedOutput) || isSameOrInside(resolvedOutput, planRoot)) {
    throw new SplitPlanError('OUTPUT_OVERLAPS_PLANS', '输出文件夹不能与系统计划目录相同或互相包含')
  }
}

/** 输出目录已存在时必须为空目录；不存在时允许，由执行阶段创建。 */
export async function assertOutputDirectoryEmpty(outputDir: string): Promise<void> {
  let outputStat
  try {
    outputStat = await stat(outputDir)
  } catch {
    return
  }
  if (!outputStat.isDirectory()) throw new SplitPlanError('OUTPUT_NOT_DIRECTORY', '输出路径已存在但不是文件夹')
  const entries = await readdir(outputDir)
  if (entries.length > 0) {
    throw new SplitPlanError('OUTPUT_NOT_EMPTY', '输出文件夹必须为空；不能用混合目录覆盖已有内容')
  }
}

export async function validatePaths(videoDir: string, outputDir: string): Promise<void> {
  if (!isAbsolute(videoDir)) throw new SplitPlanError('INVALID_VIDEO_DIR', '视频文件夹必须是绝对路径')
  let videoStat
  try {
    videoStat = await stat(videoDir)
  } catch {
    throw new SplitPlanError('VIDEO_DIR_NOT_FOUND', '视频文件夹不存在或不可读')
  }
  if (!videoStat.isDirectory()) throw new SplitPlanError('VIDEO_DIR_NOT_DIRECTORY', '视频路径不是文件夹')
  assertSafeOutputPath(resolve(videoDir), resolve(outputDir))
  await assertOutputDirectoryEmpty(resolve(outputDir))
}
