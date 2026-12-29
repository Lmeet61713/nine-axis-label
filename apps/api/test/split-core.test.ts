/**
 * 模块：CSV 解析与 2 秒窗口规划测试（CSV 切分计划 · 2026-12-28）
 * 职责：验证两张模拟表格式、严格行校验、59/61/121 行窗口、缺行不移位、无效行整窗剔除、时间/序号倒序阻断。
 * 边界：纯解析/规划测试，不写数据库、不生成视频、不访问 HTTP；临时 CSV 在测试后清理。
 * 关联：src/split/csv.ts、src/split/planner.ts、src/split/time.ts。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readAndValidateCsv } from '../src/split/csv.ts'
import { buildWindowPlan } from '../src/split/planner.ts'
import { formatCst } from '../src/split/time.ts'
import { CST_OFFSET_MS } from '../src/split/time.ts'
import { SplitPlanError, type VideoInfo } from '../src/split/types.ts'

const PLAN_ID = 'sp-20261228154500-abcdef12'
const BASE_MS = Date.UTC(2026, 11, 28, 12, 30, 22) - CST_OFFSET_MS
const AXES = ['ax', 'ay', 'az', 'gx', 'gy', 'gz', 'mx', 'my', 'mz']

let tempRoot = ''

async function tempCsv(name: string, text: string, bom = false): Promise<string> {
  if (!tempRoot) tempRoot = await mkdtemp(join(tmpdir(), 'nine-axis-split-core-'))
  const path = join(tempRoot, name)
  await writeFile(path, `${bom ? '\uFEFF' : ''}${text}`, 'utf8')
  return path
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/** 第一张模拟表的紧凑格式：YYMMDDHHmmss.ss（只保留到百分秒）。 */
function compactHundredths(ms: number): string {
  const date = new Date(ms + CST_OFFSET_MS)
  const hundredths = pad(Math.floor(date.getUTCMilliseconds() / 10))
  return `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}.${hundredths}`
}

