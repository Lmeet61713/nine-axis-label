/**
 * 模块：冻结参数（T02 / PRD v2.6 M0 冻结项）
 * 职责：导出产品冻结常量与 FROZEN_PARAMS，供 API/前端/worker 共享。
 * 边界：不读环境变量、不承载可配置业务参数；冻结项变更须先升 PRD 版本。
 * 关联：PRD v2.6 §10.1、AGENTS §6；tasks T02/T03。
 */
export const REQUIRED_ANNOTATIONS_PER_SEGMENT = 5
export const REVIEW_SAMPLE_RATE = 0.1
export const AGGREGATION_STRATEGY = 'max_confidence'
export const CLUSTER_SEGMENT_SIZE = 20
export const LOCK_LEASE_MINUTES = 10
export const DATA_RETENTION_DAYS = 7

export const FROZEN_PARAMS = {
  requiredAnnotationsPerSegment: REQUIRED_ANNOTATIONS_PER_SEGMENT,
  reviewSampleRate: REVIEW_SAMPLE_RATE,
  aggregationStrategy: AGGREGATION_STRATEGY,
  clusterSegmentSize: CLUSTER_SEGMENT_SIZE,
  lockLeaseMinutes: LOCK_LEASE_MINUTES,
  dataRetentionDays: DATA_RETENTION_DAYS,
} as const

export type FrozenParams = typeof FROZEN_PARAMS
