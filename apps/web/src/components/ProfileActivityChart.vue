<!--
  模块：通用月度标注活动折线图（个人主页第一版 · 2026-12-23）
  职责：把「某月截至今天每天标注了多少个标签」的日序列画成可复用折线图，并显示月累计/活跃天数摘要。
  边界：纯展示组件，只接收 props，不请求接口、不写数据；无数据时仍绘制 0 基线并给出说明；所有数据来自父级传入的 ProfileActivity。
  关联：profileActivity.ts、views/AppProfileView.vue、apps/api/src/auth/activity.ts。
-->
<script setup lang="ts">
import { computed } from 'vue'
import type { ProfileActivity } from '../profileActivity'

const props = defineProps<{ activity: ProfileActivity }>()

const WIDTH = 640
const HEIGHT = 244
const LEFT = 36
const RIGHT = 16
const TOP = 18
const BOTTOM = 32
const chartWidth = WIDTH - LEFT - RIGHT
const chartHeight = HEIGHT - TOP - BOTTOM

const chart = computed(() => {
  const days = props.activity.days
  const count = days.length
  const rawMax = Math.max(...days.map((day) => day.count), 0)
  const maxY = Math.max(2, Math.ceil(rawMax / 2) * 2)
  const xAt = (index: number): number => (count <= 1 ? LEFT + chartWidth / 2 : LEFT + (index / (count - 1)) * chartWidth)
  const yAt = (value: number): number => TOP + chartHeight - (value / maxY) * chartHeight
  const points = days.map((day, index) => ({
    ...day,
    x: xAt(index),
    y: yAt(day.count),
    isToday: day.day === props.activity.todayDay,
  }))
  const linePoints = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')
  const bottom = TOP + chartHeight
  const first = points[0]
  const last = points[points.length - 1]
  const areaPath =
    first && last
      ? `M ${first.x.toFixed(1)} ${bottom.toFixed(1)} L ${points.map((point) => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' L ')} L ${last.x.toFixed(1)} ${bottom.toFixed(1)} Z`
      : ''
  const ticks = [0, maxY / 2, maxY].map((value) => ({ value, y: yAt(value) }))
  const labelDays = new Set<number>()
  for (const dayNumber of [1, 5, 10, 15, 20, 25, 30]) {
    if (dayNumber <= count) labelDays.add(dayNumber)
  }
  if (count > 0) labelDays.add(count)
  const xLabels = [...labelDays]
    .sort((a, b) => a - b)
    .map((dayNumber) => {
      const x = xAt(dayNumber - 1)
      return {
        day: dayNumber,
        x,
        anchor: dayNumber === 1 && count > 1 ? 'start' : dayNumber === count && count > 1 ? 'end' : 'middle',
      }
    })
  const ariaLabel = `${props.activity.monthLabel}每日标注量折线图：截至 ${props.activity.today}，累计 ${props.activity.total} 个标签，活跃 ${props.activity.activeDays} 天。`
  return { points, linePoints, areaPath, ticks, xLabels, maxY, bottom, ariaLabel }
})

const hasData = computed(() => props.activity.total > 0)
</script>

