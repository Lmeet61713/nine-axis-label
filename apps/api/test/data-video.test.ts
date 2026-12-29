/**
 * 模块：data_video 切片表约束测试（离线数据切分第一版 · 2026-12-23）
 * 职责：验证表字段恰好为约定九列（新增 materialized）、video_id 自增、materialized 默认 true、体型/窗口秒数/起止秒数检查约束生效。
 * 边界：只写并清理本测试的临时行；不测切分/HTTP/前端。
 * 关联：prisma/schema.prisma、迁移 20261223082000_add_data_video、ADR-0009。
 */
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { disconnectDatabase, prisma } from '../src/db/prisma.ts'

const rawVideo = `data_video_schema_test_${randomUUID().slice(0, 8)}.mp4`

afterAll(async () => {
  await prisma.dataVideo.deleteMany({ where: { rawVideo } })
  await disconnectDatabase()
})

describe('data_video 切片表', () => {
  it('字段恰好为约定九列（含 materialized），video_id 自增且 materialized 默认 true', async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'data_video'
      ORDER BY ordinal_position
    `
    expect(columns.map((column) => column.column_name)).toEqual([
      'video_id',
      'raw_video',
      'start_seconds',
      'end_seconds',
      'file_path',
      'url',
      'pet_size',
      'segment_seconds',
      'materialized',
    ])

    const first = await prisma.dataVideo.create({
      data: {
        rawVideo,
        startSeconds: 0,
        endSeconds: 1,
        filePath: `test://data-video/${rawVideo}/0`,
        url: `test://data-video/${rawVideo}/0.mp4`,
        petSize: 'small',
        segmentSeconds: 1,
      },
    })
    const second = await prisma.dataVideo.create({
      data: {
        rawVideo,
        startSeconds: 1,
        endSeconds: 2,
        filePath: `test://data-video/${rawVideo}/1`,
        url: `test://data-video/${rawVideo}/1.mp4`,
        petSize: 'large',
        segmentSeconds: 1,
      },
    })
    expect(Number.isInteger(first.videoId)).toBe(true)
    expect(second.videoId).toBeGreaterThan(first.videoId)
    expect(first.materialized).toBe(true)
  })

  it('非法体型、窗口秒数与起止时间被数据库 CHECK 拒绝', async () => {
    const base = {
      rawVideo,
      startSeconds: 0,
      endSeconds: 1,
      filePath: `test://data-video/${rawVideo}/bad`,
      url: `test://data-video/${rawVideo}/bad.mp4`,
      petSize: 'small',
      segmentSeconds: 1,
    }
    await expect(prisma.dataVideo.create({ data: { ...base, petSize: 'medium' } })).rejects.toThrow()
    await expect(prisma.dataVideo.create({ data: { ...base, segmentSeconds: 11 } })).rejects.toThrow()
    await expect(prisma.dataVideo.create({ data: { ...base, endSeconds: 0 } })).rejects.toThrow()
    await expect(prisma.dataVideo.create({ data: { ...base, startSeconds: -1 } })).rejects.toThrow()
  })
})
