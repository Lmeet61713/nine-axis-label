/**
 * 模块：切分计划执行器（CSV 切分可靠性 · 2027-01-02）
 * 职责：按已审计划在 staging 逐窗生成 txt/clips/posters 并记录哈希；全部就绪后无覆盖发布到输出组并校验；最后用单个数据库事务写入 data_video/data_pose，并在同事务内按方案 (segment_seconds, pet_size) 为新窗口每 5 个一组新建 pose_cluster 与 cluster_id/cluster_seq；支持持久 manifest 断点续切、续发布、启动对账和只清理本计划可证文件。
 * 边界：只按 windows.jsonl 执行，不重新规划；不覆盖已有目标；不写计划状态（由 planRunner 写）；只修改本计划新增行，绝不重排旧集群、不补旧短尾、不改已有 data_pose 的 cluster 字段；staging 在 DB 提交前始终保留，registry 失败不判数据失败。
 * 关联：split/planStore.ts、split/executionState.ts、split/planRunner.ts、split/groups.ts、media/poseClipper.ts、media/poseClusters.ts、db/prisma.ts、ADR-0021、ADR-0032。
 */
import { link, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prisma } from '../db/prisma.ts'
import { countPoseClusters, nextPoseClusterNo, planPoseClusterSlots } from '../media/poseClusters.ts'
import { cutWindowClip, renderWindowPoster } from '../media/poseClipper.ts'
import { assertManagedOutputRoot, groupDirOf, readGroupSnapshot, writeRegistry } from './groups.ts'
import {
  readExecutionManifest,
  readWindowProgress,
  removeExecutionManifest,
  stagingDirectory,
  windowProgressPath,
  writeExecutionManifest,
  writeWindowProgress,
  type ExecutionManifest,
  type WindowHashes,
} from './executionState.ts'
import {
  assertSafeOutputPath,
  atomicWriteText,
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
import { SplitPlanError, type PlanDocument, type PlanResult, type WindowRecord } from './types.ts'

interface ExecWindow {
  window: WindowRecord
  winId: number
  txtId: string
  txtName: string
  clipName: string
  posterName: string
  stagedTxt: string
  stagedClip: string
  stagedPoster: string
  targetTxt: string
  targetClip: string
  targetPoster: string
  clipUrl: string
}

type DbState = 'none' | 'partial' | 'all'

const GROUP_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}_(small|large)$/i

function recoveryError(message: string, details: string[] = []): SplitPlanError {
  return new SplitPlanError('RECOVERY_PENDING', message, details)
}

function recoveryFrom(error: unknown, fallback: string): SplitPlanError {
  if (error instanceof SplitPlanError && error.code === 'RECOVERY_PENDING') return error
  const message = error instanceof Error && error.message ? `${fallback}：${error.message}` : fallback
  return recoveryError(message)
}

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

function makeExecWindows(plan: PlanDocument, windows: WindowRecord[]): ExecWindow[] {
  if (!plan.group) throw new SplitPlanError('PLAN_STALE', '该计划缺少分组信息，请重新扫描')
  const groupDir = groupDirOf(plan.outputDir, plan.group)
  const stagingDir = stagingDirectory(plan.outputDir, plan.planId)
  return windows.map((window) => {
    const txtName = txtFileName(window.winId)
    const base = txtName.replace(/\.txt$/, '')
    const clipName = `${base}.mp4`
    const posterName = `${base}.jpg`
    const stagedTxt = join(stagingDir, 'labels_txt', txtName)
    const stagedClip = join(stagingDir, 'clips', clipName)
    const stagedPoster = join(stagingDir, 'posters', posterName)
    const targetTxt = join(groupDir, 'labels_txt', txtName)
    const targetClip = join(groupDir, 'clips', clipName)
    const targetPoster = join(groupDir, 'posters', posterName)
    return {
      window,
      winId: window.winId,
      txtId: window.txtId,
      txtName,
      clipName,
      posterName,
      stagedTxt,
      stagedClip,
      stagedPoster,
      targetTxt,
      targetClip,
      targetPoster,
      clipUrl: pathToFileURL(targetClip).href,
    }
  })
}

