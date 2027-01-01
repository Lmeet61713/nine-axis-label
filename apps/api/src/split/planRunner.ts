/**
 * 模块：切分计划扫描/执行任务与当前计划选择（CSV 切分可靠性 · 2027-01-02）
 * 职责：异步扫描生成 plan.json/windows.jsonl；串行化创建/确认/取消；执行已确认计划并推进 state.json；启动对账续跑执行中计划；生命周期互斥保证同一时间一个活动/待审计划。
 * 边界：计划状态仍在磁盘；任务锁是进程内互斥，另由 server.ts 的 PostgreSQL 单实例会话锁保证单 API；不直接写数据库行（执行器负责）。旧 executing 无 manifest 不自动清理，保留阻塞提示。
 * 关联：split/csv.ts、split/videos.ts、split/planner.ts、split/planStore.ts、split/executor.ts、routes/split-plans.ts。
 */
import { copyFile, stat } from 'node:fs/promises'
import { readAndValidateCsv } from './csv.ts'
import { cleanupFailedExecution, executePlan } from './executor.ts'
import { readExecutionManifest } from './executionState.ts'
import { assertManagedOutputRoot, diffWindows, matchesGroupPrefix, parseSourceFilename, readGroupSnapshot } from './groups.ts'
import {
  computePlanHash,
  ensurePlanDirectory,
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
import { newPlanId } from './time.ts'
import {
  SplitPlanError,
  WINDOW_SECONDS,
  windowGeometry,
  type PlanDocument,
  type PlanDocumentWithoutHash,
  type PlanError,
  type PlanGroupInfo,
  type PlanResult,
  type PlanState,
  type PublicPlan,
} from './types.ts'
import { discoverVideos } from './videos.ts'

const activeJobs = new Set<string>()
const executionClaims = new Set<string>()
let lifecycleTail: Promise<void> = Promise.resolve()

/** 计划生命周期互斥：只串行化状态变更与创建/确认/取消，不包住长扫描/执行本身。 */
function withPlanLifecycle<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycleTail.then(task, task)
  lifecycleTail = run.then(() => undefined, () => undefined)
  return run
}

function isRecoveryPending(error: unknown): boolean {
  return error instanceof SplitPlanError && (error.code === 'RECOVERY_PENDING' || error.code === 'EXECUTION_STATE_INVALID')
}

/** 这些错误发生在执行器安全清理分支之外（计划/清单尚未进入清理流程），不能直接假标失败。 */
const RECOVERY_BLOCKING_CODES = new Set(['PLAN_NOT_FOUND', 'PLAN_NOT_EXECUTING', 'PLAN_STALE'])

function isBlockingFailure(error: unknown): boolean {
  return isRecoveryPending(error) || (error instanceof SplitPlanError && RECOVERY_BLOCKING_CODES.has(error.code))
}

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

async function hasBlockingPlanUnsafe(): Promise<boolean> {
  if (activeJobs.size > 0 || executionClaims.size > 0) return true
  const states = await listPlanStates()
  return states.some((state) => state.status === 'scanning' || state.status === 'pending_review' || state.status === 'executing')
}

/** 正在扫描、待审或执行中的计划会阻止新建计划；真正的创建/确认在 withPlanLifecycle 内再次检查。 */
export async function hasBlockingPlan(): Promise<boolean> {
  return await hasBlockingPlanUnsafe()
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
    const snapshot = await readGroupSnapshot(state.outputDir, group, { requireArtifacts: true })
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
    await finishScanJob(planId, {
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
      await finishScanJob(planId, {
        ...state,
        status: 'failed',
        progress: null,
        error: errorFromUnknown(error),
        result: null,
        updatedAt: nowIso(),
      }).catch((writeError: unknown) => {
        console.warn(`[split] 扫描失败状态写入失败：${planId}`, writeError)
      })
    } else {
      await withPlanLifecycle(async () => {
        activeJobs.delete(planId)
      })
    }
  }
}

async function finishScanJob(planId: string, nextState: PlanState): Promise<void> {
  await withPlanLifecycle(async () => {
    await writeState(nextState)
    activeJobs.delete(planId)
  })
}

