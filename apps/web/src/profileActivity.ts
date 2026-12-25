/**
 * 模块：个人主页月度标注活动数据类型（个人主页第一版 · 2026-12-23）
 * 职责：描述 GET /api/auth/me/activity 返回的当月每日标注数量，供个人主页与折线图组件共用。
 * 边界：只做类型定义；不请求接口、不改数据。统计口径为当前用户本人在上海时区本月截至今天的 annotation_result 数量。
 * 关联：apps/api/src/auth/activity.ts、components/ProfileActivityChart.vue、views/AppProfileView.vue。
 */
export interface ProfileActivityDay {
  date: string
  day: number
  count: number
}

export interface ProfileActivity {
  month: string
  monthLabel: string
  today: string
  todayDay: number
  total: number
  activeDays: number
  days: ProfileActivityDay[]
}