function manifestWindowsFromItems(items: ExecWindow[]) {
  return items.map((item) => ({
    winId: item.winId,
    txtId: item.txtId,
    txtName: item.txtName,
    clipName: item.clipName,
    posterName: item.posterName,
  }))
}

function createFreshManifest(plan: PlanDocument, items: ExecWindow[]): ExecutionManifest {
  if (!plan.group) throw new SplitPlanError('PLAN_STALE', '该计划缺少分组信息，请重新扫描')
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    planId: plan.planId,
    planHash: plan.planHash,
    groupName: plan.group.name,
    groupDir: groupDirOf(plan.outputDir, plan.group),
    stagingDir: stagingDirectory(plan.outputDir, plan.planId),
    phase: 'staging',
    createdAt: now,
    updatedAt: now,
    windows: manifestWindowsFromItems(items),
  }
}

/** 清单自身路径/窗口名必须自洽，否则不参与清理，避免损坏的清单删除任意文件。 */
function assertManifestShape(manifest: ExecutionManifest): void {
  if (!GROUP_NAME_RE.test(manifest.groupName)) throw recoveryError('执行清单的组名无效，保持阻塞')
  if (!isAbsolute(manifest.groupDir) || !isAbsolute(manifest.stagingDir)) {
    throw recoveryError('执行清单路径不是绝对路径，保持阻塞')
  }
  const groupDir = resolve(manifest.groupDir)
  if (basename(groupDir) !== manifest.groupName) throw recoveryError('执行清单组目录不一致，保持阻塞')
  if (resolve(manifest.stagingDir) !== resolve(stagingDirectory(dirname(groupDir), manifest.planId))) {
    throw recoveryError('执行清单 staging 路径不一致，保持阻塞')
  }
  if (manifest.windows.length === 0) throw recoveryError('执行清单没有窗口，保持阻塞')
  const winIds = new Set<number>()
  const txtIds = new Set<string>()
  for (const window of manifest.windows) {
    if (!Number.isInteger(window.winId) || window.winId < 0) throw recoveryError('执行清单窗口号无效，保持阻塞')
    if (winIds.has(window.winId) || txtIds.has(window.txtId)) throw recoveryError('执行清单窗口重复，保持阻塞')
    winIds.add(window.winId)
    txtIds.add(window.txtId)
    const txtName = txtFileName(window.winId)
    const base = txtName.replace(/\.txt$/, '')
    if (window.txtName !== txtName || window.clipName !== `${base}.mp4` || window.posterName !== `${base}.jpg`) {
      throw recoveryError('执行清单窗口文件名无效，保持阻塞')
    }
  }
}

function assertManifestMatchesPlan(plan: PlanDocument, manifest: ExecutionManifest, items: ExecWindow[]): void {
  if (!plan.group) throw new SplitPlanError('PLAN_STALE', '该计划缺少分组信息，请重新扫描')
  const expectedGroupDir = groupDirOf(plan.outputDir, plan.group)
  const expectedStagingDir = stagingDirectory(plan.outputDir, plan.planId)
  const manifestWindows = manifest.windows
  const matchesWindows = manifestWindows.length === items.length && items.every((item, index) => {
    const recorded = manifestWindows[index]
    return recorded?.winId === item.winId && recorded.txtId === item.txtId && recordNamesMatch(recorded, item)
  })
  if (
    manifest.planId !== plan.planId ||
    manifest.planHash !== plan.planHash ||
    manifest.groupName !== plan.group.name ||
    resolve(manifest.groupDir) !== resolve(expectedGroupDir) ||
    resolve(manifest.stagingDir) !== resolve(expectedStagingDir) ||
    !matchesWindows
  ) {
    throw new SplitPlanError('EXECUTION_STATE_MISMATCH', '执行清单与当前计划/窗口不一致，本计划文件将按清单校验后清理，请重新扫描')
  }
}

