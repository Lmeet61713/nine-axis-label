/**
 * 模块：CSV 读取与严格行校验（CSV 切分计划 · 2026-12-28）
 * 职责：识别编码/分隔符/时间列/序号列，按时间严格递增读取；校验时间、序号列和存在的九轴列；不排序、不去重、不丢行。
 * 边界：只解析 CSV 并返回行时间与轴有效性；窗口保留/剔除由 planner.ts 决定；其他可选列不做校验。
 * 关联：split/time.ts、split/types.ts、split/planner.ts。
 */
import { readFile } from 'node:fs/promises'
import { TextDecoder } from 'node:util'
import { parse } from 'csv-parse/sync'
import {
  detectTimeFormat,
  normalizeHeader,
  parseTimeWithFormat,
  type TimeFormatDetection,
} from './time.ts'
import { SplitPlanError, type CsvRow, type ParsedCsv } from './types.ts'

const TIME_ALIASES = [
  'timestamp_ms',
  't_ms',
  'sample_time',
  'timestamp_iso_cst',
  'sample_time_cst',
  'time',
  '时序',
  '时间',
  '时间戳',
  '采样时间',
]

const SEQUENCE_ALIASES = ['sample_seq', 'seq', 'sequence', '序列号', '序号']
const DELIMITER_CANDIDATES = [',', ';', '\t']
const AXIS_ALIASES: readonly (readonly string[])[] = [
  ['ax', 'acc_x'],
  ['ay', 'acc_y'],
  ['az', 'acc_z'],
  ['gx', 'gyro_x'],
  ['gy', 'gyro_y'],
  ['gz', 'gyro_z'],
  ['mx', 'mag_x'],
  ['my', 'mag_y'],
  ['mz', 'mag_z'],
]

interface DecodedCsv {
  text: string
  encoding: string
}

async function decodeCsvFile(filePath: string): Promise<DecodedCsv> {
  const buffer = await readFile(filePath)
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'UTF-8 BOM' }
  }
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(buffer), encoding: 'UTF-16LE' }
  }
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(buffer), encoding: 'UTF-16BE' }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'UTF-8' }
  } catch {
    return { text: new TextDecoder('gb18030').decode(buffer), encoding: 'GB18030' }
  }
}

function detectDelimiter(text: string): string {
  // 只在开头若干物理行上试解析；若引号跨行导致样本失败，回退逗号由整表解析给出真实错误。
  const sample = `${text.split(/\r?\n/).slice(0, 40).join('\n')}\n`
  let best: { delimiter: string; columns: number } | null = null
  for (const delimiter of DELIMITER_CANDIDATES) {
    try {
      const records = parse(sample, {
        bom: true,
        delimiter,
        skip_empty_lines: true,
        relax_column_count: false,
        relax_quotes: false,
        trim: false,
      }) as string[][]
      if (records.length === 0 || !records[0] || records[0].length === 0) continue
      if (records.some((record) => record.length !== records[0]?.length)) continue
      if (!best || (records[0]?.length ?? 0) > best.columns) {
        best = { delimiter, columns: records[0]?.length ?? 0 }
      }
    } catch {
      // 该分隔符无法形成合法 CSV，继续试下一个。
    }
  }
  return best?.delimiter ?? ','
}

function valuesOfColumn(rows: string[][], index: number): string[] {
  return rows.map((row) => row[index] ?? '')
}

function findAliasColumn(headerNormalized: string[], aliases: readonly string[]): number | null {
  for (const alias of aliases) {
    const index = headerNormalized.indexOf(alias)
    if (index >= 0) return index
  }
  return null
}

interface SelectedTimeColumn {
  index: number
  name: string
  format: TimeFormatDetection
}

