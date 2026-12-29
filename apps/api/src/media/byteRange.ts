/**
 * 模块：单段 HTTP Range 解析（姿态标注预览 · 2026-12-27）
 * 职责：把视频请求的 Range 头解析为文件闭区间 [start, end]；只支持单段 bytes 范围，供媒体路由返回 206/416。
 * 边界：纯函数，不读写文件/数据库、不发送响应；多段 Range 视为不支持并返回 invalid。
 * 关联：routes/pose-clips.ts；HTTP RFC 9110 Range/Content-Range 语义。
 */

export type ByteRangeParseResult =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'range'; start: number; end: number }

function toSafeNonNegativeInteger(text: string): number | null {
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * 解析 `Range: bytes=...`。size 为文件字节数；返回闭区间（含 end），end 会被文件大小截断。
 * - 无 Range 头 → none（调用方返回 200 全文）。
 * - `bytes=start-end` / `bytes=start-` / `bytes=-suffix` → range。
 * - 非法、越界、多段、非 bytes 单位 → invalid（调用方返回 416）。
 */
export function parseByteRange(rangeHeader: string | undefined | null, size: number): ByteRangeParseResult {
  if (rangeHeader === undefined || rangeHeader === null || rangeHeader.trim() === '') return { kind: 'none' }
  if (!Number.isSafeInteger(size) || size <= 0) return { kind: 'invalid' }
  const header = rangeHeader.trim()
  const match = /^bytes\s*=\s*(.+)$/i.exec(header)
  if (!match) return { kind: 'invalid' }
  const spec = match[1]!.trim()
  if (spec.includes(',')) return { kind: 'invalid' }

  const explicit = /^(\d+)-(\d*)$/.exec(spec)
  if (explicit) {
    const start = toSafeNonNegativeInteger(explicit[1]!)
    if (start === null || start >= size) return { kind: 'invalid' }
    if (explicit[2] === '') return { kind: 'range', start, end: size - 1 }
    const rawEnd = toSafeNonNegativeInteger(explicit[2]!)
    if (rawEnd === null || rawEnd < start) return { kind: 'invalid' }
    return { kind: 'range', start, end: Math.min(rawEnd, size - 1) }
  }

  const suffix = /^-(\d+)$/.exec(spec)
  if (suffix) {
    const suffixLength = toSafeNonNegativeInteger(suffix[1]!)
    if (suffixLength === null || suffixLength === 0) return { kind: 'invalid' }
    return { kind: 'range', start: Math.max(0, size - suffixLength), end: size - 1 }
  }

  return { kind: 'invalid' }
}
