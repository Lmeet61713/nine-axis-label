/**
 * 模块：CSV/视频时间解析与 CST 格式化（CSV 切分计划 · 2026-12-28）
 * 职责：识别时间列格式、把时间文本转为 Unix 毫秒、生成计划 ID 与 txt 用的 CST 时间字符串。
 * 边界：只做纯时间计算，不解析整行是否有效、不访问数据库；朴素时间按 Asia/Shanghai 固定 UTC+8 解释。
 * 关联：split/csv.ts、split/planner.ts、split/planRunner.ts。
 */
import { randomBytes } from 'node:crypto'

export const CST_OFFSET_MS = 8 * 60 * 60 * 1000

export type TimeFormatId =
  | 'compact_yy'
  | 'iso'
  | 'ymd_slash'
  | 'ddmm_slash'
  | 'ddmm_dash'
  | 'compact_yyyy'
  | 'epoch_ms'

export interface TimeFormatDetection {
  id: TimeFormatId
  label: string
  ambiguousDayMonth?: boolean
}

interface TimeFormatDefinition {
  id: TimeFormatId
  label: string
  parse: (value: string) => number | null
}

const pad2 = (value: number): string => String(value).padStart(2, '0')
const pad3 = (value: number): string => String(value).padStart(3, '0')

export function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, '').trim().toLowerCase()
}

function validParts(year: number, month: number, day: number, hour: number, minute: number, second: number): boolean {
  if (year < 1970 || year > 2100) return false
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  )
}

function fractionToMs(fraction: string | undefined): number {
  if (!fraction) return 0
  return Number(`${fraction}000`.slice(0, 3))
}

function datePartsToCstMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
): number | null {
  if (!validParts(year, month, day, hour, minute, second)) return null
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - CST_OFFSET_MS
}

/** 供文件名 14 位时间等场景复用：已经是 CST 朴素日期时间。 */
export function naiveCstMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms = 0,
): number | null {
  return datePartsToCstMs(year, month, day, hour, minute, second, ms)
}

function parseCompactYy(value: string): number | null {
  const match = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  const year = 2000 + Number(match[1])
  return datePartsToCstMs(
    year,
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    fractionToMs(match[7]),
  )
}

function parseCompactYyyy(value: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  return datePartsToCstMs(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    fractionToMs(match[7]),
  )
}

function parseIso(value: string): number | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const ms = fractionToMs(match[7])
  if (!validParts(year, month, day, hour, minute, second)) return null
  const base = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  const zone = match[8]
  if (!zone) return base - CST_OFFSET_MS
  if (zone === 'Z') return base
  const zoneMatch = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)
  if (!zoneMatch) return null
  const offsetHours = Number(zoneMatch[2])
  const offsetMinutes = Number(zoneMatch[3])
  if (offsetHours > 23 || offsetMinutes > 59) return null
  const offsetMs = (offsetHours * 60 + offsetMinutes) * 60_000 * (zoneMatch[1] === '-' ? -1 : 1)
  return base - offsetMs
}

function parseYmdSlash(value: string): number | null {
  const match = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  return datePartsToCstMs(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    fractionToMs(match[7]),
  )
}

function parseDdMmSlash(value: string): number | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  return datePartsToCstMs(
    Number(match[3]),
    Number(match[2]),
    Number(match[1]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    fractionToMs(match[7]),
  )
}

function parseDdMmDash(value: string): number | null {
  const match = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  return datePartsToCstMs(
    Number(match[3]),
    Number(match[2]),
    Number(match[1]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    fractionToMs(match[7]),
  )
}

function parseEpochMs(value: string): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? Math.trunc(number) : null
}

const FORMAT_DEFINITIONS: TimeFormatDefinition[] = [
  { id: 'compact_yy', label: 'YYMMDDHHmmss[.f]', parse: parseCompactYy },
  {
    id: 'iso',
    label: 'YYYY-MM-DD[T| ]HH:mm:ss[.f][Z|±HH:MM]',
    parse: parseIso,
  },
  { id: 'ymd_slash', label: 'YYYY/MM/DD HH:mm:ss[.f]', parse: parseYmdSlash },
  { id: 'ddmm_slash', label: 'DD/MM/YYYY HH:mm:ss[.f]', parse: parseDdMmSlash },
  { id: 'ddmm_dash', label: 'DD-MM-YYYY HH:mm:ss[.f]', parse: parseDdMmDash },
  { id: 'compact_yyyy', label: 'YYYYMMDDHHmmss[.f]', parse: parseCompactYyyy },
  { id: 'epoch_ms', label: 'Unix 毫秒（timestamp_ms/t_ms）', parse: parseEpochMs },
]