/** 第二张模拟表的 dd/MM/yyyy 格式。 */
function ddMmYyyy(ms: number): string {
  const date = new Date(ms + CST_OFFSET_MS)
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`
}

function sampleVideo(startMs: number, durationMs: number, name = 'TEST_20261228123022.mp4'): VideoInfo {
  return {
    name,
    path: `D:\\fixture\\${name}`,
    size: 1,
    mtimeMs: 1,
    durationMs,
    startMs,
    endMs: startMs + durationMs,
    startSource: 'filename',
    creationMs: null,
    warnings: [],
    usable: true,
    error: null,
  }
}

function firstMockCsv(): string {
  const lines = ['序列号,时序']
  for (let index = 0; index < 1800; index += 1) {
    const timeMs = BASE_MS + Math.round(index * (1000 / 60) / 10) * 10
    lines.push(`${index},${compactHundredths(timeMs)}`)
  }
  return `${lines.join('\n')}\n`
}

function secondMockCsv(): string {
  const header = [
    'id',
    'device_id',
    'imei',
    'sample_time',
    ...AXES,
    'svm',
    'gyro_mag',
    'classified_state',
    'activity_id',
    'created_at',
    'source_protocol',
  ]
  const lines = [header.join(',')]
  for (let index = 0; index < 1800; index += 1) {
    const timeMs = BASE_MS + Math.round(index * (1000 / 60))
    const row = [
      String(10000001 + index),
      '2192',
      '868264078432351',
      ddMmYyyy(timeMs),
      ...AXES.map((_, axisIndex) => String(1000 + axisIndex + index)),
      '4185.327466',
      '2004.699978',
      '',
      '',
      '28/12/2026 12:33:22',
      '240',
    ]
    lines.push(row.join(','))
  }
  return `${lines.join('\n')}\n`
}

function isoCsv(countsPerSecond: number[], options: { invalidAxisAtSecond?: number; dropSequence?: number } = {}): string {
  const header = ['sample_seq', 'time', ...AXES]
  const lines = [header.join(',')]
  let sequence = 0
  for (let second = 0; second < countsPerSecond.length; second += 1) {
    const count = countsPerSecond[second] ?? 0
    for (let indexInSecond = 0; indexInSecond < count; indexInSecond += 1) {
      const timeMs = BASE_MS + second * 1000 + Math.floor((indexInSecond * (count === 61 ? 999 : 999)) / Math.max(1, count - 1))
      const isInvalidAxis = options.invalidAxisAtSecond === second && indexInSecond === Math.floor(count / 2)
      if (options.dropSequence !== undefined && sequence === options.dropSequence) {
        sequence += 1
        continue
      }
      const row = [
        String(sequence),
        formatCst(timeMs),
        ...AXES.map((_, axisIndex) => (isInvalidAxis && axisIndex === 0 ? 'not-a-number' : String(1000 + axisIndex))),
      ]
      lines.push(row.join(','))
      sequence += 1
    }
  }
  return `${lines.join('\n')}\n`
}

afterAll(async () => {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

describe('CSV 解析与窗口规划', () => {
  it('第一张模拟表格式：30 秒→15 个 2 秒窗、每窗 120 行、quality=ok', async () => {
    const path = await tempCsv('first.csv', firstMockCsv(), true)
    const csv = await readAndValidateCsv(path)
    expect(csv.timeColumn).toBe('时序')
    expect(csv.timeFormat).toBe('YYMMDDHHmmss[.f]')
    expect(csv.sequenceColumn).toBe('序列号')
    expect(csv.rowsRead).toBe(1800)
    expect(csv.rowsWithInvalidAxes).toBe(0)
    const planned = buildWindowPlan(PLAN_ID, csv.rows, [sampleVideo(BASE_MS, 30_000)])
    expect(planned.windows).toHaveLength(15)
    expect(planned.windows.every((window) => window.nRows === 120)).toBe(true)
    expect(planned.windows.every((window) => window.quality === 'ok')).toBe(true)
    expect(planned.windows[0]).toMatchObject({ winId: 0, rowStart: 0, rowEnd: 119, startMs: BASE_MS })
    expect(planned.windows[14]).toMatchObject({
      winId: 14,
      rowStart: 1680,
      rowEnd: 1799,
      startMs: BASE_MS + 28_000,
      endMs: BASE_MS + 30_000,
    })
    expect(planned.counts).toMatchObject({ candidateWindows: 15, keptWindows: 15, rejectedLt100: 0 })
    expect(planned.warnings).toEqual([])
  })

  it('第二张模拟表格式：自动识别 sample_time/dd-MM-yyyy 并正常保留空的可选列', async () => {
    const path = await tempCsv('second.csv', secondMockCsv())
    const csv = await readAndValidateCsv(path)
    expect(csv.timeColumn).toBe('sample_time')
    expect(csv.timeFormat).toBe('DD/MM/YYYY HH:mm:ss[.f]')
    expect(csv.sequenceColumn).toBeNull()
    expect(csv.rowsRead).toBe(1800)
    expect(csv.rowsWithInvalidAxes).toBe(0)
    const planned = buildWindowPlan(PLAN_ID, csv.rows, [sampleVideo(BASE_MS, 30_000)])
    expect(planned.windows).toHaveLength(15)
    expect(planned.windows.every((window) => window.nRows === 120)).toBe(true)
    expect(planned.windows[0]?.rowStart).toBe(0)
    expect(planned.windows[14]?.rowEnd).toBe(1799)
  })

  it('每秒 61/60 点形成 121 行窗口，后续窗口仍按自己的 2 秒锚点保留 120 行', async () => {
    const path = await tempCsv('extra.csv', isoCsv([61, 60, 60, 60, 60]))
    const csv = await readAndValidateCsv(path)
    const planned = buildWindowPlan(PLAN_ID, csv.rows, [sampleVideo(BASE_MS, 5000)])
    expect(planned.windows).toHaveLength(2)
    expect(planned.windows[0]).toMatchObject({ startMs: BASE_MS, rowStart: 0, rowEnd: 120, nRows: 121, quality: 'ok' })
    expect(planned.windows[1]).toMatchObject({
      startMs: BASE_MS + 2000,
      rowStart: 121,
      rowEnd: 240,
      nRows: 120,
      quality: 'ok',
    })
    expect(planned.counts).toMatchObject({ keptWindows: 2, rejectedLt100: 1 })
  })

  it('内部缺 1 行不移动后续窗口：首窗 119 行、第二窗仍从自己的时间锚点开始', async () => {
    const path = await tempCsv('missing.csv', isoCsv([60, 60, 60, 60], { dropSequence: 50 }))
    const csv = await readAndValidateCsv(path)
    const planned = buildWindowPlan(PLAN_ID, csv.rows, [sampleVideo(BASE_MS, 4000)])
    expect(planned.windows).toHaveLength(2)
    expect(planned.windows[0]).toMatchObject({ startMs: BASE_MS, nRows: 119, rowStart: 0, rowEnd: 118 })
    expect(planned.windows[1]).toMatchObject({ startMs: BASE_MS + 2000, nRows: 120, rowStart: 119, rowEnd: 238 })
  })

  it('窗口内存在无效九轴值：只剔除该窗口，其他窗口不受影响', async () => {
    const path = await tempCsv('invalid-axis.csv', isoCsv([60, 60, 60, 60], { invalidAxisAtSecond: 2 }))
    const csv = await readAndValidateCsv(path)
    expect(csv.rowsWithInvalidAxes).toBe(1)
    const planned = buildWindowPlan(PLAN_ID, csv.rows, [sampleVideo(BASE_MS, 4000)])
    expect(planned.windows).toHaveLength(1)
    expect(planned.windows[0]?.startMs).toBe(BASE_MS)
    expect(planned.counts).toMatchObject({ keptWindows: 1, rejectedInvalidRows: 1 })
  })

  it('时间或序号倒序/重复整份阻断，不排序、不静默丢行', async () => {
    const badTime = isoCsv([60, 60]).split('\n')
    const rows = badTime.filter((line) => line.length > 0)
    const firstData = rows[1] ?? ''
    rows[2] = firstData
    const timePath = await tempCsv('bad-time.csv', `${rows.join('\n')}\n`)
    await expect(readAndValidateCsv(timePath)).rejects.toMatchObject({ code: 'CSV_TIME_INVALID' })

    const badSequence = isoCsv([60, 60]).split('\n')
    const seqRows = badSequence.filter((line) => line.length > 0)
    const seqData = seqRows[1] ?? ''
    seqRows[2] = seqData
    const sequencePath = await tempCsv('bad-sequence.csv', `${seqRows.join('\n')}\n`)
    await expect(readAndValidateCsv(sequencePath)).rejects.toBeInstanceOf(SplitPlanError)
  })
})
