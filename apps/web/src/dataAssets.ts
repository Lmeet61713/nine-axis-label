/**
 * 模块：数据资产前端类型（数据资产 · 2026-12-31）
 * 职责：定义 GET /api/data-assets 的返回结构（姿态数据按秒数的数量/占比与音频空占位），供个人主页数据资产面板与圆盘组件使用。
 * 边界：只放类型，不含请求与统计逻辑；后端仅超管可读，非超管不调用该接口。
 * 关联：apps/api/src/routes/data-assets.ts、views/AppProfileView.vue、components/DataAssetDonut.vue。
 */
export interface DataAssetSegment {
  segmentSeconds: number
  count: number
  percent: number
}

export interface DataAssetSlice {
  total: number
  segments: DataAssetSegment[]
}

export interface DataAssetsResponse {
  pose: DataAssetSlice
  audio: DataAssetSlice
}