function resolveTimeFormat(values: string[], columnName: string): TimeFormatDetection {
  const format = detectTimeFormat(values, columnName)
  if (!format) {
    throw new SplitPlanError('TIME_FORMAT_UNKNOWN', `时间列「${columnName}」的值无法被统一识别为有效时间`)
  }
  if (format.ambiguousDayMonth) {
    throw new SplitPlanError(
      'TIME_FORMAT_AMBIGUOUS',
      `时间列「${columnName}」的日期全部无法区分 DD/MM 与 MM/DD（${format.label}）`,
    )
  }
  return format
}

function selectTimeColumn(header: string[], rows: string[][]): SelectedTimeColumn {
  const normalized = header.map(normalizeHeader)
  const aliasIndex = findAliasColumn(normalized, TIME_ALIASES)
  if (aliasIndex !== null) {
    const values = valuesOfColumn(rows, aliasIndex)
    return { index: aliasIndex, name: header[aliasIndex] ?? '', format: resolveTimeFormat(values, header[aliasIndex] ?? '') }
  }

  const candidates: SelectedTimeColumn[] = []
  for (let index = 0; index < header.length; index += 1) {
    const name = header[index] ?? ''
    const values = valuesOfColumn(rows, index)
    const format = detectTimeFormat(values, name)
    if (format) candidates.push({ index, name, format })
  }
  if (candidates.length === 0) {
    throw new SplitPlanError('TIME_COLUMN_NOT_FOUND', '找不到可用于切窗的时间列；请确认表头或时间格式')
  }
  if (candidates.length > 1) {
    // 多列都像时间时用不同值数量消歧；若仍并列则阻断，避免猜错。
    const scored = candidates
      .map((candidate) => ({
        candidate,
        distinct: new Set(valuesOfColumn(rows, candidate.index).map((value) => value.trim())).size,
      }))
      .sort((left, right) => right.distinct - left.distinct)
    const first = scored[0]
    const second = scored[1]
    if (first && second && first.distinct !== second.distinct) {
      const chosen = first.candidate
      if (chosen.format.ambiguousDayMonth) {
        throw new SplitPlanError('TIME_FORMAT_AMBIGUOUS', `自动时间列「${chosen.name}」的日期无法区分 DD/MM 与 MM/DD`)
      }
      return chosen
    }
    throw new SplitPlanError(
      'TIME_COLUMN_AMBIGUOUS',
      `有多个时间列候选，无法自动确定：${candidates.map((candidate) => candidate.name).join('、')}`,
    )
  }
  const chosen = candidates[0]
  if (!chosen) throw new SplitPlanError('TIME_COLUMN_NOT_FOUND', '找不到可用的时间列')
  if (chosen.format.ambiguousDayMonth) {
    throw new SplitPlanError('TIME_FORMAT_AMBIGUOUS', `时间列「${chosen.name}」的日期无法区分 DD/MM 与 MM/DD`)
  }
  return chosen
}

function parseStrictInteger(value: string): number | null {
  const text = value.trim()
  if (!/^[+-]?\d+$/.test(text)) return null
  const number = Number(text)
  return Number.isSafeInteger(number) ? number : null
}