function recordNamesMatch(recorded: ExecutionManifest['windows'][number] | undefined, item: ExecWindow): boolean {
  return (
    recorded?.txtName === item.txtName &&
    recorded.clipName === item.clipName &&
    recorded.posterName === item.posterName
  )
}

function allHashesPresent(manifest: ExecutionManifest): boolean {
  return manifest.windows.length > 0 && manifest.windows.every((window) => window.hashes !== undefined)
}

async function pathKind(filePath: string): Promise<'missing' | 'file' | 'other'> {
  try {
    const info = await stat(filePath)
    return info.isFile() ? 'file' : 'other'
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return 'missing'
    throw error
  }
}

async function stagedFilesMatch(item: ExecWindow, hashes: WindowHashes): Promise<boolean> {
  try {
    if (
      (await pathKind(item.stagedTxt)) !== 'file' ||
      (await pathKind(item.stagedClip)) !== 'file' ||
      (await pathKind(item.stagedPoster)) !== 'file'
    ) return false
    const [txt, clip, poster] = await Promise.all([
      sha256File(item.stagedTxt),
      sha256File(item.stagedClip),
      sha256File(item.stagedPoster),
    ])
    return txt === hashes.txt && clip === hashes.clip && poster === hashes.poster
  } catch {
    return false
  }
}

async function assertBaseline(plan: PlanDocument, items: ExecWindow[]): Promise<void> {
  if (!plan.group || !plan.append) throw new SplitPlanError('PLAN_STALE', '该计划缺少分组/追加信息，请重新扫描')
  const snapshot = await readGroupSnapshot(plan.outputDir, plan.group, {
    requireArtifacts: true,
    ignoreTxtFiles: new Set(items.map((item) => item.txtName)),
  })
  if (
    snapshot.windowsSha256 !== plan.append.windowsSha256 ||
    snapshot.nextWinId !== plan.append.nextWinId ||
    snapshot.windows.length !== plan.append.existingWindows
  ) {
    throw new SplitPlanError('OUTPUT_CHANGED', '输出组目录在审阅后被改动，本计划文件将按清单校验后清理，请重新扫描')
  }
}

async function ensureStaged(plan: PlanDocument, items: ExecWindow[], manifest: ExecutionManifest): Promise<void> {
  const byWinId = new Map(manifest.windows.map((window) => [window.winId, window]))
  const needsStaging = manifest.windows.some((window) => window.hashes === undefined)
  if (needsStaging) {
    await mkdir(join(manifest.stagingDir, 'labels_txt'), { recursive: true })
    await mkdir(join(manifest.stagingDir, 'clips'), { recursive: true })
    await mkdir(join(manifest.stagingDir, 'posters'), { recursive: true })
    for (const [index, item] of items.entries()) {
      const record = byWinId.get(item.winId)
      if (!record) throw recoveryError('执行清单缺少窗口记录，保持阻塞')
      if (record.hashes) continue
      const marker = await readWindowProgress(manifest.stagingDir, item.winId)
      if (marker && await stagedFilesMatch(item, marker)) {
        record.hashes = marker
        continue
      }
      await rm(windowProgressPath(manifest.stagingDir, item.winId), { force: true }).catch(() => undefined)
      await rm(item.stagedTxt, { force: true }).catch(() => undefined)
      await rm(item.stagedClip, { force: true }).catch(() => undefined)
      await rm(item.stagedPoster, { force: true }).catch(() => undefined)
      const txtText = renderTxt(item.window, plan.params.slotCount)
      await atomicWriteText(item.stagedTxt, txtText)
      const startSeconds = item.window.videoOffsetMs / 1000
      const durationSeconds = (item.window.endMs - item.window.startMs) / 1000
      await cutWindowClip({
        sourcePath: item.window.videoPath,
        startSeconds,
        endSeconds: startSeconds + durationSeconds,
        targetPath: item.stagedClip,
      })
      await renderWindowPoster({ clipPath: item.stagedClip, posterPath: item.stagedPoster })
      const hashes: WindowHashes = {
        txt: sha256Text(txtText),
        clip: await sha256File(item.stagedClip),
        poster: await sha256File(item.stagedPoster),
      }
      await writeWindowProgress(manifest.stagingDir, item.winId, hashes)
      record.hashes = hashes
      if ((index + 1) % 20 === 0 || index + 1 === items.length) {
        console.log(`[split] ${plan.planId} 窗口切片 ${index + 1}/${items.length}`)
      }
    }
  }
  if (!allHashesPresent(manifest)) throw recoveryError('逐窗产物未全部完成，无法发布')
  if (manifest.phase === 'staging' || manifest.phase === 'staged') {
    manifest.phase = 'staged'
    await writeExecutionManifest(manifest)
  }
}

