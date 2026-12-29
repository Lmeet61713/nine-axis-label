/**
 * 模块：切分计划执行器（CSV 切分计划 · 2026-12-28）
 * 职责：校验已审计划与源快照/视频指纹，在输出目录外写齐 txt，事务写 data_video 与 data_pose，最后把临时目录发布为输出目录；失败补偿本计划行。
 * 边界：只按已保存的 windows.jsonl 执行，不重新规划窗口；不生成实体视频；不写计划状态（由 planRunner 统一写）；不做重启后的自动对账。
 * 关联：split/planStore.ts、split/txt.ts、split/planRunner.ts、db/prisma.ts。
 */
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prisma } from '../db/prisma.ts'
import {
  assertOutputDirectoryEmpty,
  assertSafeOutputPath,
  computePlanHash,
  readPlan,
  readState,
  readWindows,
  sha256File,
  sha256Text,
  sourceFilePath,
  windowsFilePath,
} from './planStore.ts'
import { renderTxt, txtFileName } from './txt.ts'
import { SplitPlanError, WINDOW_MS, type PlanDocument, type PlanResult, type WindowRecord } from './types.ts'

async function verifyPlanAndSource(plan: PlanDocument): Promise<WindowRecord[]> {
  const { planHash, ...withoutHash } = plan
  const computedHash = computePlanHash(withoutHash)
  if (computedHash !== planHash) {
    throw new SplitPlanError('PLAN_HASH_MISMATCH', '计划文件内容与 planHash 不一致，拒绝执行')
  }
  if (typeof plan.windowsSha256 !== 'string' || plan.windowsSha256.length !== 64) {
    throw new SplitPlanError('PLAN_INVALID', '计划缺少有效的 windowsSha256')
  }
  const sourceHash = await sha256File(sourceFilePath(plan.planId))
  if (sourceHash !== plan.source.sha256) {
    throw new SplitPlanError('SOURCE_CHANGED', '源 CSV 快照与计划哈希不一致，请重新扫描')
  }
  let windowText: string
  try {
    windowText = await readFile(windowsFilePath(plan.planId), 'utf8')
  } catch {
    throw new SplitPlanError('WINDOWS_MISSING', '计划窗口文件不存在')
  }
  if (sha256Text(windowText) !== plan.windowsSha256) {
    throw new SplitPlanError('WINDOWS_CHANGED', '窗口文件与计划哈希不一致，请重新扫描')
  }
  const windows = await readWindows(plan.planId)
  if (windows.length !== plan.windowCount || windows.length === 0) {
    throw new SplitPlanError('WINDOWS_INVALID', '窗口数量与计划不一致或为空')
  }
  return windows
}

async function verifyUsedVideos(plan: PlanDocument, windows: WindowRecord[]): Promise<void> {
  const byName = new Map(plan.videos.map((video) => [video.name, video]))
  const usedNames = new Set(windows.map((window) => window.videoName))
  for (const name of usedNames) {
    const video = byName.get(name)
    if (!video || !video.usable || video.startMs === null || video.endMs === null) {
      throw new SplitPlanError('VIDEO_RECORD_MISSING', `窗口使用的视频不在计划的可用视频清单中：${name}`)
    }
    let currentStat
    try {
      currentStat = await stat(video.path)
    } catch {
      throw new SplitPlanError('VIDEO_FILE_MISSING', `源视频不存在：${video.path}`)
    }
    if (!currentStat.isFile() || currentStat.size !== video.size || Math.round(currentStat.mtimeMs) !== video.mtimeMs) {
      throw new SplitPlanError('VIDEO_FILE_CHANGED', `源视频文件大小或修改时间已变化：${video.name}；请重新扫描`)
    }
    for (const window of windows) {
      if (window.videoName !== name) continue
      if (window.videoPath !== video.path || window.startMs < video.startMs || window.endMs > video.endMs) {
        throw new SplitPlanError('WINDOW_VIDEO_MISMATCH', `窗口 ${window.txtId} 与源视频范围不一致：${name}`)
      }
    }
  }
}

