/**
 * 模块：姿态预览切分方案纯函数测试（姿态标注预览 · 2026-12-27）
 * 职责：验证方案 key、按秒数/体型排序、默认 2 秒/小体型优先、查询参数成对校验。
 * 边界：不访问数据库/文件/HTTP；真实接口返回由 pose-clips.test.ts 覆盖。
 * 关联：src/media/poseGroups.ts、routes/pose-clips.ts。
 */
import { describe, expect, it } from 'vitest'
import {
  comparePoseGroups,
  makePoseGroupKey,
  parsePoseGroupFilter,
  selectDefaultPoseGroup,
  type PoseGroup,
} from '../src/media/poseGroups.ts'

const group = (segmentSeconds: number, petSize: 'small' | 'large', clipCount = 1): PoseGroup => ({
  key: makePoseGroupKey(segmentSeconds, petSize),
  segmentSeconds,
  petSize,
  clipCount,
})

describe('姿态切分方案分组纯函数', () => {
  it('key 与排序：秒数升序，同秒数 small 在前', () => {
    expect(makePoseGroupKey(2, 'small')).toBe('2:small')
    const groups = [group(5, 'small'), group(3, 'large'), group(2, 'small'), group(2, 'large'), group(3, 'small')]
    expect(groups.sort(comparePoseGroups).map((item) => item.key)).toEqual([
      '2:small',
      '2:large',
      '3:small',
      '3:large',
      '5:small',
    ])
  })

  it('默认优先 2 秒/小体型；没有则取第一组；空列表返回 null', () => {
    expect(selectDefaultPoseGroup([])).toBeNull()
    expect(selectDefaultPoseGroup([group(1, 'small'), group(2, 'small'), group(3, 'large')])?.key).toBe('2:small')
    expect(selectDefaultPoseGroup([group(2, 'large'), group(3, 'large')])?.key).toBe('2:large')
    expect(selectDefaultPoseGroup([group(5, 'small'), group(3, 'large')])?.key).toBe('3:large')
  })

  it('查询参数：都不传合法；只传一个、类型不对、越界或体型非法均拒绝', () => {
    expect(parsePoseGroupFilter(undefined, undefined)).toEqual({ ok: true, filter: null })
    expect(parsePoseGroupFilter('2', 'small')).toEqual({ ok: true, filter: { segmentSeconds: 2, petSize: 'small' } })
    expect(parsePoseGroupFilter(' 05 ', 'large')).toEqual({ ok: true, filter: { segmentSeconds: 5, petSize: 'large' } })

    const invalidCases: Array<[unknown, unknown]> = [
      ['2', undefined],
      [undefined, 'small'],
      ['0', 'small'],
      ['11', 'small'],
      ['2.5', 'small'],
      ['abc', 'small'],
      ['2', 'medium'],
      [['2', '3'], 'small'],
      [2, 'small'],
      ['', 'small'],
    ]
    for (const [seconds, petSize] of invalidCases) {
      expect(parsePoseGroupFilter(seconds, petSize).ok, `${String(seconds)} / ${String(petSize)}`).toBe(false)
    }
  })
})
