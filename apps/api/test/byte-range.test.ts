/**
 * 模块：单段 Range 解析单元测试（姿态标注预览 · 2026-12-27）
 * 职责：验证 bytes=start-end / start- / -suffix、越界截断、非法多段与空文件等纯函数行为。
 * 边界：不访问数据库、文件、HTTP 服务；不测试路由状态码（由 pose-clips.test.ts 覆盖）。
 * 关联：src/media/byteRange.ts、routes/pose-clips.ts。
 */
import { describe, expect, it } from 'vitest'
import { parseByteRange } from '../src/media/byteRange.ts'

describe('parseByteRange（单段 HTTP Range）', () => {
  it('没有 Range 头返回 none', () => {
    expect(parseByteRange(undefined, 100)).toEqual({ kind: 'none' })
    expect(parseByteRange(null, 100)).toEqual({ kind: 'none' })
    expect(parseByteRange('   ', 100)).toEqual({ kind: 'none' })
  })

  it('支持 start-end、start- 与 -suffix', () => {
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ kind: 'range', start: 0, end: 9 })
    expect(parseByteRange('bytes=10-19', 100)).toEqual({ kind: 'range', start: 10, end: 19 })
    expect(parseByteRange('bytes=90-', 100)).toEqual({ kind: 'range', start: 90, end: 99 })
    expect(parseByteRange('bytes=-10', 100)).toEqual({ kind: 'range', start: 90, end: 99 })
    expect(parseByteRange('Bytes=0-0', 100)).toEqual({ kind: 'range', start: 0, end: 0 })
  })

  it('end 超过文件尾时截断；suffix 大于文件时返回全文', () => {
    expect(parseByteRange('bytes=90-999', 100)).toEqual({ kind: 'range', start: 90, end: 99 })
    expect(parseByteRange('bytes=-999', 100)).toEqual({ kind: 'range', start: 0, end: 99 })
  })

  it('非法、多段、越界与非 bytes 单位返回 invalid', () => {
    for (const header of [
      'items=0-9',
      'bytes=',
      'bytes=-',
      'bytes=abc',
      'bytes=5-4',
      'bytes=100-',
      'bytes=100-120',
      'bytes=-0',
      'bytes=0-1,4-5',
      'bytes=0-1, 4-5',
      'bytes=1.5-2',
      'bytes=999999999999999999999999-',
    ]) {
      expect(parseByteRange(header, 100), header).toEqual({ kind: 'invalid' })
    }
  })

  it('空文件不接受任何 Range，也不受非法 size 影响', () => {
    expect(parseByteRange('bytes=0-', 0)).toEqual({ kind: 'invalid' })
    expect(parseByteRange('bytes=0-', -1)).toEqual({ kind: 'invalid' })
  })
})
