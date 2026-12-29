/**
 * 模块：姿态预览接口类型与展示文案（姿态标注预览 · 2026-12-27）
 * 职责：定义 /api/pose/clips 的响应结构，提供体型中文名，供 AppPoseView 使用。
 * 边界：只做类型与纯展示辅助；不发起请求、不持久化状态；不是正式标注任务 DTO。
 * 关联：views/AppPoseView.vue、apps/api/src/routes/pose-clips.ts、ADR-0014。
 */

export type PosePetSize = 'small' | 'large'

export interface PoseClipGroup {
  key: string
  segmentSeconds: number
  petSize: PosePetSize
  clipCount: number
}

export interface PoseClipItem {
  videoId: number
  rawVideo: string
  startSeconds: number
  endSeconds: number
  segmentSeconds: number
  petSize: PosePetSize
  playUrl: string
}

export interface PoseClipsResponse {
  groups: PoseClipGroup[]
  selected: PoseClipGroup | null
  total: number
  items: PoseClipItem[]
}

export function posePetSizeText(petSize: PosePetSize): string {
  return petSize === 'small' ? '小体型' : '大体型'
}
