/**
 * 模块：个人主页月度标注活动统计（个人主页第一版 · 2026-12-23；2027-01-01 适配多标注员列）
 * 职责：按当前用户统计 Asia/Shanghai 时区本月 1 日至今天每天首次完成的标注数量，供个人主页折线图使用；按 user_id 归属、使用不可变的 labeler_N_at（首次完成）统计；改标签只写 labeler_N_updated_at，不改变活动归属。
 * 边界：只读查询，只统计当前用户本人；不跨月、不含他人数据；不改表、不写计数。返回截至今天的月内日序列（含 0）。
 * 关联：apps/api/src/routes/auth.ts（GET /api/auth/me/activity）、auth/labelerSlot.ts、apps/web/src/components/ProfileActivityChart.vue、docs/adr/ADR-0017。
 */
import { prisma } from '../db/prisma.ts'
import { slotAtOf, slotUserIdOf, userSlotsWhere, type LabelerSlot } from './labelerSlot.ts'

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

  // 宽表结果按不可变 user_id 归属（labeler_1..5_user_id）取首次完成时间；旧 annotator_id 结果继续兼容。
  const slotRows = await prisma.annotationResult.findMany({
    where: userSlotsWhere(userId),
    select: {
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
    },
  })
  const timestamps: Date[] = []
  for (const row of slotRows) {
    for (const slot of [1, 2, 3, 4, 5] as LabelerSlot[]) {
      if (slotUserIdOf(row, slot) !== userId) continue
      const at = slotAtOf(row, slot)
      if (at !== null && at >= monthStartUtc && at < nextMonthStartUtc) timestamps.push(at)
    }
  }
  const legacyResults = await prisma.annotationResult.findMany({
    where: {
      annotatorId: userId,
      annotatedAt: { gte: monthStartUtc, lt: nextMonthStartUtc },
    },
    select: { annotatedAt: true },
  })
  timestamps.push(...legacyResults.map((result) => result.annotatedAt))

  const counts = new Array<number>(day).fill(0)
  for (const timestamp of timestamps) {
    const parts = dateParts(timestamp)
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
