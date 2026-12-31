/**
 * 模块：姿态窗口切片回填 CLI（CSV 切分物化 · 2026-12-30）
 * 职责：把 data_pose/data_video 中已登记但未物化（materialized=false）的窗口，按组切出实体片段 <输出根>/<组名>/clips/win_XXXXXX.mp4，
 *       全部就绪后在一个事务里把两表指向实体切片（materialized=true），使预览期只读文件、不再现场抽片。
 * 边界：一次性运维脚本；不重新扫描 CSV、不改窗口坐标、不新增/删除行；文件已存在则跳过，可重复执行；编码由 media/poseClipper.ts 的本地 ffmpeg 完成（720p·1200k·medium·无音轨）。
 * 关联：split/executor.ts（正式切分流程已内置物化）、media/poseClipper.ts、split/groups.ts（组名解析）。
 */
import { stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { disconnectDatabase, prisma } from '../db/prisma.ts'
import { cutWindowClip } from '../media/poseClipper.ts'
import { groupDirOf, parseSourceFilename } from '../split/groups.ts'

const WINDOW_NAME_RE = /win_(\d{6})$/

interface BackfillTarget {
  txtId: string
  winId: number
  videoId: number
  sourcePath: string
  startSeconds: number
  endSeconds: number
  clipPath: string
}

function readArgs(): { out: string; limit: number } {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: { out: { type: 'string' }, limit: { type: 'string' } },
  })
  const out = parsed.values.out
  if (!out) throw new Error('缺少 --out <输出根>，例如 --out model_data/output')
  const rawLimit = parsed.values.limit
  const limit = rawLimit === undefined ? 0 : Number(rawLimit)
  if (!Number.isInteger(limit) || limit < 0) throw new Error('--limit 必须是非负整数')
  return { out: resolve(out), limit }
}

/** 已物化的行直接跳过：此时 file_path 已指向切片，再按原偏移切会切错内容。 */
async function collectTargets(outRoot: string, limit: number): Promise<{ targets: BackfillTarget[]; doneCount: number }> {
  const rows = await prisma.dataPose.findMany({
    orderBy: { txtId: 'asc' },
    select: {
      txtId: true,
      sourceTable: true,
      video: {
        select: { videoId: true, filePath: true, startSeconds: true, endSeconds: true, materialized: true },
      },
    },
  })

  const targets: BackfillTarget[] = []
  let doneCount = 0
  for (const row of rows) {
    if (row.video.materialized) {
      doneCount += 1
      continue
    }
    const match = WINDOW_NAME_RE.exec(row.txtId)
    if (!match) throw new Error(`无法从 txt_id 解析窗口号：${row.txtId}`)
    const winId = Number(match[1])
    const group = parseSourceFilename(row.sourceTable)
    targets.push({
      txtId: row.txtId,
      winId,
      videoId: row.video.videoId,
      sourcePath: row.video.filePath,
      startSeconds: row.video.startSeconds,
      endSeconds: row.video.endSeconds,
      clipPath: join(groupDirOf(outRoot, group), 'clips', `win_${String(winId).padStart(6, '0')}.mp4`),
    })
  }
  return { targets: limit > 0 ? targets.slice(0, limit) : targets, doneCount }
}

async function main(): Promise<void> {
  const { out, limit } = readArgs()
  const { targets, doneCount } = await collectTargets(out, limit)
  console.log(`输出根：${out}`)
  console.log(`已物化跳过 ${doneCount} 行；本次处理 ${targets.length} 个窗口`)
  if (targets.length === 0) return

  const startedAll = Date.now()
  const processed: BackfillTarget[] = []
  let cutCount = 0
  let reusedCount = 0

  for (const [index, target] of targets.entries()) {
    const label = `[${index + 1}/${targets.length}] ${basename(target.clipPath)}`
    const existing = await stat(target.clipPath).catch(() => null)
    if (existing?.isFile() && existing.size > 0) {
      reusedCount += 1
      processed.push(target)
      console.log(`${label} 已存在，跳过切分`)
      continue
    }

    const started = Date.now()
    await cutWindowClip({
      sourcePath: target.sourcePath,
      startSeconds: target.startSeconds,
      endSeconds: target.endSeconds,
      targetPath: target.clipPath,
    })
    cutCount += 1
    processed.push(target)
    console.log(`${label} ${target.startSeconds}s–${target.endSeconds}s 完成 ${Date.now() - started}ms`)
  }

  await prisma.$transaction(
    async (tx) => {
      for (const target of processed) {
        const url = pathToFileURL(target.clipPath).href
        await tx.dataVideo.update({
          where: { videoId: target.videoId },
          data: { filePath: target.clipPath, url, materialized: true },
        })
        await tx.dataPose.update({ where: { txtId: target.txtId }, data: { videoUrl: url } })
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  )

  const elapsed = Date.now() - startedAll
  console.log(
    `完成：新切 ${cutCount} 个、复用 ${reusedCount} 个、入库 ${processed.length} 行；总耗时 ${elapsed}ms，平均 ${Math.round(elapsed / processed.length)}ms/窗口`,
  )
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => undefined)
  })
