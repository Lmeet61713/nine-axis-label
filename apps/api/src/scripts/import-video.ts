/**
 * 模块：离线 MP4 切分与本地存储 CLI（离线数据切分第一版 · 2026-12-23）
 * 职责：解析 --file / --out / --seconds / --size / --operator / --url-prefix / --timestamp，调用 splitVideoFile 逐段切分并写入 data_video；打印进度与片段摘要。
 * 边界：本机运维/超管手工工具，不是 HTTP 上传入口；不做前端页、任务表或版本管理；依赖本机 PostgreSQL、ffmpeg、ffprobe；输出目录由用户选择。
 * 关联：apps/api/src/media/videoSplit.ts、prisma data_video 表；使用说明见 apps/api/README.md。
 */
import { parseArgs } from 'node:util'
import { disconnectDatabase } from '../db/prisma.ts'
import { splitVideoFile, VideoSplitError, type PetSize } from '../media/videoSplit.ts'

const USAGE = `
用法：
  pnpm --filter @nine-axis-label/api video:split -- --file <原MP4> --out <切片存储文件夹> --seconds <1-10> --size <small|large> [选项]

必填：
  --file <路径>       源 MP4；默认从文件名提取 14 位年月日时分秒作为切片时间戳
  --out <文件夹>      切片存储目录（可自定义；不存在会自动创建）
  --seconds <1-10>    每段秒数（整数）
  --size <small|large> 宠物体型；同时作为文件名前缀 small_ / large_

可选：
  --operator <账号>   超管用户名，默认 superadmin；必须是 active 且 can_import_split=true
  --url-prefix <前缀> 写入 data.video_url 的 URL 前缀；省略时写 file:// 本地 URL
  --timestamp <14位>  手动指定源视频时间戳（YYYYMMDDHHmmss）；省略时从文件名取，取不到再用文件修改时间
  -h, --help          显示本帮助

命名示例（源文件 DJI_20261201135614_0055_D.MP4）：
  small_<hash12>_20261201135614_0001.mp4、0002.mp4 …（逐个视频独立从 0001 递增）
`.trim()

interface CliArgs {
  file: string
  out: string
  seconds: number
  petSize: PetSize
  operator?: string
  urlPrefix?: string
  timestamp?: string
}

function parseCli(argv: string[]): CliArgs | null {
  const parsed = parseArgs({
    args: argv,
    options: {
      file: { type: 'string' },
      out: { type: 'string' },
      seconds: { type: 'string' },
      size: { type: 'string' },
      operator: { type: 'string' },
      'url-prefix': { type: 'string' },
      timestamp: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
    strict: true,
  })
  if (parsed.values.help) return null
  const missing = ['file', 'out', 'seconds', 'size'].filter((key) => (parsed.values as Record<string, unknown>)[key] === undefined)
  if (missing.length > 0) throw new VideoSplitError('MISSING_ARGS', `缺少参数：${missing.map((key) => `--${key}`).join('、')}`)
  const seconds = Number(parsed.values.seconds)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10) {
    throw new VideoSplitError('INVALID_SECONDS', '--seconds 必须是 1 到 10 的整数')
  }
  const size = parsed.values.size
  if (size !== 'small' && size !== 'large') throw new VideoSplitError('INVALID_PET_SIZE', '--size 只能是 small 或 large')
  return {
    file: String(parsed.values.file),
    out: String(parsed.values.out),
    seconds,
    petSize: size,
    operator: parsed.values.operator ? String(parsed.values.operator) : undefined,
    urlPrefix: parsed.values['url-prefix'] ? String(parsed.values['url-prefix']) : undefined,
    timestamp: parsed.values.timestamp ? String(parsed.values.timestamp) : undefined,
  }
}

async function main(): Promise<void> {
  let args: CliArgs | null
  try {
    args = parseCli(process.argv.slice(2))
  } catch (error) {
    if (error instanceof VideoSplitError) {
      console.error(error.message)
      console.error('')
    } else {
      console.error(error instanceof Error ? error.message : String(error))
    }
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (!args) {
    console.log(USAGE)
    return
  }

  console.log(`操作者：${args.operator ?? 'superadmin'}（校验 can_import_split）`)
  console.log(`读取视频：${args.file}`)
  console.log(`输出目录：${args.out}`)
  console.log(`切分参数：${args.seconds} 秒/段，体型 ${args.petSize}`)
  console.log('开始切分（ffmpeg 转码，过程中需要一点时间）…')
  const startedAt = Date.now()
  const result = await splitVideoFile({
    inputFile: args.file,
    outputDir: args.out,
    seconds: args.seconds,
    petSize: args.petSize,
    operatorUsername: args.operator,
    urlPrefix: args.urlPrefix,
    timestamp: args.timestamp,
    onProgress: ({ completed, total, currentFile }) => {
      console.log(`  [${completed}/${total}] ${currentFile}`)
    },
  })
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log('')
  console.log(`切分完成：${result.totalClips} 段，耗时 ${elapsed}s；源视频 ${result.durationSeconds.toFixed(2)}s / ${result.petSize} / ${result.seconds}s 每段`)
  console.log(`源哈希：${result.sourceHash}（文件名取前 12 位 ${result.shortHash}）`)
  console.log(`时间戳：${result.timestamp}（来源：${result.timestampSource}）`)
  console.log(`data_video 表已写入 ${result.totalClips} 行；url 以「${args.urlPrefix ?? 'file:// 本地 URL'}」为准。`)
  console.log('切片清单：')
  for (const clip of result.clips) {
    console.log(`  #${clip.sequence}  ${clip.startSeconds}-${clip.endSeconds}s  ${clip.url}`)
  }
}

main()
  .catch((error: unknown) => {
    if (error instanceof VideoSplitError) console.error(`失败 [${error.code}]：${error.message}`)
    else console.error(error instanceof Error ? error.stack ?? error.message : String(error))
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => undefined)
  })
