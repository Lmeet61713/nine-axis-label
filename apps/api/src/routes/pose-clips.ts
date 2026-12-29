/**
 * 模块：姿态标注实验切片预览路由（姿态标注预览 · 2026-12-27）
 * 职责：GET /api/pose/clips 按 data_video 的 (segmentSeconds, petSize) 分组返回实验切片与播放地址；GET /api/pose/clips/:videoId/video 提供带 Range 的视频流；输出 pose trace 结构化日志（DB/stat 耗时、Range、无服务端缓存）。
 * 边界：只读 data_video 中 materialized=true 的实体切片与本地文件，不写 data_pose/annotation_result，不改 schema；仅要求 active 登录态，三角色权限一致；不按 canLabel 拦截；不做正式任务分配与 segmentSeconds 分配校验。
 * 关联：media/poseGroups.ts、media/byteRange.ts、web AppPoseView.vue；ADR-0014；data->data_video 与 CSV/切分流程留待后续阶段。
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { requireSessionUser } from '../auth/require-user.ts'
import { prisma } from '../db/prisma.ts'
import { parseByteRange } from '../media/byteRange.ts'
import {
  comparePoseGroups,
  makePoseGroupKey,
  parsePoseGroupFilter,
  selectDefaultPoseGroup,
  type PoseGroup,
  type PosePetSize,
} from '../media/poseGroups.ts'

const VIDEO_MIME = 'video/mp4'

function roundMs(value: number): number {
  return Math.round(value * 100) / 100
}

/** 轻量观测：每次姿态请求记录 DB/stat 耗时与 Range；服务端没有缓存层，cacheHit 恒为 none。 */
function tracePose(request: FastifyRequest, payload: Record<string, unknown>): void {
  request.log.info({ poseTrace: payload }, 'pose trace')
}

function mediaNotFound(reply: FastifyReply) {
  return reply.code(404).send({ error: 'MEDIA_NOT_FOUND', message: '该切片视频不存在或文件已缺失' })
}

function asPetSize(value: string): PosePetSize | null {
  return value === 'small' || value === 'large' ? value : null
}