/** 解析并严格校验 CSV；任何时间/序号/结构问题抛 SplitPlanError，存在无效九轴值的行只标记供窗口剔除。 */
export async function readAndValidateCsv(filePath: string): Promise<ParsedCsv> {
  const { text, encoding } = await decodeCsvFile(filePath)
  const delimiter = detectDelimiter(text)
  let records: string[][]
  try {
    records = parse(text, {
      bom: true,
      delimiter,
      skip_empty_lines: true,
      relax_column_count: false,
      relax_quotes: false,
      trim: false,
    }) as string[][]
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new SplitPlanError('CSV_PARSE_ERROR', `CSV 结构解析失败：${message.slice(0, 300)}`)
  }
  if (records.length === 0) throw new SplitPlanError('CSV_EMPTY', 'CSV 为空')
  const rawHeader = records[0]
  if (!rawHeader || rawHeader.every((cell) => cell.trim() === '')) {
    throw new SplitPlanError('CSV_HEADER_MISSING', 'CSV 第一行不是有效表头')
  }
  const header = rawHeader.map((cell) => cell.replace(/^\uFEFF/, '').trim())
  const dataRows = records.slice(1)
  if (dataRows.length === 0) throw new SplitPlanError('CSV_NO_DATA', 'CSV 只有表头，没有数据行')
  const width = header.length
  const malformed = dataRows.findIndex((row) => row.length !== width)
  if (malformed >= 0) {
    throw new SplitPlanError('CSV_COLUMN_MISMATCH', `第 ${malformed + 1} 条数据行的列数与表头不一致`)
  }

  const timeColumn = selectTimeColumn(header, dataRows)
  const normalizedHeader = header.map(normalizeHeader)
  const sequenceIndex = findAliasColumn(normalizedHeader, SEQUENCE_ALIASES)
  const axisIndices: number[] = []
  for (const aliases of AXIS_ALIASES) {
    const index = findAliasColumn(normalizedHeader, aliases)
    if (index !== null) axisIndices.push(index)
  }

  const timeErrors: string[] = []
  const sequenceErrors: string[] = []
  let rowsWithInvalidAxes = 0
  const rows: CsvRow[] = []
  let previousTime: number | null = null
  let previousSequence: number | null = null

  for (let i = 0; i < dataRows.length; i += 1) {
    const row = dataRows[i]
    if (!row) continue
    const timeText = (row[timeColumn.index] ?? '').trim()
    const timeMs = parseTimeWithFormat(timeText, timeColumn.format.id)
    if (timeMs === null) {
      if (timeErrors.length < 10) timeErrors.push(`第 ${i} 条数据行时间无效：${timeText || '(空)'}`)
      continue
    }
    if (previousTime !== null && timeMs <= previousTime) {
      if (timeErrors.length < 10) {
        timeErrors.push(`第 ${i} 条数据行时间未严格递增（前值 ${previousTime}，当前 ${timeMs}）`)
      }
      continue
    }
    previousTime = timeMs

    if (sequenceIndex !== null) {
      const sequence = parseStrictInteger(row[sequenceIndex] ?? '')
      if (sequence === null) {
        if (sequenceErrors.length < 10) {
          sequenceErrors.push(`第 ${i} 条数据行序号无效：${(row[sequenceIndex] ?? '').trim() || '(空)'}`)
        }
        continue
      }
      if (previousSequence !== null && sequence <= previousSequence) {
        if (sequenceErrors.length < 10) {
          sequenceErrors.push(`第 ${i} 条数据行序号未严格递增（前值 ${previousSequence}，当前 ${sequence}）`)
        }
        continue
      }
      previousSequence = sequence
    }

    let axisInvalid = false
    for (const axisIndex of axisIndices) {
      const textValue = (row[axisIndex] ?? '').trim()
      if (textValue === '' || !Number.isFinite(Number(textValue))) {
        axisInvalid = true
        break
      }
    }
    if (axisInvalid) rowsWithInvalidAxes += 1
    rows.push({ index: i, timeMs, axisInvalid })
  }

  if (timeErrors.length > 0) {
    throw new SplitPlanError(
      'CSV_TIME_INVALID',
      'CSV 中存在无效或未严格递增的时间行；本版不排序、不去重、不丢行',
      timeErrors,
    )
  }
  if (sequenceErrors.length > 0) {
    throw new SplitPlanError(
      'CSV_SEQUENCE_INVALID',
      'CSV 中识别出的序号列存在无效、重复或倒序值',
      sequenceErrors,
    )
  }
  if (rows.length === 0) throw new SplitPlanError('CSV_NO_VALID_ROWS', 'CSV 没有可用的数据行')

  return {
    encoding,
    delimiter,
    header,
    rows,
    rowsRead: dataRows.length,
    rowsWithInvalidAxes,
    timeColumn: header[timeColumn.index] ?? `列 ${timeColumn.index + 1}`,
    timeFormat: timeColumn.format.label,
    sequenceColumn: sequenceIndex === null ? null : (header[sequenceIndex] ?? `列 ${sequenceIndex + 1}`),
  }
}
