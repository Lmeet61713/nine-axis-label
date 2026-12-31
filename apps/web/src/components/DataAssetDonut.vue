<!--
  模块：数据资产圆盘组件（数据资产 · 2026-12-31）
  职责：用内联 SVG 圆环展示某类数据资产按窗长/类别的数量与占比，中心显示总数，下方图例列出每段名称、数量与百分比；无数据时展示空态圆环与提示。
  边界：纯 props 展示组件，不发起请求、不计算业务口径；颜色与排版沿用个人主页米白/墨绿/金色系；不引外部图表库。
  关联：dataAssets.ts、views/AppProfileView.vue、apps/api/src/routes/data-assets.ts。
-->
<script setup lang="ts">
import { computed } from 'vue'

interface DonutSegment {
  label: string
  value: number
  percent: number
}

const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    unit?: string
    total: number
    segments: DonutSegment[]
    emptyText?: string
  }>(),
  {
    subtitle: '',
    unit: '段',
    emptyText: '暂无数据',
  },
)

const PALETTE = ['#4b9778', '#7ebda4', '#c59a5b', '#d8b97e', '#89a89a', '#c8b391'] as const
const RADIUS = 74
const STROKE = 24
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

const normalized = computed(() => {
  const sum = props.segments.reduce((acc, item) => acc + Math.max(0, item.value), 0)
  if (sum <= 0) return []
  let offset = 0
  return props.segments.map((item, index) => {
    const fraction = Math.max(0, item.value) / sum
    const length = fraction * CIRCUMFERENCE
    const entry = {
      ...item,
      color: PALETTE[index % PALETTE.length] ?? PALETTE[0],
      dashArray: `${length} ${CIRCUMFERENCE - length}`,
      dashOffset: -offset,
    }
    offset += length
    return entry
  })
})

const isEmpty = computed(() => props.total <= 0 || normalized.value.length === 0)

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return `${rounded.toFixed(1)}%`
}

const ariaLabel = computed(() => {
  if (isEmpty.value) return `${props.title}：暂无数据`
  const detail = normalized.value.map((item) => `${item.label} ${item.value}${props.unit} ${formatPercent(item.percent)}`).join('，')
  return `${props.title}：共 ${props.total}${props.unit}，${detail}`
})
</script>

<template>
  <article class="asset-card" :aria-label="title">
    <header class="asset-head">
      <div>
        <p class="asset-kicker">DATA ASSET</p>
        <h3 class="asset-title">{{ title }}</h3>
        <p v-if="subtitle" class="asset-subtitle">{{ subtitle }}</p>
      </div>
      <span class="asset-total">
        <strong>{{ total }}</strong>
        <span>{{ unit }}</span>
      </span>
    </header>

    <div class="asset-body">
      <div class="donut-shell">
        <svg class="donut" viewBox="0 0 200 200" role="img" :aria-label="ariaLabel">
          <circle cx="100" cy="100" :r="RADIUS" class="donut-track" :stroke-width="STROKE" fill="none" />
          <template v-if="!isEmpty">
            <circle
              v-for="item in normalized"
              :key="item.label"
              cx="100"
              cy="100"
              :r="RADIUS"
              fill="none"
              :stroke="item.color"
              :stroke-width="STROKE"
              :stroke-dasharray="item.dashArray"
              :stroke-dashoffset="item.dashOffset"
              transform="rotate(-90 100 100)"
            >
              <title>{{ item.label }}：{{ item.value }}{{ unit }}（{{ formatPercent(item.percent) }}）</title>
            </circle>
          </template>
          <text x="100" y="94" text-anchor="middle" class="donut-center-value">{{ isEmpty ? '—' : total }}</text>
          <text x="100" y="118" text-anchor="middle" class="donut-center-label">{{ isEmpty ? '暂无数据' : unit }}</text>
        </svg>
      </div>

      <div class="asset-legend" aria-label="占比明细">
        <p v-if="isEmpty" class="asset-empty">{{ emptyText }}</p>
        <ul v-else class="legend-list">
          <li v-for="item in normalized" :key="item.label" class="legend-item">
            <span class="legend-dot" :style="{ backgroundColor: item.color }" aria-hidden="true" />
            <span class="legend-label">{{ item.label }}</span>
            <span class="legend-count">{{ item.value }}{{ unit }}</span>
            <span class="legend-percent">{{ formatPercent(item.percent) }}</span>
          </li>
        </ul>
      </div>
    </div>
  </article>
</template>

<style scoped>
.asset-card {
  box-sizing: border-box;
  padding: 22px 24px 20px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.88);
  box-shadow: 0 12px 30px rgba(39, 75, 59, 0.05);
}

.asset-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.asset-kicker {
  margin: 0 0 5px;
  color: #8b9b91;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
}

.asset-title {
  margin: 0;
  color: #20322b;
  font-family: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.35;
}

.asset-subtitle {
  margin: 5px 0 0;
  color: #7b8d82;
  font-size: 11.5px;
  line-height: 1.7;
}

.asset-total {
  display: inline-flex;
  flex: none;
  align-items: baseline;
  gap: 4px;
  padding: 6px 12px;
  border: 1px solid rgba(126, 189, 164, 0.32);
  border-radius: 999px;
  background: rgba(241, 248, 244, 0.9);
  color: #4b7b66;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
}

.asset-total strong {
  font-size: 15px;
}

.asset-total span {
  font-size: 10.5px;
}

.asset-body {
  display: grid;
  grid-template-columns: minmax(150px, 190px) minmax(0, 1fr);
  align-items: center;
  gap: 18px;
}

.donut-shell {
  width: 100%;
  max-width: 190px;
  margin: 0 auto;
}

.donut {
  display: block;
  width: 100%;
  height: auto;
}

.donut-track {
  stroke: rgba(70, 104, 91, 0.12);
}

.donut-center-value {
  fill: #20322b;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: 24px;
  font-weight: 600;
}

.donut-center-label {
  fill: #7b8d82;
  font-size: 11px;
  letter-spacing: 0.08em;
}

.asset-legend {
  min-width: 0;
}

.asset-empty {
  margin: 0;
  padding: 18px 16px;
  border: 1px dashed rgba(70, 104, 91, 0.2);
  border-radius: 12px;
  background: rgba(247, 251, 245, 0.6);
  color: #7b8d82;
  font-size: 12px;
  line-height: 1.8;
  text-align: center;
}

.legend-list {
  display: grid;
  gap: 9px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.legend-item {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(247, 251, 245, 0.68);
}

.legend-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.legend-label {
  overflow: hidden;
  color: #3f5a4c;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.legend-count {
  color: #5f7669;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: 11px;
}

.legend-percent {
  min-width: 48px;
  color: #2f5f4a;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  text-align: right;
}

@media (max-width: 760px) {
  .asset-body {
    grid-template-columns: 1fr;
  }

  .donut-shell {
    max-width: 170px;
  }
}
</style>
