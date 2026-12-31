/**
 * 模块：分组与追加去重纯函数测试（CSV 切分计划 · 2026-12-29）
 * 职责：覆盖 CSV 文件名解析、视频组前缀、受管输出根校验、连续/有空洞两种去重路径与注册表重建。
 * 边界：只使用临时目录与内存数据；不访问数据库、不启动服务、不生成视频。
 * 关联：apps/api/src/split/groups.ts、apps/api/src/split/planRunner.ts。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  assertManagedOutputRoot,
  diffWindows,
  groupDirName,
  isContiguous,
  matchesGroupPrefix,
  parseSourceFilename,
  rebuildRegistryText,
  type GroupWindow,
} from '../src/split/groups.ts'
import { SplitPlanError } from '../src/split/types.ts'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-groups-'))
  roots.push(root)
  return root
}

function window(winId: number, startSec: number): GroupWindow {
  return {
    winId,
    startMs: Date.UTC(2026, 11, 28, 4, 30, startSec),
    endMs: Date.UTC(2026, 11, 28, 4, 30, startSec + 2),
    file: `win_${String(winId).padStart(6, '0')}.txt`,
  }
}

describe('parseSourceFilename', () => {
  it('解析合法文件名并带出组名与体型', () => {
    expect(parseSourceFilename('qiqi_large_20261228123022.csv')).toEqual({ name: 'qiqi_large', pet: 'qiqi', size: 'large' })
    expect(parseSourceFilename('Dog-01_small_20261228123022_c2.csv').name).toBe('Dog-01_small')
  })

  it('拒绝缺体型、怪时间、数字开头与非 csv', () => {
    for (const name of ['qiqi_20261228123022.csv', 'qiqi_large_2026122812302.csv', '2026_large_20261228123022.csv', 'qiqi_large_20261228123022.txt']) {
      expect(() => parseSourceFilename(name)).toThrow(SplitPlanError)
    }
  })
})

describe('组名前缀与组目录', () => {
  it('视频必须带同组前缀', () => {
    const group = parseSourceFilename('qiqi_large_20261228123022.csv')
    expect(matchesGroupPrefix('qiqi_large_20261228123023.mp4', group)).toBe(true)
    expect(matchesGroupPrefix('qiqi_small_20261228123023.mp4', group)).toBe(false)
  })

  it('组目录名可反解，非法目录返回 null', () => {
    expect(groupDirName('qiqi_large')).toMatchObject({ name: 'qiqi_large', size: 'large' })
    expect(groupDirName('labels_txt')).toBeNull()
  })
})

describe('diffWindows', () => {
  it('连续组内窗口：重复为连续段，前后新增都保留', () => {
    const existing = [window(0, 0), window(1, 2), window(2, 4)]
    const planned = [0, 2, 4, 6, 8].map((startSec) => ({
      startMs: Date.UTC(2026, 11, 28, 4, 30, startSec),
      endMs: Date.UTC(2026, 11, 28, 4, 30, startSec + 2),
    }))
    // 计划窗口从 -2 秒开始：前 1 个新增，中间 3 个重复，后面 1 个新增。
    const shifted = [
      { startMs: Date.UTC(2026, 11, 28, 4, 29, 58), endMs: Date.UTC(2026, 11, 28, 4, 30, 0) },
      ...planned,
    ]
    expect(isContiguous(existing)).toBe(true)
    const diff = diffWindows(shifted, existing)
    expect([...diff.skip].sort()).toEqual([1, 2, 3])
    expect(diff.newCount).toBe(3)
  })

  it('有空洞时回退逐窗判断，中间新增不会被漏掉', () => {
    const existing = [window(0, 0), window(1, 2), window(2, 10)]
    const planned = [0, 2, 4, 6, 8, 10].map((startSec) => ({
      startMs: Date.UTC(2026, 11, 28, 4, 30, startSec),
      endMs: Date.UTC(2026, 11, 28, 4, 30, startSec + 2),
    }))
    expect(isContiguous(existing)).toBe(false)
    const diff = diffWindows(planned, existing)
    expect([...diff.skip].sort()).toEqual([0, 1, 5])
    expect(diff.newCount).toBe(3)
  })

  it('空组内窗口时全部新增', () => {
    const planned = [{ startMs: 0, endMs: 2000 }]
    expect(diffWindows(planned, [])).toMatchObject({ newCount: 1 })
  })
})

describe('受管输出根与注册表', () => {
  it('空目录或不存在均通过；杂项文件被拒；组目录结构合规时通过', async () => {
    const root = await tempRoot()
    await assertManagedOutputRoot(root)
    await assertManagedOutputRoot(join(root, 'not-exist'))

    await writeFile(join(root, 'readme.txt'), 'x', 'utf8')
    await expect(assertManagedOutputRoot(root)).rejects.toMatchObject({ code: 'OUTPUT_NOT_MANAGED' })

    const clean = await tempRoot()
    await mkdir(join(clean, 'qiqi_small', 'labels_txt'), { recursive: true })
    await writeFile(join(clean, 'qiqi_small', 'labels_txt', 'win_000000.txt'), 'win_id=0\n', 'utf8')
    await writeFile(join(clean, 'collections.txt'), '# registry\n', 'utf8')
    await assertManagedOutputRoot(clean)

    await writeFile(join(clean, 'qiqi_small', 'labels_txt', 'notes.txt'), 'x', 'utf8')
    await expect(assertManagedOutputRoot(clean)).rejects.toMatchObject({ code: 'OUTPUT_NOT_MANAGED' })
  })

  it('注册表按磁盘重建并包含组行', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'qiqi_small', 'labels_txt'), { recursive: true })
    const start = Date.UTC(2026, 11, 28, 4, 30, 24)
    await writeFile(
      join(root, 'qiqi_small', 'labels_txt', 'win_000000.txt'),
      `win_id=0\nt_start=2026-12-28 12:30:24.000\nt_end=2026-12-28 12:30:26.000\n`,
      'utf8',
    )
    expect(start).toBeGreaterThan(0)
    const text = await rebuildRegistryText(root, start)
    expect(text).toContain('qiqi_small|qiqi|small|1|win_000000|2026-12-28 12:30:26.000')
  })
})

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
