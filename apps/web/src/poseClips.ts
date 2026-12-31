/**
 * 模块：姿态预览接口类型与展示文案（姿态标注预览 · 2026-12-27）
 * 职责：定义 /api/pose/clips 的响应结构（含标签清单与每段标注状态）与标注提交结果，提供体型中文名，供 AppPoseView 使用。
 * 边界：只做类型与纯展示辅助；不发起请求、不持久化状态；标签清单由服务端下发，前端不硬编码。
 * 关联：views/AppPoseView.vue、apps/api/src/routes/pose-clips.ts、apps/api/src/routes/pose-annotations.ts。
 */

export type PosePetSize = 'small' | 'large'

export interface PoseClipGroup {
  key: string
  segmentSeconds: number
  petSize: PosePetSize
  clipCount: number
}

/** 一段窗口的标注状态；label 为 null 表示当前账号看不到标签内容（他人标注且无查看权限）。 */
export interface PoseAnnotation {
  label: string | null
  annotatedAt: string
  /** true = 当前账号自己标注的，可改标签。 */
  mine: boolean
  annotatorDisplayName: string | null
}

/** PUT /api/pose/clips/:videoId/annotation 的成功响应。 */
export interface PoseAnnotationSaved {
  videoId: number
  label: string
  annotatedAt: string
  mine: true
}

export interface PoseClipItem {
  videoId: number
  rawVideo: string
  startSeconds: number
  endSeconds: number
  segmentSeconds: number
  petSize: PosePetSize
  /** false = 逻辑窗口（源视频 + 偏移播放），true = 已物理切片。 */
  materialized: boolean
  /** 兼容字段：服务端已按窗口抽片，前端不再用它做偏移播放。 */
  offsetSeconds: number
  playUrl: string
  /** 窗口首帧海报地址（posters/win_XXXXXX.jpg），用于快速连点时先显示静态首帧。 */
  posterUrl: string
  annotation: PoseAnnotation | null
}

export interface PoseClipsResponse {
  groups: PoseClipGroup[]
  selected: PoseClipGroup | null
  /** 可选姿态标签（服务端白名单，9 项）。 */
  labels: string[]
  total: number
  items: PoseClipItem[]
}

export function posePetSizeText(petSize: PosePetSize): string {
  return petSize === 'small' ? '小体型' : '大体型'
}