export async function poseClipRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/pose/clips', async (request, reply) => {
    if (!(await requireSessionUser(request, reply))) return
    const query = request.query as Record<string, unknown>
    const parsed = parsePoseGroupFilter(query.segmentSeconds, query.petSize)
    if (!parsed.ok) {
      return reply.code(400).send({ error: 'INVALID_GROUP_FILTER', message: parsed.message })
    }

    const groupsStarted = performance.now()
    const aggregated = await prisma.dataVideo.groupBy({
      by: ['segmentSeconds', 'petSize'],
      where: { materialized: true },
      _count: { _all: true },
    })
    const groupsDbMs = roundMs(performance.now() - groupsStarted)
    const groups: PoseGroup[] = []
    for (const row of aggregated) {
      const petSize = asPetSize(row.petSize)
      if (!petSize) continue
      groups.push({
        key: makePoseGroupKey(row.segmentSeconds, petSize),
        segmentSeconds: row.segmentSeconds,
        petSize,
        clipCount: row._count._all,
      })
    }
    groups.sort(comparePoseGroups)

    const filter = parsed.filter
    const selected = filter
      ? groups.find(
          (group) => group.segmentSeconds === filter.segmentSeconds && group.petSize === filter.petSize,
        )
      : selectDefaultPoseGroup(groups)

    if (filter && !selected) {
      tracePose(request, {
        kind: 'list',
        result: 'group_not_found',
        filter,
        groupsDbMs,
        serverCache: 'none',
        source: 'postgresql',
      })
      return reply.code(404).send({
        error: 'POSE_CLIP_GROUP_NOT_FOUND',
        message: '请求的切分方案不存在或没有切片',
      })
    }
    if (!selected) {
      tracePose(request, {
        kind: 'list',
        result: 'empty',
        filter,
        groupsCount: 0,
        itemsCount: 0,
        groupsDbMs,
        itemsDbMs: 0,
        serverCache: 'none',
        source: 'postgresql',
      })
      return { groups, selected: null, total: 0, items: [] }
    }

    const itemsStarted = performance.now()
    const rows = await prisma.dataVideo.findMany({
      where: { materialized: true, segmentSeconds: selected.segmentSeconds, petSize: selected.petSize },
      orderBy: { videoId: 'asc' },
      select: {
        videoId: true,
        rawVideo: true,
        startSeconds: true,
        endSeconds: true,
        segmentSeconds: true,
        petSize: true,
      },
    })
    const itemsDbMs = roundMs(performance.now() - itemsStarted)
    const items = rows.map((row) => ({
      videoId: row.videoId,
      rawVideo: row.rawVideo,
      startSeconds: row.startSeconds,
      endSeconds: row.endSeconds,
      segmentSeconds: row.segmentSeconds,
      petSize: row.petSize,
      playUrl: `/api/pose/clips/${row.videoId}/video`,
    }))
    tracePose(request, {
      kind: 'list',
      result: 'ok',
      selected: selected.key,
      filter,
      groupsCount: groups.length,
      itemsCount: items.length,
      groupsDbMs,
      itemsDbMs,
      serverCache: 'none',
      source: 'postgresql',
    })
    return { groups, selected, total: items.length, items }
  })

  app.get('/api/pose/clips/:videoId/video', async (request, reply) => {
    if (!(await requireSessionUser(request, reply))) return
    const rawVideoId = (request.params as { videoId?: string }).videoId ?? ''
    if (!/^[1-9]\d*$/.test(rawVideoId)) {
      return reply.code(400).send({ error: 'INVALID_VIDEO_ID', message: '视频编号不合法' })
    }
    const videoId = Number(rawVideoId)
    if (!Number.isSafeInteger(videoId)) {
      return reply.code(400).send({ error: 'INVALID_VIDEO_ID', message: '视频编号不合法' })
    }

    const dbStarted = performance.now()
    const video = await prisma.dataVideo.findUnique({ where: { videoId }, select: { filePath: true, materialized: true } })
    const dbMs = roundMs(performance.now() - dbStarted)
    if (!video) {
      tracePose(request, {
        kind: 'media',
        result: 'not_found',
        videoId,
        dbMs,
        range: request.headers.range ?? null,
        serverCache: 'none',
        source: 'postgresql',
      })
      return mediaNotFound(reply)
    }
    if (!video.materialized) {
      tracePose(request, {
        kind: 'media',
        result: 'not_materialized',
        videoId,
        dbMs,
        range: request.headers.range ?? null,
        serverCache: 'none',
        source: 'postgresql',
      })
      return reply.code(409).send({
        error: 'VIDEO_NOT_MATERIALIZED',
        message: '该记录只是窗口引用，尚无实体切片文件；请使用实体切片功能',
      })
    }

    let fileInfo
    const statStarted = performance.now()
    try {
      fileInfo = await stat(video.filePath)
    } catch (error) {
      tracePose(request, {
        kind: 'media',
        result: 'file_missing',
        videoId,
        dbMs,
        statMs: roundMs(performance.now() - statStarted),
        range: request.headers.range ?? null,
        serverCache: 'none',
        source: 'postgresql+filesystem',
      })
      request.log.warn({ err: error, videoId }, 'pose clip file is missing or unreadable')
      return mediaNotFound(reply)
    }
    const statMs = roundMs(performance.now() - statStarted)
    if (!fileInfo.isFile()) return mediaNotFound(reply)

    const range = parseByteRange(request.headers.range, fileInfo.size)
    if (range.kind === 'invalid') {
      tracePose(request, {
        kind: 'media',
        result: 'range_not_satisfiable',
        videoId,
        dbMs,
        statMs,
        range: request.headers.range ?? null,
        fileBytes: fileInfo.size,
        status: 416,
        serverCache: 'none',
        source: 'postgresql+filesystem',
      })
      return reply
        .code(416)
        .headers({ 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${fileInfo.size}` })
        .send({ error: 'RANGE_NOT_SATISFIABLE', message: '请求的范围无效或超出文件长度' })
    }

    const start = range.kind === 'range' ? range.start : 0
    const end = range.kind === 'range' ? range.end : fileInfo.size - 1
    const length = range.kind === 'range' ? end - start + 1 : fileInfo.size
    const status = range.kind === 'range' ? 206 : 200
    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': VIDEO_MIME,
      'Content-Length': String(length),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    }
    if (range.kind === 'range') {
      headers['Content-Range'] = `bytes ${start}-${end}/${fileInfo.size}`
    }

    if (request.method === 'HEAD') {
      tracePose(request, {
        kind: 'media',
        result: 'ok',
        method: 'HEAD',
        videoId,
        dbMs,
        statMs,
        range: request.headers.range ?? null,
        fileBytes: fileInfo.size,
        responseBytes: length,
        status,
        serverCache: 'none',
        source: 'postgresql+filesystem',
      })
      // Fastify 自动 HEAD 路由会把空 body 响应的 Content-Length 改成 0；媒体 HEAD 需要保留真实文件长度，因此直接写原始响应头。
      reply.hijack()
      reply.raw.writeHead(status, headers)
      reply.raw.end()
      return
    }

    const stream = createReadStream(video.filePath, range.kind === 'range' ? { start, end } : undefined)
    stream.on('error', (error) => {
      request.log.error({ err: error, videoId }, 'pose clip stream failed')
      reply.raw.destroy()
    })
    tracePose(request, {
      kind: 'media',
      result: 'ok',
      method: request.method,
      videoId,
      dbMs,
      statMs,
      range: request.headers.range ?? null,
      fileBytes: fileInfo.size,
      responseBytes: length,
      status,
      serverCache: 'none',
      source: 'postgresql+filesystem',
    })
    return reply.code(status).headers(headers).send(stream)
  })
}