async function linkNoOverwrite(sourcePath: string, targetPath: string): Promise<boolean> {
  let lastError: unknown
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      await link(sourcePath, targetPath)
      return true
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'EEXIST') return false
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25))
    }
  }
  throw lastError
}

async function publishArtifact(stagedPath: string, targetPath: string, expectedHash: string, label: string): Promise<void> {
  const targetKind = await pathKind(targetPath)
  if (targetKind !== 'missing') {
    if (targetKind !== 'file') throw new SplitPlanError('OUTPUT_CHANGED', `目标不是普通文件：${label}；拒绝覆盖`)
    const actual = await sha256File(targetPath)
    if (actual !== expectedHash) throw new SplitPlanError('OUTPUT_CHANGED', `目标已存在且内容不同：${label}；拒绝覆盖`)
    return
  }
  const stagedKind = await pathKind(stagedPath)
  if (stagedKind !== 'file') throw new SplitPlanError('EXECUTION_ARTIFACT_MISSING', `staging 文件缺失，不能发布：${label}`)
  const stagedHash = await sha256File(stagedPath)
  if (stagedHash !== expectedHash) throw new SplitPlanError('STAGED_CORRUPT', `staging 文件哈希不匹配：${label}`)
  await mkdir(dirname(targetPath), { recursive: true })
  const linked = await linkNoOverwrite(stagedPath, targetPath)
  if (!linked) {
    const racedKind = await pathKind(targetPath)
    if (racedKind !== 'file') throw new SplitPlanError('OUTPUT_CHANGED', `目标已存在：${label}；拒绝覆盖`)
    const racedHash = await sha256File(targetPath)
    if (racedHash !== expectedHash) throw new SplitPlanError('OUTPUT_CHANGED', `目标已存在且内容不同：${label}；拒绝覆盖`)
    return
  }
  const finalHash = await sha256File(targetPath)
  if (finalHash !== expectedHash) throw new SplitPlanError('OUTPUT_CHANGED', `发布后校验失败：${label}`)
}

async function publishFiles(manifest: ExecutionManifest, markPhases: boolean): Promise<void> {
  if (!allHashesPresent(manifest)) throw recoveryError('执行清单缺少文件哈希，不能发布')
  if (markPhases && manifest.phase === 'staged') {
    manifest.phase = 'publishing'
    await writeExecutionManifest(manifest)
  }
  await mkdir(join(manifest.groupDir, 'labels_txt'), { recursive: true })
  await mkdir(join(manifest.groupDir, 'clips'), { recursive: true })
  await mkdir(join(manifest.groupDir, 'posters'), { recursive: true })
  for (const window of manifest.windows) {
    const hashes = window.hashes
    if (!hashes) throw recoveryError('执行清单缺少文件哈希，不能发布')
    const staged = join(manifest.stagingDir, 'labels_txt', window.txtName)
    const target = join(manifest.groupDir, 'labels_txt', window.txtName)
    await publishArtifact(staged, target, hashes.txt, `labels_txt/${window.txtName}`)
    const stagedClip = join(manifest.stagingDir, 'clips', window.clipName)
    const targetClip = join(manifest.groupDir, 'clips', window.clipName)
    await publishArtifact(stagedClip, targetClip, hashes.clip, `clips/${window.clipName}`)
    const stagedPoster = join(manifest.stagingDir, 'posters', window.posterName)
    const targetPoster = join(manifest.groupDir, 'posters', window.posterName)
    await publishArtifact(stagedPoster, targetPoster, hashes.poster, `posters/${window.posterName}`)
  }
  if (markPhases && manifest.phase === 'publishing') {
    manifest.phase = 'files_ready'
    await writeExecutionManifest(manifest)
  }
}

