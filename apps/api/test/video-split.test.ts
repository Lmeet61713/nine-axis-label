/**
 * 模块：离线 MP4 切片与本地落盘测试（离线数据切分第一版 · 2026-12-23）
 * 职责：覆盖源时间戳/命名规则、超管权限拒绝、真实 ffmpeg 小视频切分、文件落盘、data_video 表字段、重复切分拒绝。
 * 边界：使用本机 ffmpeg/ffprobe 生成临时小视频与临时输出目录，结束后清理 data_video 与临时文件；不测试 HTTP/前端。
 * 关联：apps/api/src/media/videoSplit.ts、apps/api/src/scripts/import-video.ts。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { seedDevAccounts } from '../src/auth/seed-dev-accounts.ts'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'
import { resolveFfmpeg, resolveFfprobe } from '../src/media/ffmpegTools.ts'
import {
  buildClipName,
  extractSourceTimestamp,
  resolveSourceTimestamp,
  splitVideoFile,
  type VideoSplitProgress,
} from '../src/media/videoSplit.ts'

let tempRoot = ''
let inputFile = ''
const createdFilePaths: string[] = []

function run(command: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
  return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

beforeAll(async () => {
  await seedDevAccounts()
  tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-video-split-'))
  inputFile = join(tempRoot, 'DJI_20260102030405_demo.mp4')
  const generated = run(resolveFfmpeg(), [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=160x120:rate=10',
    '-t',
    '2.3',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    inputFile,
  ])
  if (generated.status !== 0) throw new Error(`test fixture ffmpeg failed: ${generated.stderr}`)
})

afterAll(async () => {
  if (createdFilePaths.length > 0) await prisma.dataVideo.deleteMany({ where: { filePath: { in: createdFilePaths } } })
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
  await disconnectDatabase()
})

describe('离线 MP4 切分与本地存储', () => {
  it('源视频时间戳、命名与回退规则正确', () => {
    expect(extractSourceTimestamp('DJI_20261201135614_0055_D.MP4')).toBe('20261201135614')
    expect(extractSourceTimestamp('DJI_20261201135824_0056_D.MP4')).toBe('20261201135824')
    expect(extractSourceTimestamp('clip_20261301999999_bad.mp4')).toBeNull()
    expect(buildClipName('small', 'a1b2c3d4e5f6', '20261201135614', 1)).toBe('small_a1b2c3d4e5f6_20261201135614_0001.mp4')
    expect(buildClipName('large', 'a1b2c3d4e5f6', '20261201135614', 12)).toBe('large_a1b2c3d4e5f6_20261201135614_0012.mp4')
    // 源文件名没有时间戳时，回退到文件修改时间（上海时区，UTC 06:15:04 -> 14:15:04）
    expect(resolveSourceTimestamp('no_timestamp.mp4', new Date('2026-12-23T06:15:04.000Z'))).toEqual({
      timestamp: '20261223141504',
      source: 'mtime',
    })
  })

  it('非超管操作者被拒绝，不能执行切分', async () => {
    await expect(
      splitVideoFile({
        inputFile,
        outputDir: join(tempRoot, 'forbidden-out'),
        seconds: 1,
        petSize: 'small',
        operatorUsername: 'annotator',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('真实小视频按 1 秒切分：文件名/序号/文件/data 行/重复拒绝', async () => {
    const outputDir = join(tempRoot, 'slices')
    const progress: VideoSplitProgress[] = []
    const result = await splitVideoFile({
      inputFile,
      outputDir,
      seconds: 1,
      petSize: 'small',
      operatorUsername: 'superadmin',
      onProgress: (item) => progress.push(item),
    })
    expect(result.timestamp).toBe('20260102030405')
    expect(result.timestampSource).toBe('filename')
    createdFilePaths.push(...result.clips.map((clip) => clip.path))
    expect(result.totalClips).toBe(Math.ceil(result.durationSeconds / 1))
    expect(result.clips.map((clip) => clip.sequence)).toEqual(Array.from({ length: result.totalClips }, (_, index) => index + 1))
    expect(progress.at(-1)).toMatchObject({ completed: result.totalClips, total: result.totalClips })

    for (const clip of result.clips) {
      expect(clip.filename).toBe(buildClipName('small', result.shortHash, result.timestamp, clip.sequence))
      expect(clip.path).toBe(join(outputDir, clip.filename))
      expect(existsSync(clip.path)).toBe(true)
      expect(clip.url).toBe(pathToFileURL(clip.path).href)
      expect(clip.endSeconds).toBeGreaterThan(clip.startSeconds)
      const probed = run(resolveFfprobe(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', clip.path])
      expect(probed.status).toBe(0)
      const seconds = Number(probed.stdout.trim())
      expect(seconds).toBeGreaterThan(clip.endSeconds - clip.startSeconds - 0.15)
      expect(seconds).toBeLessThan(clip.endSeconds - clip.startSeconds + 0.15)
      if (clip.sequence < result.totalClips) {
        expect(clip.endSeconds).toBe(result.clips[clip.sequence]?.startSeconds)
      }
    }

    const rows = await prisma.dataVideo.findMany({
      where: { filePath: { in: result.clips.map((clip) => clip.path) } },
      orderBy: { videoId: 'asc' },
    })
    expect(rows).toHaveLength(result.totalClips)
    for (const clip of result.clips) {
      const row = rows.find((item) => item.filePath === clip.path)
      expect(row).toBeDefined()
      expect(row?.rawVideo).toBe(basename(inputFile))
      expect(row?.startSeconds).toBe(clip.startSeconds)
      expect(row?.endSeconds).toBe(clip.endSeconds)
      expect(row?.url).toBe(clip.url)
      expect(row?.petSize).toBe('small')
      expect(row?.segmentSeconds).toBe(1)
    }

    await expect(
      splitVideoFile({ inputFile, outputDir, seconds: 1, petSize: 'small', operatorUsername: 'superadmin' }),
    ).rejects.toMatchObject({ code: 'ALREADY_SPLIT' })
  })
})
