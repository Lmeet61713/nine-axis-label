/**
 * 模块：切分计划扫描/执行任务与当前计划选择（CSV 切分计划 · 2026-12-28）
 * 职责：异步扫描生成 plan.json/windows.jsonl，执行已确认计划并推进 state.json；维护单进程活动任务集合、当前计划、取消与启动中断标记。
 * 边界：不做服务重启后的自动对账；状态与计划文件在磁盘、任务锁在进程内；不写数据库（执行器负责）。单进程同一时间只允许一个活动/待审计划。
 * 关联：split/csv.ts、split/videos.ts、split/planner.ts、split/planStore.ts、split/executor.ts、routes/split-plans.ts。
 */
import { stat } from 'node:fs/promises'
import { readAndValidateCsv } from './csv.ts'
import { executePlan } from './executor.ts'
import { assertManagedOutputRoot, diffWindows, matchesGroupPrefix, parseSourceFilename, readGroupSnapshot } from './groups.ts'
import {
  computePlanHash,
  isValidPlanId,
  listPlanStates,
  readPlan,
  readState,
  removePlanDirectory,
  removeSourceSnapshot,
  sha256File,
  sourceFilePath,
  writePlan,
  writeState,
  writeWindows,
} from './planStore.ts'
import { buildWindowPlan } from './planner.ts'
import {
  SplitPlanError,
  WINDOW_SECONDS,
  windowGeometry,
  type PlanDocument,
  type PlanDocumentWithoutHash,
  type PlanError,
  type PlanState,
  type PublicPlan,
} from './types.ts'
import { discoverVideos } from './videos.ts'

const activeJobs = new Set<string>()
const executionClaims = new Set<string>()

