/**
 * 模块：个人主页月度标注活动统计（个人主页第一版 · 2026-12-23）
 * 职责：按当前用户统计 Asia/Shanghai 时区本月 1 日至今天每天完成的 annotation_result 数量，供个人主页折线图使用。
 * 边界：只读查询，只统计当前用户本人；不跨月、不含他人数据；不改表、不写计数。返回截至今天的月内日序列（含 0）。
 * 关联：apps/api/src/routes/auth.ts（GET /api/auth/me/activity）、apps/web/src/components/ProfileActivityChart.vue。
 */
import { prisma } from '../db/prisma.ts'

const TIME_ZONE = 'Asia/Shanghai'
// 中国标准时间固定 UTC+8，无夏令时；用固定偏移计算本月边界。
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

export interface MonthlyActivityDay {
  date: string
  day: number
  count: number
}

export interface MonthlyActivity {
  month: string
  monthLabel: string
  today: string
  todayDay: number
  total: number
  activeDays: number
  days: MonthlyActivityDay[]
}

function dateParts(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  return { year: value('year'), month: value('month'), day: value('day') }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 统计指定用户本月（上海时区）截至今天的每日标注条数；now 可注入便于边界测试。 */
export async function getMonthlyActivity(userId: string, now: Date = new Date()): Promise<MonthlyActivity> {
  const { year, month, day } = dateParts(now)
  const monthStartUtc = new Date(Date.UTC(year, month - 1, 1) - SHANGHAI_OFFSET_MS)
  const nextMonthStartUtc = new Date(Date.UTC(year, month, 1) - SHANGHAI_OFFSET_MS)

  const results = await prisma.annotationResult.findMany({
    where: {
      annotatorId: userId,
      annotatedAt: { gte: monthStartUtc, lt: nextMonthStartUtc },
    },
    select: { annotatedAt: true },
  })

  const counts = new Array<number>(day).fill(0)
  for (const result of results) {
    const parts = dateParts(result.annotatedAt)
    if (parts.year !== year || parts.month !== month) continue
    if (parts.day >= 1 && parts.day <= day) counts[parts.day - 1] = (counts[parts.day - 1] ?? 0) + 1
  }

  const days: MonthlyActivityDay[] = counts.map((count, index) => ({
    date: `${year}-${pad2(month)}-${pad2(index + 1)}`,
    day: index + 1,
    count,
  }))

  return {
    month: `${year}-${pad2(month)}`,
    monthLabel: `${year}年${month}月`,
    today: `${year}-${pad2(month)}-${pad2(day)}`,
    todayDay: day,
    total: counts.reduce((sum, count) => sum + count, 0),
    activeDays: counts.filter((count) => count > 0).length,
    days,
  }
}