function startScanJob(planId: string): void {
  if (activeJobs.has(planId)) return
  activeJobs.add(planId)
  void runScanJob(planId).catch((error: unknown) => {
    console.error(`[split] 扫描任务收尾异常 ${planId}`, error)
  })
}

export interface CreateSplitPlanInput {
  sourceTempFile: string
  originalFilename: string
  videoDir: string
  outputDir: string
  group: PlanGroupInfo
  windowSeconds: number
  ignoreMismatchedVideos: boolean
  createdBy: string
}

export interface CreateSplitPlanResult {
  planId: string
  status: 'scanning'
}

/** 上传临时文件准备完后调用：最终 hasBlocking 检查、建计划目录、写 scanning、登记扫描在同一互斥区。 */
export async function createSplitPlan(input: CreateSplitPlanInput): Promise<CreateSplitPlanResult> {
  return await withPlanLifecycle(async () => {
    if (await hasBlockingPlanUnsafe()) {
      throw new SplitPlanError('SPLIT_BUSY', '已有待审或执行中的切分计划，请先处理当前计划')
    }
    const planId = newPlanId()
    let planCreated = false
    let launched = false
    try {
      await ensurePlanDirectory(planId)
      planCreated = true
      await copyFile(input.sourceTempFile, sourceFilePath(planId))
      const now = new Date().toISOString()
      const state: PlanState = {
        schemaVersion: 1,
        planId,
        status: 'scanning',
        originalFilename: input.originalFilename,
        videoDir: input.videoDir,
        outputDir: input.outputDir,
        petSize: input.group.size,
        group: input.group,
        windowSeconds: input.windowSeconds,
        ignoreMismatchedVideos: input.ignoreMismatchedVideos,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
        progress: { stage: 'scanning', current: 0, total: 0, message: '等待扫描' },
        error: null,
        result: null,
      }
      await writeState(state)
      startScanJob(planId)
      launched = true
      return { planId, status: 'scanning' }
    } catch (error) {
      if (planCreated && !launched) await removePlanDirectory(planId).catch(() => undefined)
      throw error
    }
  })
}

async function runExecutionJob(planId: string): Promise<void> {
  let result: PlanResult | null = null
  let failure: unknown = null
  try {
    result = await executePlan(planId)
  } catch (error) {
    failure = error
  }
  await withPlanLifecycle(async () => {
    const state = await readState(planId).catch(() => null)
    if (!state) {
      console.warn(`[split] 执行任务找不到计划状态：${planId}，保留内存占位等待人工核对`)
      return
    }
    if (result) {
      try {
        await writeState({
          ...state,
          status: 'completed',
          progress: null,
          error: null,
          result,
          updatedAt: nowIso(),
        })
        await removeSourceSnapshot(planId)
        activeJobs.delete(planId)
        executionClaims.delete(planId)
      } catch (writeError) {
        console.warn(`[split] 执行完成状态写入失败，保留活动占位等待重启对账：${planId}`, writeError)
      }
      return
    }
    if (state.status === 'completed') {
      activeJobs.delete(planId)
      executionClaims.delete(planId)
      return
    }
    const recovery = isBlockingFailure(failure)
    const failureInfo = errorFromUnknown(failure)
    if (recovery) {
      console.warn(`[split] 执行需对账 ${planId} ${failureInfo.code}: ${failureInfo.message}`)
    } else {
      console.error(`[split] 执行失败 ${planId} ${failureInfo.code}: ${failureInfo.message}`)
    }
    try {
      await writeState({
        ...state,
        status: recovery ? 'executing' : 'failed',
        progress: null,
        error: failureInfo,
        result: null,
        updatedAt: nowIso(),
      })
      activeJobs.delete(planId)
      executionClaims.delete(planId)
    } catch (writeError) {
      console.warn(`[split] 执行${recovery ? '阻塞' : '失败'}状态写入失败，保留活动占位等待重启对账：${planId}`, writeError)
    }
  })
}