function errorFromUnknown(error: unknown): PlanError {
  if (error instanceof SplitPlanError) {
    return { code: error.code, message: error.message, details: error.details.length > 0 ? error.details : undefined }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message || '内部错误' : String(error),
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

export function isPlanJobActive(planId: string): boolean {
  return activeJobs.has(planId) || executionClaims.has(planId)
}

/** 正在扫描、待审或执行中的计划会阻止新建计划。 */
export async function hasBlockingPlan(): Promise<boolean> {
  if (activeJobs.size > 0 || executionClaims.size > 0) return true
  const states = await listPlanStates()
  return states.some((state) => state.status === 'scanning' || state.status === 'pending_review' || state.status === 'executing')
}

export async function markInterruptedPlansFailed(): Promise<void> {
  const states = await listPlanStates()
  for (const state of states) {
    if (state.status !== 'scanning' && state.status !== 'executing') continue
    const failed: PlanState = {
      ...state,
      status: 'failed',
      progress: null,
      error: { code: 'INTERRUPTED', message: '服务重启或任务中断，需重新扫描后再执行' },
      result: null,
      updatedAt: nowIso(),
    }
    await writeState(failed).catch((error: unknown) => {
      console.warn(`[split] 标记中断计划失败：${state.planId}`, error)
    })
  }
}

async function runScanJob(planId: string): Promise<void> {
  let state: PlanState | null = null
  try {
    state = await readState(planId)
    if (!state) throw new SplitPlanError('PLAN_NOT_FOUND', '计划状态不存在')
    await writeState({
      ...state,
      progress: { stage: 'scanning', current: 0, total: 0, message: '解析 CSV' },
      updatedAt: nowIso(),
    })
    const sourcePath = sourceFilePath(planId)
    const [sourceStat, sourceSha] = await Promise.all([stat(sourcePath), sha256File(sourcePath)])
    const csv = await readAndValidateCsv(sourcePath)
    await writeState({
      ...state,
      progress: { stage: 'scanning', current: 1, total: 2, message: '扫描视频文件夹' },
      updatedAt: nowIso(),
    })
    const group = parseSourceFilename(state.originalFilename)
    const windowSeconds = state.windowSeconds ?? WINDOW_SECONDS
    const geometry = windowGeometry(windowSeconds)
    const videoScan = await discoverVideos(state.videoDir)
    const mismatched = videoScan.videos.filter((video) => !matchesGroupPrefix(video.name, group))
    const prefixWarnings: string[] = []
    let videos = videoScan.videos
    if (mismatched.length > 0) {
      const shown = mismatched
        .slice(0, 3)
        .map((video) => video.name)
        .join('、')
      if (state.ignoreMismatchedVideos !== true) {
        throw new SplitPlanError(
          'VIDEO_GROUP_MISMATCH',
          `视频文件名必须与 CSV 同组，以 ${group.name}_ 开头（例如 ${group.name}_20261228123023.mp4）；不符合：${shown}${mismatched.length > 3 ? ` 等 ${mismatched.length} 个` : ''}。勾选“跳过不符合组名的视频”可自动排除后继续。`,
        )
      }
      videos = videoScan.videos.filter((video) => matchesGroupPrefix(video.name, group))
      prefixWarnings.push(
        `已自动排除 ${mismatched.length} 个文件名与组 ${group.name} 不一致的视频：${shown}${mismatched.length > 3 ? ` 等 ${mismatched.length} 个` : ''}`,
      )
    }
    if (!videos.some((video) => video.usable)) {
      // 失败时带上每个文件的具体原因（最多 3 条），否则前端只能看到笼统的“没有可用视频”。
      const reasons = videos
        .filter((video) => !video.usable)
        .slice(0, 3)
        .map((video) => `${video.name}：${video.error ?? '未知原因'}`)
        .join('；')
        .slice(0, 400)
      const prefix = videos.length === 0 ? '视频文件夹中没有找到与该组匹配的视频文件' : '视频文件夹中没有可用视频'
      throw new SplitPlanError(
        'NO_USABLE_VIDEOS',
        reasons.length > 0 ? `${prefix}（${reasons}）` : `${prefix}（需有可识别起点、时长和视频流）`,
      )
    }
    const planned = buildWindowPlan(planId, csv.rows, videos, geometry)
    const snapshot = await readGroupSnapshot(state.outputDir, group)
    const diff = diffWindows(planned.windows, snapshot.windows)
    const windows = planned.windows
      .filter((_window, index) => !diff.skip.has(index))
      .map((window, index) => {
        const winId = snapshot.nextWinId + index
        return { ...window, winId, txtId: `${planId}_win_${String(winId).padStart(6, '0')}` }
      })
    if (windows.length === 0) {
      throw new SplitPlanError(
        'NOTHING_TO_APPEND',
        `组 ${group.name} 已包含全部 ${planned.windows.length} 个窗口，没有可追加内容（组内已有 ${snapshot.windows.length} 个窗口）`,
      )
    }
    const skippedWindows = planned.windows.length - windows.length
    const firstWindow = windows[0]
    const timeDeltaSeconds =
      firstWindow && snapshot.lastEndMs !== null ? (firstWindow.startMs - snapshot.lastEndMs) / 1000 : null
    const counts = { ...planned.counts, keptWindows: windows.length, skippedExistingWindows: skippedWindows }
    const scanWarnings = [...planned.warnings]
    if (skippedWindows > 0) {
      scanWarnings.push(
        `组 ${group.name} 已有 ${snapshot.windows.length} 个窗口，跳过重复 ${skippedWindows} 个，本次追加 ${windows.length} 个`,
      )
    }
    if (timeDeltaSeconds !== null && timeDeltaSeconds <= 0) {
      scanWarnings.push(
        `本次首个窗口与组内最后窗口时间重叠 ${Math.abs(timeDeltaSeconds).toFixed(3)} 秒，已按窗口级去重处理`,
      )
    }
    const warnings = unique([...videoScan.warnings, ...prefixWarnings, ...scanWarnings])
    const windowsSha256 = await writeWindows(planId, windows)
    const planBase: PlanDocumentWithoutHash = {
      schemaVersion: 1,
      planId,
      createdAt: state.createdAt,
      createdBy: state.createdBy,
      source: {
        filename: state.originalFilename,
        sizeBytes: sourceStat.size,
        sha256: sourceSha,
        encoding: csv.encoding,
        delimiter: csv.delimiter,
        timeColumn: csv.timeColumn,
        timeFormat: csv.timeFormat,
        sequenceColumn: csv.sequenceColumn,
        rowsRead: csv.rowsRead,
        rowsWithInvalidAxes: csv.rowsWithInvalidAxes,
      },
      params: {
        windowSeconds,
        slotCount: geometry.slotCount,
        minValidRows: geometry.minValidRows,
        petSize: group.size,
      },
      group,
      append: {
        groupDir: snapshot.groupDir,
        existingWindows: snapshot.windows.length,
        existingLastEndMs: snapshot.lastEndMs,
        timeDeltaSeconds,
        skippedExistingWindows: skippedWindows,
        newWindows: windows.length,
        nextWinId: snapshot.nextWinId,
        windowsSha256: snapshot.windowsSha256,
      },
      videoDir: state.videoDir,
      outputDir: state.outputDir,
      videos,
      counts,
      rejections: planned.rejections,
      warnings,
      windowCount: windows.length,
      windowsSha256,
    }
    const plan: PlanDocument = { ...planBase, planHash: computePlanHash(planBase) }
    await writePlan(plan)
    await writeState({
      ...state,
      status: 'pending_review',
      progress: null,
      error: null,
      result: null,
      updatedAt: nowIso(),
    })
  } catch (error) {
    if (state) {
      const failure = errorFromUnknown(error)
      console.error(`[split] 扫描失败 ${planId} ${failure.code}: ${failure.message}`)
      await writeState({
        ...state,
        status: 'failed',
        progress: null,
        error: errorFromUnknown(error),
        result: null,
        updatedAt: nowIso(),
      }).catch((writeError: unknown) => {
        console.warn(`[split] 扫描失败状态写入失败：${planId}`, writeError)
      })
    }
  }
}

export function startScanJob(planId: string): void {
  if (activeJobs.has(planId)) return
  activeJobs.add(planId)
  void runScanJob(planId).finally(() => {
    activeJobs.delete(planId)
  })
}

async function runExecutionJob(planId: string): Promise<void> {
  try {
    const result = await executePlan(planId)
    const state = await readState(planId)
    if (state) {
      await writeState({
        ...state,
        status: 'completed',
        progress: null,
        error: null,
        result,
        updatedAt: nowIso(),
      })
      await removeSourceSnapshot(planId)
    }
  } catch (error) {
    const state = await readState(planId)
    if (state && state.status !== 'completed') {
      const failure = errorFromUnknown(error)
      console.error(`[split] 执行失败 ${planId} ${failure.code}: ${failure.message}`)
      await writeState({
        ...state,
        status: 'failed',
        progress: null,
        error: errorFromUnknown(error),
        result: null,
        updatedAt: nowIso(),
      }).catch((writeError: unknown) => {
        console.warn(`[split] 执行失败状态写入失败：${planId}`, writeError)
      })
    }
  }
}

function startExecutionJob(planId: string): void {
  activeJobs.add(planId)
  void runExecutionJob(planId).finally(() => {
    activeJobs.delete(planId)
    executionClaims.delete(planId)
  })
}

/**
 * 确认并启动执行：校验状态/计划哈希/警告确认/输出目录；同一计划与全局范围只允许一次执行。
 * 路由调用返回后由后台任务推进状态，页面轮询 current 或 planId。
 */
export async function requestExecution(planId: string, planHash: string, acknowledgedWarnings: boolean): Promise<void> {
  if (!isValidPlanId(planId)) throw new SplitPlanError('INVALID_PLAN_ID', '计划 ID 不合法')
  if (executionClaims.has(planId) || activeJobs.has(planId)) {
    throw new SplitPlanError('PLAN_BUSY', '该计划正在执行，不能重复确认')
  }
  const state = await readState(planId)
  const plan = await readPlan(planId)
  if (!state || !plan) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
  if (state.status !== 'pending_review') {
    throw new SplitPlanError('PLAN_NOT_PENDING', state.status === 'executing' ? '该计划正在执行' : '计划当前不在待审状态')
  }
  if (planHash !== plan.planHash) throw new SplitPlanError('PLAN_STALE', '页面上的计划已过期，请刷新后重试')
  const { planHash: storedPlanHash, ...planWithoutHash } = plan
  if (computePlanHash(planWithoutHash) !== storedPlanHash) {
    throw new SplitPlanError('PLAN_HASH_MISMATCH', '计划文件被修改，不能执行')
  }
  if (plan.windowCount === 0) throw new SplitPlanError('NO_WINDOWS', '没有任何可执行窗口')
  if (plan.warnings.length > 0 && !acknowledgedWarnings) {
    throw new SplitPlanError('WARNINGS_NOT_ACKNOWLEDGED', '计划中有需要确认的警告/剔除项，请先勾选确认')
  }
  if (executionClaims.has(planId) || activeJobs.has(planId)) {
    throw new SplitPlanError('PLAN_BUSY', '该计划正在执行，不能重复确认')
  }
  executionClaims.add(planId)
  try {
    await assertManagedOutputRoot(plan.outputDir)
    await writeState({
      ...state,
      status: 'executing',
      progress: { stage: 'executing', current: 0, total: plan.windowCount, message: '写入 txt 与数据库' },
      error: null,
      result: null,
      updatedAt: nowIso(),
    })
  } catch (error) {
    executionClaims.delete(planId)
    throw error
  }
  startExecutionJob(planId)
}

/** 取消扫描后的待审/失败计划：只删除该系统计划目录，不触碰用户输出目录。 */
export async function cancelPlan(planId: string): Promise<void> {
  const state = await readState(planId)
  if (!state) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
  if (activeJobs.has(planId) || state.status === 'executing' || state.status === 'scanning') {
    throw new SplitPlanError('PLAN_BUSY', '扫描或执行进行中，暂不能取消')
  }
  if (state.status === 'completed') throw new SplitPlanError('PLAN_COMPLETED', '已完成计划不能取消')
  if (state.status === 'cancelled') return
  await removePlanDirectory(planId)
}

export async function getPublicPlan(planId: string): Promise<PublicPlan | null> {
  if (!isValidPlanId(planId)) return null
  const state = await readState(planId)
  if (!state) return null
  const plan = await readPlan(planId)
  return { ...state, plan: plan ?? null }
}

/** 当前计划：优先扫描中/待审/执行中，其次最新一份（含失败等）；读取时同时返回计划文档。 */
export async function getCurrentPublicPlan(): Promise<PublicPlan | null> {
  const states = await listPlanStates()
  if (states.length === 0) return null
  const active = states.find(
    (state) => state.status === 'scanning' || state.status === 'pending_review' || state.status === 'executing',
  )
  const selected = active ?? states[0]
  if (!selected) return null
  return await getPublicPlan(selected.planId)
}
