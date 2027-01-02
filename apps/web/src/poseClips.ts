/**
 * 模块：姿态预览接口类型与展示文案（姿态标注预览 · 2026-12-27；多标注员列 · 2027-01-01；小集群 · 2027-01-02）
 * 职责：定义 /api/pose/clips 的响应结构（选中方案内按 clusterNo 升序的 clusters、每窗 clusterId/clusterSeq、本人标注/updatedAt、可写列、五人窗口状态/终判、受 canViewOthersResults 控制的他人槽位结果）与标注提交结果，提供体型中文名供 AppPoseView 使用。
 * 边界：只做类型与纯展示辅助；不发起请求、不持久化状态；标签清单由服务端下发，前端不硬编码；不计算多数/抄送，一律使用接口的 voteState/finalLabel；不在前端重排/重建集群，clusters 与 clusterSeq 均以接口为准。
 * 关联：views/AppPoseView.vue、apps/api/src/routes/pose-clips.ts、apps/api/src/media/poseClusters.ts、apps/api/src/routes/pose-annotations.ts、apps/api/src/auth/labelerSlot.ts；ADR-0017、ADR-0032。
 */

export type PosePetSize = 'small' | 'large'
export type PoseVoteState = 'collecting' | 'final' | 'confused' | 'resolved'
export type PoseFinalizedBy = 'majority' | 'admin' | null

export interface PoseClipGroup {
  key: string
  segmentSeconds: number
  petSize: PosePetSize
  clipCount: number
}

/** 姿态小集群（选中方案内按 clusterNo 升序；每 5 个连续窗口一组，短尾允许）。 */
export interface PoseCluster {
  clusterId: string
  clusterNo: number
  /** 集群窗口播放时间轴起点（min data_video.start_seconds，秒），不是 epoch 的 data_pose.start_ms。 */
  startSeconds: number
  /** 集群窗口播放时间轴终点（max data_video.end_seconds，秒）。 */
  endSeconds: number
  clipCount: number
}

/** 当前账号自己的一条标注结果（宽表列 annotation_result.labeler_N）。 */
export interface PoseAnnotation {
  label: string | null
  annotatedAt: string
  /** 最近一次改标签时间，用作编辑时的 expectedUpdatedAt；首次完成时间仍为 annotatedAt。 */
  updatedAt: string
  /** true = 当前账号自己标注的，可改标签。 */
  mine: boolean
  /** 结果列号 1–5（labeler_1..labeler_5）。 */
  slotNo: number
  annotatorDisplayName: string | null
}

/** 其他标注员列的摘要（仅 canViewOthersResults：管理员默认开、标注员默认关、超管固定开）：对应 annotation_result.labeler_1..5。 */
export interface PoseOtherAnnotation {
  slotNo: number
  label: string
  annotatedAt: string
  annotatorDisplayName: string
}

/** PUT /api/pose/clips/:videoId/annotation 的成功响应。 */
export interface PoseAnnotationSaved {
  videoId: number
  label: string
  annotatedAt: string
  mine: true
  slotNo: number
  updatedAt: string
  filledSlots: number
  isConfuse: boolean
  voteState: PoseVoteState
  finalLabel: string | null
  finalizedBy: PoseFinalizedBy
}

export interface PoseClipItem {
  videoId: number
  rawVideo: string
  startSeconds: number
  endSeconds: number
  segmentSeconds: number
  petSize: PosePetSize
  /** 所属姿态小集群；未分组旧/测试窗口为 null。 */
  clusterId: string | null
  /** 集群内窗口序号 1–5；与 clusterId 同空同有。 */
  clusterSeq: number | null
  /** false = 逻辑窗口（源视频 + 偏移播放），true = 已物理切片。 */
  materialized: boolean
  /** 兼容字段：服务端已按窗口抽片，前端不再用它做偏移播放。 */
  offsetSeconds: number
  playUrl: string
  /** 窗口首帧海报地址（posters/win_XXXXXX.jpg），用于快速连点时先显示静态首帧。 */
  posterUrl: string
  /** 当前账号自己的结果（未写则为 null）。 */
  annotation: PoseAnnotation | null
  /** 当前账号本次可写入的列号：未写过该窗口且仍有空列时为最小空列 1–5；已写或 5 列已满/无 canLabel 为 null。 */
  nextSlot: number | null
  /** 该窗口 5 个 labeler 列中已填写的数量（0–5）。 */
  filledSlots: number
  isConfuse: boolean
  confuseAt: string | null
  /** 收集中 / 多数定稿 / 抄送待处理 / 管理员已终判。 */
  voteState: PoseVoteState
  finalLabel: string | null
  finalizedBy: PoseFinalizedBy
  /** 仅超管可见的其他标注员列结果；标注员/管理员为空数组。 */
  otherAnnotations: PoseOtherAnnotation[]
}

/** 账号身份统一按角色 permission（canLabel）判定，不再按用户名区分 annotator / labeler_N。 */

export interface PoseClipsResponse {
  groups: PoseClipGroup[]
  selected: PoseClipGroup | null
  /** 选中方案内的小集群，按 clusterNo 升序；无集群（未分组旧/测试数据）为 []。 */
  clusters: PoseCluster[]
  /** 可选姿态标签（服务端白名单，9 项）。 */
  labels: string[]
  total: number
  items: PoseClipItem[]
}

export function posePetSizeText(petSize: PosePetSize): string {
  return petSize === 'small' ? '小体型' : '大体型'
}
