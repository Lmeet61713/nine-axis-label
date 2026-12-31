/**
 * 模块：姿态窗口首帧海报回填脚本（姿态标注预览 · 2026-12-31）
 * 职责：为 data_video 中已物化（materialized=true）的窗口切片抽取第一帧生成 JPG（640 宽、q4），写到切片同组的 posters/win_XXXXXX.jpg，供预览页 poster 首帧占位。
 * 边界：只读 data_video 与切片 mp4，只写 posters 图片；不改表、不重切视频；可重复执行（覆盖旧图）。
 * 关联：media/posePoster.ts、routes/pose-clips.ts、web AppPoseView.vue；docs/视频切片参数取舍指南.md §7。
 */
import { spawn } from 'node:child_process'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { disconnectDatabase, prisma } from '../db/prisma.ts'
import { resolveFfmpeg } from '../media/ffmpegTools.ts'
import { posterPathForClip } from '../media/posePoster.ts'

const POSTER_SCALE = 'scale=640:-2'
const POSTER_QUALITY = '4'

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(resolveFfmpeg(), args, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8')
    })
    child.on('error', fail)
    child.on('close', (code) => {
      if (code === 0) done()
      else fail(new Error(`ffmpeg 退出码 ${code}：${stderr.trim().split('\n').slice(-2).join(' | ')}`))
    })
  })
}

async function main(): Promise<void> {
  const rows = await prisma.dataVideo.findMany({
    where: { materialized: true },
    orderBy: { videoId: 'asc' },
    select: { videoId: true, filePath: true },
  })
  console.log(`已物化窗口 ${rows.length} 个，开始生成首帧海报`)
  if (rows.length === 0) return

  let ok = 0
  let totalBytes = 0
  const failed: string[] = []

  for (const [index, row] of rows.entries()) {
    const posterPath = posterPathForClip(row.filePath)
    try {
      const clipInfo = await stat(row.filePath)
      if (!clipInfo.isFile()) throw new Error(`切片文件不存在：${row.filePath}`)
      await mkdir(dirname(posterPath), { recursive: true })
      const temp = `${posterPath}.tmp-${process.pid}-${Date.now().toString(36)}.jpg`
      try {
        await runFfmpeg([
          '-hide_banner',
          '-v',
          'error',
          '-y',
          '-i',
          row.filePath,
          '-frames:v',
          '1',
          '-vf',
          POSTER_SCALE,
          '-q:v',
          POSTER_QUALITY,
          temp,
        ])
        const info = await stat(temp)
        if (!info.isFile() || info.size === 0) throw new Error('海报输出为空')
        await rename(temp, posterPath)
        totalBytes += info.size
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      }
      ok += 1
      if ((index + 1) % 20 === 0) console.log(`  [${index + 1}/${rows.length}] ${basename(posterPath)}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failed.push(`${basename(posterPath)}: ${message}`)
      console.error(`  [${index + 1}/${rows.length}] ${basename(posterPath)} 失败：${message}`)
    }
  }

  console.log(
    `完成：成功 ${ok}/${rows.length}，合计 ${(totalBytes / 1024).toFixed(1)} KB，平均 ${ok > 0 ? Math.round(totalBytes / ok) : 0} B/张`,
  )
  if (failed.length > 0) {
    console.error(`失败 ${failed.length} 个：${failed.slice(0, 5).join('; ')}`)
    process.exitCode = 1
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => undefined)
  })