<template>
  <div class="activity-chart">
    <div class="chart-summary">
      <div class="summary-stat">
        <span class="summary-label">本月已标注</span>
        <strong>{{ activity.total }}</strong>
        <span class="summary-unit">个标签</span>
      </div>
      <div class="summary-stat">
        <span class="summary-label">活跃天数</span>
        <strong>{{ activity.activeDays }}</strong>
        <span class="summary-unit">/ {{ activity.days.length }} 天</span>
      </div>
      <span class="month-pill">{{ activity.monthLabel }}</span>
    </div>

    <div class="chart-wrap">
      <svg
        class="activity-svg"
        :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
        role="img"
        :aria-label="chart.ariaLabel"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <linearGradient id="profile-activity-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#77b89b" stop-opacity="0.28" />
            <stop offset="100%" stop-color="#77b89b" stop-opacity="0.02" />
          </linearGradient>
        </defs>

        <g class="chart-grid" aria-hidden="true">
          <line
            v-for="tick in chart.ticks"
            :key="`grid-${tick.value}`"
            :x1="LEFT"
            :x2="WIDTH - RIGHT"
            :y1="tick.y"
            :y2="tick.y"
          />
        </g>
        <g class="chart-axis-labels" aria-hidden="true">
          <text
            v-for="tick in chart.ticks"
            :key="`y-${tick.value}`"
            :x="LEFT - 9"
            :y="tick.y + 3.5"
            text-anchor="end"
          >
            {{ tick.value }}
          </text>
          <text
            v-for="label in chart.xLabels"
            :key="`x-${label.day}`"
            :x="label.x"
            :y="HEIGHT - 9"
            :text-anchor="label.anchor"
          >
            {{ label.day }}
          </text>
        </g>

        <path v-if="chart.areaPath" class="chart-area" :d="chart.areaPath" aria-hidden="true" />
        <polyline
          class="chart-line"
          :points="chart.linePoints"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        />
        <g aria-hidden="true">
          <template v-for="point in chart.points" :key="`pt-${point.day}`">
            <circle
              v-if="point.count > 0 || point.isToday"
              class="chart-point"
              :class="{ 'is-today': point.isToday, 'is-zero': point.count === 0 }"
              :cx="point.x"
              :cy="point.y"
              :r="point.isToday ? 4 : 3"
            >
              <title>{{ point.date }} · {{ point.count }} 个标签</title>
            </circle>
          </template>
        </g>
      </svg>
    </div>

    <p v-if="!hasData" class="chart-empty-note">本月还没有标注记录。完成标注后，这里会按天记录数量。</p>
    <p v-else class="chart-foot">数据来自你本月的标注结果，每天一个点，按上海时间统计。</p>
  </div>
</template>

<style scoped>
.activity-chart {
  min-width: 0;
}

.chart-summary {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 14px 28px;
  margin-bottom: 11px;
}

.summary-stat {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  color: #7a9083;
  font-size: 11px;
}

.summary-label {
  margin-right: 2px;
}

.summary-stat strong {
  color: #1f4f3c;
  font-family: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  font-size: 28px;
  font-weight: 700;
  line-height: 1;
}

.summary-unit {
  font-size: 10.5px;
}

.month-pill {
  margin-left: auto;
  padding: 4px 10px;
  border: 1px solid rgba(70, 104, 91, 0.16);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.56);
  color: #6f8879;
  font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  font-size: 9px;
  letter-spacing: 0.04em;
}

.chart-wrap {
  width: 100%;
  padding: 2px 0 0;
}

.activity-svg {
  display: block;
  width: 100%;
  height: auto;
  min-height: 190px;
  overflow: visible;
}

.chart-grid line {
  stroke: rgba(70, 104, 91, 0.11);
  stroke-width: 1;
  stroke-dasharray: 2 5;
}

.chart-axis-labels text {
  fill: #97a69c;
  font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  font-size: 9px;
}

.chart-area {
  fill: url(#profile-activity-area);
}

.chart-line {
  stroke: #4b9778;
  stroke-width: 2.2;
}

.chart-point {
  fill: #fffef7;
  stroke: #4b9778;
  stroke-width: 1.8;
}

.chart-point.is-today {
  fill: #c59a5b;
  stroke: #fffef7;
  stroke-width: 2;
}

.chart-point.is-zero {
  fill: #fffef7;
  stroke: #a5b7ab;
}

.chart-empty-note,
.chart-foot {
  margin: 4px 0 0;
  color: #84978b;
  font-size: 10.5px;
  line-height: 1.7;
}

.chart-empty-note {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(239, 245, 237, 0.66);
  color: #758b7e;
}

@media (max-width: 520px) {
  .chart-summary {
    gap: 10px 18px;
  }

  .summary-stat strong {
    font-size: 24px;
  }

  .month-pill {
    margin-left: 0;
  }

  .activity-svg {
    min-height: 160px;
  }
}
</style>