function getFormatDefinition(id: TimeFormatId): TimeFormatDefinition | undefined {
  return FORMAT_DEFINITIONS.find((definition) => definition.id === id)
}

function formatForColumn(columnName: string): TimeFormatDefinition[] {
  const normalized = normalizeHeader(columnName)
  const allowsEpoch = normalized === 'timestamp_ms' || normalized === 't_ms'
  return FORMAT_DEFINITIONS.filter((definition) => definition.id !== 'epoch_ms' || allowsEpoch)
}

/** 解析单个时间值；解析失败返回 null。 */
export function parseTimeWithFormat(value: string, format: TimeFormatId): number | null {
  const definition = getFormatDefinition(format)
  if (!definition) return null
  return definition.parse(value.trim())
}

function dateMonthAmbiguous(values: string[], separator: '/' | '-'): boolean {
  let sawDate = false
  for (const value of values) {
    if (separator === '/') {
      const match = /^(\d{2})\/(\d{2})\/(\d{4}) /.exec(value.trim())
      if (!match) return false
      sawDate = true
      if (Number(match[1]) > 12) return false
    } else {
      const match = /^(\d{2})-(\d{2})-(\d{4}) /.exec(value.trim())
      if (!match) return false
      sawDate = true
      if (Number(match[1]) > 12) return false
    }
  }
  return sawDate
}

/**
 * 自动识别一列的时间格式。要求每个值都能由同一格式解析；DD/MM 与 MM/DD 全列都成立时标记歧义。
 * epoch 毫秒仅对 timestamp_ms/t_ms 放行，避免把普通数值列误当时间。
 */
export function detectTimeFormat(values: string[], columnName: string): TimeFormatDetection | null {
  if (values.length === 0) return null
  const blank = values.find((value) => value.trim() === '')
  if (blank !== undefined) return null
  const definitions = formatForColumn(columnName)
  for (const definition of definitions) {
    const parsed = values.every((value) => {
      const trimmed = value.trim()
      return trimmed !== '' && definition.parse(trimmed) !== null
    })
    if (!parsed) continue
    if (definition.id === 'ddmm_slash' && dateMonthAmbiguous(values, '/')) {
      return { id: definition.id, label: definition.label, ambiguousDayMonth: true }
    }
    if (definition.id === 'ddmm_dash' && dateMonthAmbiguous(values, '-')) {
      return { id: definition.id, label: definition.label, ambiguousDayMonth: true }
    }
    return { id: definition.id, label: definition.label }
  }
  return null
}

/** 解析 video_starts.csv 的 start 等单值；按最精确的常见日期时间格式尝试。 */
export function parseSingleDateTime(value: string): number | null {
  const text = value.trim()
  if (!text) return null
  for (const id of ['iso', 'ymd_slash', 'ddmm_slash', 'ddmm_dash', 'compact_yyyy', 'compact_yy'] as const) {
    const definition = getFormatDefinition(id)
    if (!definition) continue
    const parsed = definition.parse(text)
    if (parsed !== null) return parsed
  }
  return null
}

/** CST 时间文本：YYYY-MM-DD HH:mm:ss(.mmm)。 */
export function formatCst(ms: number, withMs = true): string {
  const date = new Date(ms + CST_OFFSET_MS)
  const base = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(
    date.getUTCHours(),
  )}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  return withMs ? `${base}.${pad3(date.getUTCMilliseconds())}` : base
}

/** txt 的 updated 字段：CST，精确到秒。 */
export function formatCstSeconds(ms: number): string {
  return formatCst(ms, false)
}

/** 计划 ID 使用的 CST 紧凑时间。 */
export function formatCstCompact(ms: number): string {
  const date = new Date(ms + CST_OFFSET_MS)
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}${pad2(
    date.getUTCHours(),
  )}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}`
}

export function newPlanId(now = Date.now()): string {
  return `sp-${formatCstCompact(now)}-${randomBytes(4).toString('hex')}`
}