function startExecutionJob(planId: string): void {
  activeJobs.add(planId)
  void runExecutionJob(planId).catch((error: unknown) => {
    console.error(`[split] 执行任务收尾异常 ${planId}，保留内存占位等待重启对账`, error)
  })
}

/**
 * 确认并启动执行：校验状态/计划哈希/警告确认/输出目录；同一计划与全局范围只允许一次执行。
 * 路由调用返回后由后台任务推进状态，页面轮询 current 或 planId。
 */
export async function requestExecution(planId: string, planHash: string, acknowledgedWarnings: boolean): Promise<void> {
  if (!isValidPlanId(planId)) throw new SplitPlanError('INVALID_PLAN_ID', '计划 ID 不合法')
  await withPlanLifecycle(async () => {
    if (activeJobs.size > 0 || executionClaims.size > 0) {
      throw new SplitPlanError('PLAN_BUSY', '已有切分计划正在扫描或执行，不能同时确认')
    }
    const states = await listPlanStates()
    const otherActive = states.find(
      (item) =>
        item.planId !== planId &&
        (item.status === 'scanning' || item.status === 'pending_review' || item.status === 'executing'),
    )
    if (otherActive) {
      throw new SplitPlanError('PLAN_BUSY', '已存在其他活动计划，请先处理当前计划')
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
    executionClaims.add(planId)
    try {
      await assertManagedOutputRoot(plan.outputDir)
      await writeState({
        ...state,
        status: 'executing',
        progress: { stage: 'executing', current: 0, total: plan.windowCount, message: '切出、校验并发布文件，最后写入数据库' },
        error: null,
        result: null,
        updatedAt: nowIso(),
      })
    } catch (error) {
      executionClaims.delete(planId)
      throw error
    }
    startExecutionJob(planId)
  })
}

/** 取消待审计划；failed 计划先按 manifest 对账清理；无活动任务但处于对账阻塞的 executing 计划先尝试恢复/清理，不能安全清理则拒绝。 */
export async function cancelPlan(planId: string): Promise<void> {
  if (!isValidPlanId(planId)) throw new SplitPlanError('INVALID_PLAN_ID', '计划 ID 不合法')
  await withPlanLifecycle(async () => {
    const state = await readState(planId)
    if (!state) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
    if (executionClaims.has(planId) || activeJobs.has(planId)) {
      throw new SplitPlanError('PLAN_BUSY', '扫描或执行进行中，暂不能取消')
    }
    if (state.status === 'scanning') throw new SplitPlanError('PLAN_BUSY', '扫描进行中，暂不能取消')
    if (state.status === 'completed') throw new SplitPlanError('PLAN_COMPLETED', '已完成计划不能取消')
    if (state.status === 'cancelled') return
    if (state.status === 'executing') {
      let manifest
      try {
        manifest = await readExecutionManifest(planId)
      } catch (error) {
        throw new SplitPlanError('PLAN_BUSY', `执行清单异常，不能安全取消：${error instanceof Error ? error.message : String(error)}`)
      }
      if (!manifest) {
        throw new SplitPlanError('PLAN_BUSY', '执行状态缺少恢复清单，不能安全取消；请人工核对文件与数据库')
      }
      let result: PlanResult
      try {
        result = await executePlan(planId)
      } catch (error) {
        if (isRecoveryPending(error)) {
          throw new SplitPlanError('PLAN_BUSY', `计划仍处于对账/阻塞状态，暂不能取消：${error instanceof Error ? error.message : String(error)}`)
        }
        try {
          await cleanupFailedExecution(planId)
        } catch (cleanupError) {
          throw new SplitPlanError('PLAN_BUSY', `取消前清理失败或状态不确定，未删除计划目录：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`)
        }
        await removePlanDirectory(planId)
        return
      }
      try {
        await writeState({
          ...state,
          status: 'completed',
          progress: null,
          error: null,
          result,
          updatedAt: nowIso(),
        })
        await removeSourceSnapshot(planId)
      } catch (error) {
        throw new SplitPlanError('PLAN_BUSY', `计划已完成数据写入但状态更新失败，未删除计划目录：${error instanceof Error ? error.message : String(error)}`)
      }
      throw new SplitPlanError('PLAN_COMPLETED', '计划在取消前已恢复完成，不能取消')
    }
    if (state.status === 'failed') {
      try {
        await cleanupFailedExecution(planId)
      } catch (error) {
        throw new SplitPlanError('PLAN_BUSY', `取消前对账/清理未通过，未删除计划目录：${error instanceof Error ? error.message : String(error)}`)
      }
      await removePlanDirectory(planId)
      return
    }
    if (state.status === 'pending_review') {
      await removePlanDirectory(planId)
      return
    }
    throw new SplitPlanError('PLAN_BUSY', `计划当前状态 ${state.status} 不能取消`)
  })
}

/**
 * 启动对账：在服务器开始监听前调用。scanning 无执行产物可标失败；executing 有 manifest 则续跑到完成或安全失败，
 * DB 已提交/部分行/不可判定/清理失败则保留 executing + 错误提示，不清理、不假标失败；旧 executing 无 manifest 保守阻塞。
 */
export async function reconcileInterruptedPlans(): Promise<void> {
  await withPlanLifecycle(async () => {
    const states = await listPlanStates()
    for (const state of states) {
      if (state.status === 'scanning') {
        const failed: PlanState = {
          ...state,
          status: 'failed',
          progress: null,
          error: { code: 'INTERRUPTED', message: '服务重启时扫描中断，未产生执行产物，请重新扫描' },
          result: null,
          updatedAt: nowIso(),
        }
        await writeState(failed).catch((error: unknown) => {
          console.warn(`[split] 启动对账标记扫描失败写入失败：${state.planId}`, error)
        })
        continue
      }
      if (state.status !== 'executing') continue
      let manifest
      try {
        manifest = await readExecutionManifest(state.planId)
      } catch (error) {
        const failure = errorFromUnknown(error)
        console.warn(`[split] 启动对账发现执行清单不可读，保留阻塞：${state.planId} ${failure.code}: ${failure.message}`)
        await writeState({
          ...state,
          status: 'executing',
          progress: null,
          error: { code: 'RECOVERY_PENDING', message: `执行清单损坏或不可读，保留阻塞等待人工/重启对账：${failure.message}` },
          result: null,
          updatedAt: nowIso(),
        }).catch((writeError: unknown) => {
          console.warn(`[split] 启动对账阻塞状态写入失败：${state.planId}`, writeError)
        })
        continue
      }
      if (!manifest) {
        console.warn(`[split] 启动对账发现旧 executing 计划无 manifest，保留阻塞且不清理：${state.planId}`)
        await writeState({
          ...state,
          status: 'executing',
          progress: null,
          error: { code: 'LEGACY_RECOVERY_REQUIRED', message: '旧执行计划没有 manifest，启动时未自动清理任何文件或数据库行，请人工核对后处理' },
          result: null,
          updatedAt: nowIso(),
        }).catch((writeError: unknown) => {
          console.warn(`[split] 启动对账旧计划提示写入失败：${state.planId}`, writeError)
        })
        continue
      }
      try {
        const result = await executePlan(state.planId)
        await writeState({
          ...state,
          status: 'completed',
          progress: null,
          error: null,
          result,
          updatedAt: nowIso(),
        })
        await removeSourceSnapshot(state.planId)
        console.log(`[split] 启动对账续跑完成：${state.planId}`)
      } catch (error) {
        const failure = errorFromUnknown(error)
        const recovery = isBlockingFailure(error)
        if (recovery) {
          console.warn(`[split] 启动对账保留阻塞：${state.planId} ${failure.code}: ${failure.message}`)
        } else {
          console.error(`[split] 启动对账清理后失败：${state.planId} ${failure.code}: ${failure.message}`)
        }
        await writeState({
          ...state,
          status: recovery ? 'executing' : 'failed',
          progress: null,
          error: failure,
          result: null,
          updatedAt: nowIso(),
        }).catch((writeError: unknown) => {
          console.warn(`[split] 启动对账状态写入失败：${state.planId}`, writeError)
        })
      }
    }
  })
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
