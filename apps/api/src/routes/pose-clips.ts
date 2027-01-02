/**
 * 模块：姿态标注实验切片预览路由（姿态标注预览 · 2026-12-27；多标注员结果列 2027-01-01；小集群 2027-01-02）
 * 职责：GET /api/pose/clips 按 data_video 的 (segmentSeconds, petSize) 分组返回窗口与播放地址，并附带姿态标签清单、选中方案内按 clusterNo 升序的小集群列表（clusterId/clusterNo/startSeconds/endSeconds/clipCount，起止取 data_video 播放时间轴）、每窗 clusterId/clusterSeq、当前账号本人结果（labeler_N / slotNo / updatedAt）、nextSlot、filledSlots、五人窗口状态与多数/管理员终判标签，以及受 canViewOthersResults 限制的 otherAnnotations；GET 媒体流与首帧海报接口保持不变。
 * 边界：只读 data_video / data_pose / pose_cluster / annotation_result / admin_annotation_result；逻辑窗口由 media/poseSegment.ts 用 ffmpeg 抽片，严禁把源视频整段返回前端；poster 只读磁盘已生成首帧；不写标注结果、不改集群；只向普通用户投影最终标签与本人票，不泄露其他四票/账号名；未分组旧/测试窗口 clusterId/clusterSeq 为 null，无集群时 clusters=[]。
 * 关联：media/poseGroups.ts、media/poseClusters.ts、media/byteRange.ts、media/posePoster.ts、routes/pose-annotations.ts、auth/labelerSlot.ts、split/txt.ts（POSE_LABELS）、web AppPoseView.vue；ADR-0014、ADR-0017、ADR-0032。
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  slotAtOf,
  slotDisplayName,
  slotLabelOf,
  slotUpdatedAtOf,
  slotUserIdOf,
  type LabelerSlot,
} from '../auth/labelerSlot.ts'
import { deriveAnnotationState } from '../auth/annotationState.ts'
import { requireSessionUser } from '../auth/require-user.ts'
import { prisma } from '../db/prisma.ts'
import { parseByteRange } from '../media/byteRange.ts'
import { summarizePoseClusters } from '../media/poseClusters.ts'
import { ensurePoseSegment } from '../media/poseSegment.ts'
import { posterPathForClip } from '../media/posePoster.ts'
import {
  comparePoseGroups,
  makePoseGroupKey,
  parsePoseGroupFilter,
  selectDefaultPoseGroup,
  type PoseGroup,
  type PosePetSize,
} from '../media/poseGroups.ts'
import { POSE_LABELS } from '../split/txt.ts'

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
    const viewer = await requireSessionUser(request, reply)
    if (!viewer) return
    const query = request.query as Record<string, unknown>
    const parsed = parsePoseGroupFilter(query.segmentSeconds, query.petSize)
    if (!parsed.ok) {
      return reply.code(400).send({ error: 'INVALID_GROUP_FILTER', message: parsed.message })
    }

    const groupsStarted = performance.now()
    const aggregated = await prisma.dataVideo.groupBy({
      by: ['segmentSeconds', 'petSize'],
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
      return { groups, selected: null, labels: POSE_LABELS, clusters: [], total: 0, items: [] }
    }

    const itemsStarted = performance.now()
    const rows = await prisma.dataVideo.findMany({
      where: { segmentSeconds: selected.segmentSeconds, petSize: selected.petSize },
      orderBy: { videoId: 'asc' },
      select: {
        videoId: true,
        rawVideo: true,
        startSeconds: true,
        endSeconds: true,
        segmentSeconds: true,
        petSize: true,
        materialized: true,
        filePath: true,
        // 一窗一行宽表：一行内 labeler_1..5 分别对应 5 个标注账号列。
        dataPoses: {
          take: 1,
          select: {
            txtId: true,
            clusterId: true,
            clusterSeq: true,
            cluster: { select: { clusterNo: true } },
            annotationResult: {
              select: {
                labeler1: true,
                labeler2: true,
                labeler3: true,
                labeler4: true,
                labeler5: true,
                labeler1At: true,
                labeler2At: true,
                labeler3At: true,
                labeler4At: true,
                labeler5At: true,
                labeler1UserId: true,
                labeler2UserId: true,
                labeler3UserId: true,
                labeler4UserId: true,
                labeler5UserId: true,
                labeler1UpdatedAt: true,
                labeler2UpdatedAt: true,
                labeler3UpdatedAt: true,
                labeler4UpdatedAt: true,
                labeler5UpdatedAt: true,
                isConfuse: true,
                confuseAt: true,
                annotatedAt: true,
              },
            },
          },
        },
      },
    })
    const itemsDbMs = roundMs(performance.now() - itemsStarted)
    // 播放地址带版本号（文件大小 + mtime）：文件被重切后 URL 随之变化，immutable 缓存自动失效。
    const versions = await Promise.all(
      rows.map(async (row) => {
        const clipInfo = await stat(row.filePath).catch(() => null)
        const clipVersion = clipInfo ? `${clipInfo.size}-${Math.round(clipInfo.mtimeMs)}` : '0'
        if (!row.materialized) return { clipVersion, posterVersion: '' }
        const posterInfo = await stat(posterPathForClip(row.filePath)).catch(() => null)
        const posterVersion = posterInfo ? `${posterInfo.size}-${Math.round(posterInfo.mtimeMs)}` : ''
        return { clipVersion, posterVersion }
      }),
    )
    // 拥有 canViewOthersResults 的账号查看他人结果时，按 user_id 批量查真实账号名用于展示（与槽位号解耦）。
    const annotatedUserIds = new Set<string>()
    if (viewer.role.canViewOthersResults) {
      for (const row of rows) {
        const result = row.dataPoses[0]?.annotationResult
        if (!result) continue
        for (const slot of [1, 2, 3, 4, 5] as LabelerSlot[]) {
          const userId = slotUserIdOf(result, slot)
          if (userId !== null) annotatedUserIds.add(userId)
        }
      }
    }
    const annotatorUsers =
      annotatedUserIds.size > 0
        ? await prisma.user.findMany({
            where: { userId: { in: [...annotatedUserIds] } },
            select: { userId: true, username: true, displayName: true },
          })
        : []
    const annotatorNameById = new Map(
      annotatorUsers.map((item) => [item.userId, item.displayName || item.username]),
    )
    // 终判标签来自独立管理员表，不参与五票；普通列表只展示确定的最终标签。
    const sourceIds = rows
      .map((row) => row.dataPoses[0]?.txtId)
      .filter((value): value is string => typeof value === 'string')
    const adminResults =
      sourceIds.length > 0
        ? await prisma.adminAnnotationResult.findMany({
            where: { labelType: 0, sourceId: { in: sourceIds } },
            select: { sourceId: true, finalLabel: true, handledAt: true },
          })
        : []
    const adminBySource = new Map(adminResults.map((item) => [item.sourceId, item]))
    // 选中方案内的小集群：起止用 data_video 播放时间轴（startSeconds/endSeconds），不用 epoch 的 data_pose.start_ms；未分组窗口不参与。
    const clusters = summarizePoseClusters(
      rows.flatMap((row) => {
        const pose = row.dataPoses[0]
        if (!pose || pose.clusterId === null || pose.clusterSeq === null || pose.cluster === null) return []
        return [
          {
            clusterId: pose.clusterId,
            clusterNo: pose.cluster.clusterNo,
            startSeconds: row.startSeconds,
            endSeconds: row.endSeconds,
          },
        ]
      }),
    )
    const items = rows.map((row, index) => {
      const version = versions[index] ?? { clipVersion: '0', posterVersion: '' }
      const result = row.dataPoses[0]?.annotationResult ?? null
      const sourceId = row.dataPoses[0]?.txtId ?? null
      const clusterId = row.dataPoses[0]?.clusterId ?? null
      const clusterSeq = row.dataPoses[0]?.clusterSeq ?? null
      const adminResult = sourceId !== null ? (adminBySource.get(sourceId) ?? null) : null
      // 以不可变 user_id 判断“我的列”，不依赖用户名；labeler_N_at 与 labeler_N_user_id 由 CHECK 保证同空同有。
      const ownSlot =
        result !== null
          ? (([1, 2, 3, 4, 5] as LabelerSlot[]).find((slot) => slotUserIdOf(result, slot) === viewer.userId) ?? null)
          : null
      const ownLabel = ownSlot !== null ? slotLabelOf(result, ownSlot) : null
      const ownAt = ownSlot !== null ? slotAtOf(result, ownSlot) : null
      const ownUpdatedAt = ownSlot !== null ? slotUpdatedAtOf(result, ownSlot) : null
      const filledSlots = result
        ? ([1, 2, 3, 4, 5] as LabelerSlot[]).filter((slot) => slotLabelOf(result, slot) !== null).length
        : 0
      // 统一标注员身份：任何 can_label 账号未写过该窗口时，取该窗口最小的空列（1→5）；满 5 列返回 null。
      const nextSlot =
        ownSlot === null && viewer.role.canLabel
          ? (([1, 2, 3, 4, 5] as LabelerSlot[]).find((slot) => slotLabelOf(result, slot) === null) ?? null)
          : null
      const resolution = deriveAnnotationState(result, adminResult?.finalLabel ?? null)
      const annotation =
        ownSlot !== null && ownLabel !== null
          ? {
              label: ownLabel,
              annotatedAt: (ownAt ?? result?.annotatedAt ?? new Date()).toISOString(),
              updatedAt: (ownUpdatedAt ?? ownAt ?? result?.annotatedAt ?? new Date()).toISOString(),
              mine: true,
              slotNo: ownSlot,
              annotatorDisplayName: null,
            }
          : null
      // 仅 canViewOthersResults 可看其他标注列的标签与账号名（管理员默认开、标注员默认关、超管固定开）；其余账号仅看占用数。
      const otherAnnotations =
        result && viewer.role.canViewOthersResults
          ? ([1, 2, 3, 4, 5] as LabelerSlot[]).flatMap((slotNo) => {
              if (slotNo === ownSlot) return []
              const label = slotLabelOf(result, slotNo)
              if (label === null) return []
              const at = slotAtOf(result, slotNo)
              const ownerId = slotUserIdOf(result, slotNo)
              return [
                {
                  slotNo,
                  label,
                  annotatedAt: (at ?? result.annotatedAt).toISOString(),
                  annotatorDisplayName:
                    (ownerId !== null ? annotatorNameById.get(ownerId) : undefined) ?? slotDisplayName(slotNo),
                },
              ]
            })
          : []
      return {
        videoId: row.videoId,
        rawVideo: row.rawVideo,
        startSeconds: row.startSeconds,
        endSeconds: row.endSeconds,
        segmentSeconds: row.segmentSeconds,
        petSize: row.petSize,
        /** 所属姿态小集群；未分组旧/测试窗口为 null。 */
        clusterId,
        /** 集群内窗口序号 1–5；与 clusterId 同空同有。 */
        clusterSeq,
        /** false = 逻辑窗口：文件是源视频，客户端用 startSeconds 作为片内偏移播放。 */
        materialized: row.materialized,
        offsetSeconds: row.materialized ? 0 : row.startSeconds,
        playUrl: `/api/pose/clips/${row.videoId}/video?v=${version.clipVersion}`,
        posterUrl: version.posterVersion ? `/api/pose/clips/${row.videoId}/poster?v=${version.posterVersion}` : '',
        annotation,
        nextSlot,
        filledSlots,
        isConfuse: result?.isConfuse ?? false,
        confuseAt: result?.confuseAt?.toISOString() ?? null,
        voteState: resolution.voteState,
        finalLabel: resolution.finalLabel,
        finalizedBy: resolution.finalizedBy,
        otherAnnotations,
      }
    })
    tracePose(request, {
      kind: 'list',
      result: 'ok',
      selected: selected.key,
      filter,
      groupsCount: groups.length,
      itemsCount: items.length,
      clustersCount: clusters.length,
      labelsCount: POSE_LABELS.length,
      annotatedCount: items.filter((item) => item.filledSlots > 0).length,
      groupsDbMs,
      itemsDbMs,
      serverCache: 'none',
      source: 'postgresql',
    })
    return { groups, selected, labels: POSE_LABELS, clusters, total: items.length, items }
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
    const video = await prisma.dataVideo.findUnique({
      where: { videoId },
      select: { filePath: true, materialized: true, startSeconds: true, endSeconds: true },
    })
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

    // 逻辑窗口：现场抽成独立小片后再流式下发，前端只能拿到这一段，拿不到源视频。
    let mediaPath = video.filePath
    if (!video.materialized) {
      const segmentStarted = performance.now()
      try {
        const segment = await ensurePoseSegment({
          videoId,
          filePath: video.filePath,
          startSeconds: video.startSeconds,
          endSeconds: video.endSeconds,
        })
        mediaPath = segment.path
        reply.header(
          'Server-Timing',
          `segment;dur=${segment.durationMs};desc="${segment.cacheHit ? 'cache' : 'extract'}"`,
        )
      } catch (error) {
        request.log.warn(
          { err: error, videoId, dbMs, segmentMs: roundMs(performance.now() - segmentStarted) },
          'pose segment generation failed',
        )
        tracePose(request, {
          kind: 'media',
          result: 'segment_failed',
          videoId,
          dbMs,
          serverCache: 'none',
          source: 'ffmpeg',
        })
        return reply.code(502).send({ error: 'SEGMENT_UNAVAILABLE', message: '窗口片段生成失败，请稍后重试' })
      }
    }

    let fileInfo
    const statStarted = performance.now()
    try {
      fileInfo = await stat(mediaPath)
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
      'Cache-Control': 'private, max-age=31536000, immutable',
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

    const stream = createReadStream(mediaPath, range.kind === 'range' ? { start, end } : undefined)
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

  // 窗口首帧海报：实体切片同组 posters/win_XXXXXX.jpg（由 scripts/backfill-pose-posters.ts 生成）；不现场生成。
  app.get('/api/pose/clips/:videoId/poster', async (request, reply) => {
    if (!(await requireSessionUser(request, reply))) return
    const rawVideoId = (request.params as { videoId?: string }).videoId ?? ''
    if (!/^[1-9]\d*$/.test(rawVideoId)) {
      return reply.code(400).send({ error: 'INVALID_VIDEO_ID', message: '视频编号不合法' })
    }
    const videoId = Number(rawVideoId)
    if (!Number.isSafeInteger(videoId)) {
      return reply.code(400).send({ error: 'INVALID_VIDEO_ID', message: '视频编号不合法' })
    }

    const video = await prisma.dataVideo.findUnique({
      where: { videoId },
      select: { filePath: true, materialized: true },
    })
    if (!video?.materialized) {
      return reply.code(404).send({ error: 'POSTER_NOT_FOUND', message: '该窗口没有首帧海报' })
    }

    const posterPath = posterPathForClip(video.filePath)
    let posterInfo
    try {
      posterInfo = await stat(posterPath)
    } catch {
      return reply.code(404).send({ error: 'POSTER_NOT_FOUND', message: '该窗口没有首帧海报' })
    }
    if (!posterInfo.isFile() || posterInfo.size === 0) {
      return reply.code(404).send({ error: 'POSTER_NOT_FOUND', message: '该窗口没有首帧海报' })
    }

    reply.header('Content-Type', 'image/jpeg')
    reply.header('Content-Length', String(posterInfo.size))
    reply.header('Cache-Control', 'private, max-age=31536000, immutable')
    reply.header('X-Content-Type-Options', 'nosniff')
    return reply.send(createReadStream(posterPath))
  })
}