async function inspectDb(txtIds: string[]): Promise<DbState> {
  if (txtIds.length === 0) return 'none'
  const existing = await prisma.dataPose.count({ where: { txtId: { in: txtIds } } })
  if (existing === 0) return 'none'
  if (existing === txtIds.length) return 'all'
  return 'partial'
}

async function commitPlanRows(plan: PlanDocument, items: ExecWindow[]): Promise<void> {
  // 分组/编号在内存中预先算好：新窗口按 startMs 升序（同值保持计划顺序），每 5 个开一个新集群；旧集群不参与也不改动。
  const slots = planPoseClusterSlots(items.map((item) => ({ startMs: item.window.startMs })))
  const clusterCount = countPoseClusters(items.length)
  await prisma.$transaction(
    async (tx) => {
      const clusterIds: string[] = []
      if (clusterCount > 0) {
        // 追加只从当前方案 max(cluster_no)+1 开始建新集群；旧短尾不补齐，已有行不改写。
        const aggregate = await tx.poseCluster.aggregate({
          where: { segmentSeconds: plan.params.windowSeconds, petSize: plan.params.petSize },
          _max: { clusterNo: true },
        })
        const firstClusterNo = nextPoseClusterNo(aggregate._max.clusterNo)
        for (let offset = 0; offset < clusterCount; offset += 1) {
          const cluster = await tx.poseCluster.create({
            data: {
              segmentSeconds: plan.params.windowSeconds,
              petSize: plan.params.petSize,
              clusterNo: firstClusterNo + offset,
            },
            select: { clusterId: true },
          })
          clusterIds.push(cluster.clusterId)
        }
      }
      for (const [index, item] of items.entries()) {
        const window = item.window
        const slot = slots[index]
        const clusterId = slot ? (clusterIds[slot.clusterOffset] ?? null) : null
        if (!slot || !clusterId) throw new Error('姿态小集群分配失败，拒绝写入不完整的集群字段')
        const created = await tx.dataVideo.create({
          data: {
            rawVideo: window.videoName,
            startSeconds: window.videoOffsetMs / 1000,
            endSeconds: (window.videoOffsetMs + (window.endMs - window.startMs)) / 1000,
            filePath: item.targetClip,
            url: item.clipUrl,
            petSize: plan.params.petSize,
            segmentSeconds: plan.params.windowSeconds,
            materialized: true,
          },
          select: { videoId: true },
        })
        await tx.dataPose.create({
          data: {
            txtId: window.txtId,
            sourceTable: plan.source.filename,
            startMs: BigInt(window.startMs),
            endMs: BigInt(window.endMs),
            videoUrl: item.clipUrl,
            videoId: created.videoId,
            clusterId,
            clusterSeq: slot.clusterSeq,
          },
        })
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  )
}

async function rollbackArtifacts(manifest: ExecutionManifest): Promise<boolean> {
  const ownedTargets: string[] = []
  try {
    for (const window of manifest.windows) {
      const artifacts = [
        { path: join(manifest.groupDir, 'labels_txt', window.txtName), hash: window.hashes?.txt },
        { path: join(manifest.groupDir, 'clips', window.clipName), hash: window.hashes?.clip },
        { path: join(manifest.groupDir, 'posters', window.posterName), hash: window.hashes?.poster },
      ]
      for (const artifact of artifacts) {
        const kind = await pathKind(artifact.path)
        if (kind === 'missing') continue
        // 只删除能证明属于本计划（manifest 哈希匹配）的常规文件；目标被别人改过/文件夹/无哈希时不碰它。
        if (kind !== 'file' || !artifact.hash) continue
        const actual = await sha256File(artifact.path)
        if (actual !== artifact.hash) continue
        ownedTargets.push(artifact.path)
      }
    }
    for (const target of ownedTargets) await rm(target, { force: true })
    await rm(manifest.stagingDir, { recursive: true, force: true })
    await writeRegistry(dirname(manifest.groupDir)).catch(() => undefined)
    return true
  } catch {
    return false
  }
}

async function finalizeSuccess(plan: PlanDocument, manifest: ExecutionManifest): Promise<PlanResult> {
  const windowCount = manifest.windows.length
  const outputRoot = dirname(manifest.groupDir)
  try {
    await writeRegistry(outputRoot)
  } catch (error) {
    console.warn(`[split] ${plan.planId} 数据库已提交，但 collections.txt 重建失败（不视为数据失败）：`, error)
  }
  await rm(manifest.stagingDir, { recursive: true, force: true }).catch((error: unknown) => {
    console.warn(`[split] ${plan.planId} 完成后清理 staging 失败（不影响已提交数据）：`, error)
  })
  return {
    txtCount: windowCount,
    dataPoseCount: windowCount,
    dataVideoCount: windowCount,
    outputDir: plan.outputDir,
    completedAt: new Date().toISOString(),
    groupName: manifest.groupName,
    groupDir: manifest.groupDir,
    skippedWindows: plan.append?.skippedExistingWindows,
  }
}

async function handleExecutionFailure(planId: string, error: unknown, manifest: ExecutionManifest | null): Promise<never> {
  if (error instanceof SplitPlanError && (error.code === 'RECOVERY_PENDING' || error.code === 'EXECUTION_STATE_INVALID')) {
    throw recoveryFrom(error, '执行进入阻塞状态，需启动/取消对账')
  }
  if (!manifest) throw error
  let dbState: DbState
  try {
    dbState = await inspectDb(manifest.windows.map((window) => window.txtId))
  } catch (inspectError) {
    throw recoveryFrom(inspectError, '数据库不可用，无法确认本计划是否已提交；保留阻塞状态等待对账')
  }
  if (dbState !== 'none') {
    throw recoveryError(
      dbState === 'all'
        ? '数据库已提交但后续步骤失败，未清理任何文件，保留可恢复状态等待对账'
        : '数据库仅存在本计划部分行，未清理任何文件，需人工核对（不应发生）',
    )
  }
  let cleaned = false
  try {
    cleaned = await rollbackArtifacts(manifest)
  } catch {
    cleaned = false
  }
  if (!cleaned) {
    throw recoveryError(`执行失败且无法按清单安全清理全部本计划文件，保留阻塞状态等待对账；原因：${error instanceof Error ? error.message : String(error)}`)
  }
  await removeExecutionManifest(planId).catch((removeError: unknown) => {
    console.warn(`[split] ${planId} 清理完成后移除执行清单失败：`, removeError)
  })
  throw error
}

/**
 * 执行或续跑已确认计划。正常失败在“DB 无行且按 manifest 哈希可证清理”后抛原错误（planRunner 标 failed）；
 * DB 已提交/部分行/不可判定或清理失败则抛 RECOVERY_PENDING（planRunner 保留阻塞态，启动/取消时对账）。
 */
export async function executePlan(planId: string): Promise<PlanResult> {
  const state = await readState(planId)
  const plan = await readPlan(planId)
  if (!state || !plan) throw new SplitPlanError('PLAN_NOT_FOUND', '计划不存在')
  if (state.status !== 'executing') throw new SplitPlanError('PLAN_NOT_EXECUTING', '计划不在执行状态')
  if (!plan.group || !plan.append) {
    throw new SplitPlanError('PLAN_STALE', '该计划缺少分组/追加信息（旧版计划），请重新扫描后再执行')
  }
  let manifest: ExecutionManifest | null
  try {
    manifest = await readExecutionManifest(planId)
  } catch (error) {
    throw recoveryFrom(error, '执行清单损坏，未自动清理任何文件，保留阻塞状态等待对账')
  }
  if (manifest) {
    try {
      assertManifestShape(manifest)
    } catch (error) {
      throw recoveryFrom(error, '执行清单路径/窗口名异常，未自动清理任何文件，保留阻塞状态等待对账')
    }
  }

  try {
    assertSafeOutputPath(plan.videoDir, plan.outputDir)
    if (manifest) {
      let committedRows: DbState
      try {
        committedRows = await inspectDb(manifest.windows.map((window) => window.txtId))
      } catch (error) {
        throw recoveryFrom(error, '数据库不可用，无法确认本计划是否已提交；保留阻塞状态等待对账')
      }
      if (committedRows === 'partial') {
        throw recoveryError('数据库仅存在本计划部分行，未自动清理/补写，需人工核对')
      }
      if (committedRows === 'all') {
        if (!allHashesPresent(manifest)) {
          throw recoveryError('数据库行已存在但执行清单无文件哈希，不能自动确认完成，保持阻塞')
        }
        await publishFiles(manifest, false)
        if (manifest.phase !== 'committed') {
          manifest.phase = 'committed'
          await writeExecutionManifest(manifest)
        }
        return await finalizeSuccess(plan, manifest)
      }
    }
    await assertManagedOutputRoot(plan.outputDir)
    const windows = await verifyPlanAndSource(plan)
    await verifyUsedVideos(plan, windows)
    const items = makeExecWindows(plan, windows)
    if (!manifest) {
      manifest = createFreshManifest(plan, items)
      await writeExecutionManifest(manifest)
    } else {
      assertManifestMatchesPlan(plan, manifest, items)
    }
    await assertBaseline(plan, items)
    await ensureStaged(plan, items, manifest)
    // 长时间切片后、发布前再次确认输入与基线没有被改动。
    await verifyPlanAndSource(plan)
    await verifyUsedVideos(plan, windows)
    await assertBaseline(plan, items)
    await publishFiles(manifest, true)
    const beforeCommit = await inspectDb(windows.map((window) => window.txtId))
    if (beforeCommit === 'partial') throw recoveryError('数据库仅存在本计划部分行，未自动清理/补写，需人工核对')
    if (beforeCommit === 'none') await commitPlanRows(plan, items)
    manifest.phase = 'committed'
    await writeExecutionManifest(manifest)
    return await finalizeSuccess(plan, manifest)
  } catch (error) {
    return await handleExecutionFailure(planId, error, manifest)
  }
}

/** 取消 failed 计划前对账清理：只有 DB 无行、目标哈希匹配时可删除；不清具体业务行，返回后由调用方删除计划目录。 */
export async function cleanupFailedExecution(planId: string): Promise<void> {
  let manifest: ExecutionManifest | null
  try {
    manifest = await readExecutionManifest(planId)
  } catch (error) {
    throw recoveryFrom(error, '执行清单损坏，不能安全清理；未删除任何文件')
  }
  if (!manifest) return
  try {
    assertManifestShape(manifest)
  } catch (error) {
    throw recoveryFrom(error, '执行清单路径/窗口名异常，不能安全清理；未删除任何文件')
  }
  let dbState: DbState
  try {
    dbState = await inspectDb(manifest.windows.map((window) => window.txtId))
  } catch (error) {
    throw recoveryFrom(error, '数据库不可用，不能确认清理安全；未删除任何文件')
  }
  if (dbState !== 'none') {
    throw recoveryError(
      dbState === 'all'
        ? '数据库已存在本计划全部行，不能按取消清理；计划应完成对账而不是删除'
        : '数据库仅存在本计划部分行，不能按取消清理；需人工核对',
    )
  }
  let cleaned = false
  try {
    cleaned = await rollbackArtifacts(manifest)
  } catch {
    cleaned = false
  }
  if (!cleaned) {
    throw recoveryError('无法按清单哈希安全清理本计划文件，取消被拒绝；保留现场等待人工/重启对账')
  }
  await removeExecutionManifest(planId)
}
