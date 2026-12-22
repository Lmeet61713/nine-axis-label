/**
 * 模块：脚手架接口类型（T02）
 * 职责：定义 `/api/health`、`/api/meta` 的响应结构。
 * 边界：不是完整业务 DTO；随 T03+ 在 shared/接口中补齐。
 * 关联：tasks T02。
 */
export interface HealthResponse {
  status: string
  service: string
  stage: string
  time: string
}

export interface FrozenParams {
  requiredAnnotationsPerSegment: number
  reviewSampleRate: number
  aggregationStrategy: string
  clusterSegmentSize: number
  lockLeaseMinutes: number
  dataRetentionDays: number
}

export interface MetaResponse {
  name: string
  stage: string
  frozenParams: FrozenParams
  roles: string[]
}