async function compensate(planId: string, videoIds: number[], txtIds: string[]): Promise<void> {
  if (videoIds.length === 0 && txtIds.length === 0) return
  try {
    await prisma.$transaction(async (tx) => {
      if (txtIds.length > 0) await tx.dataPose.deleteMany({ where: { txtId: { in: txtIds } } })
      if (videoIds.length > 0) await tx.dataVideo.deleteMany({ where: { videoId: { in: videoIds } } })
    })
  } catch (error) {
    console.warn(`[split] 计划 ${planId} 发布失败后的数据库补偿未完成，请人工核对`, error)
  }
}

async function targetExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * 执行已确认计划：只读已审计划。DB 事务成功后才发布 txt；发布失败则补偿本计划刚写入的行。
 * 返回计划结果；状态 completed/failed 由调用方（planRunner）写入。
 */
export async function executePlan(planId: string): Promise<PlanResult> {
  const state = await readState(planId)
  const plan = await readPlan(planId)
  if (!state || !plan) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
  if (state.status !== 'executing') throw new SplitPlanError('PLAN_NOT_EXECUTING', '计划不在执行状态')

  assertSafeOutputPath(plan.videoDir, plan.outputDir)
  await assertOutputDirectoryEmpty(plan.outputDir)
  const windows = await verifyPlanAndSource(plan)
  await verifyUsedVideos(plan, windows)

  const stagingDir = `${plan.outputDir}.staging-${planId}-${Date.now().toString(36)}`
  const labelsDir = join(stagingDir, 'labels_txt')
  const writtenTxt: string[] = []
  const insertedVideoIds: number[] = []
  const insertedTxtIds: string[] = []
  let committed = false
  let published = false

  try {
    await mkdir(dirname(plan.outputDir), { recursive: true })
    await mkdir(labelsDir, { recursive: true })
    for (const window of windows) {
      const name = txtFileName(window.winId)
      await writeFile(join(labelsDir, name), renderTxt(window), 'utf8')
      writtenTxt.push(name)
    }
    const written = (await readdir(labelsDir)).filter((name) => name.endsWith('.txt')).sort()
    if (written.length !== windows.length || writtenTxt.length !== windows.length) {
      throw new SplitPlanError('TXT_WRITE_INCOMPLETE', 'txt 写入数量与计划不一致')
    }

    await prisma.$transaction(
      async (tx) => {
        for (const window of windows) {
          const videoUrl = pathToFileURL(window.videoPath).href
          const created = await tx.dataVideo.create({
            data: {
              rawVideo: window.videoName,
              startSeconds: window.videoOffsetMs / 1000,
              endSeconds: (window.videoOffsetMs + WINDOW_MS) / 1000,
              filePath: window.videoPath,
              url: videoUrl,
              petSize: plan.params.petSize,
              segmentSeconds: plan.params.windowSeconds,
              materialized: false,
            },
            select: { videoId: true },
          })
          insertedVideoIds.push(created.videoId)
          await tx.dataPose.create({
            data: {
              txtId: window.txtId,
              sourceTable: plan.source.filename,
              startMs: BigInt(window.startMs),
              endMs: BigInt(window.endMs),
              videoUrl,
              videoId: created.videoId,
            },
          })
          insertedTxtIds.push(window.txtId)
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    )
    committed = true

    await assertOutputDirectoryEmpty(plan.outputDir)
    if (await targetExists(plan.outputDir)) await rmdir(plan.outputDir)
    await rename(stagingDir, plan.outputDir)
    published = true

    return {
      txtCount: windows.length,
      dataPoseCount: insertedTxtIds.length,
      dataVideoCount: insertedVideoIds.length,
      outputDir: plan.outputDir,
      completedAt: new Date().toISOString(),
    }
  } catch (error) {
    if (committed && !published) await compensate(planId, insertedVideoIds, insertedTxtIds)
    if (!published) await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
