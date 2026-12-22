<!--
  模块：框架脚手架首页（HomeView，T02）
  职责：展示后端连通性、冻结参数与下一步步骤；提供重新检测按钮与品牌首屏入口（/）。
  边界：不含登录/标注业务；仅为脚手架验收页面（现挂 /scaffold）；品牌首屏在 LandingView。
  关联：tasks T02；ADR-0006。
-->
<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { CircleCheckFilled, Connection, Refresh, WarningFilled } from '@element-plus/icons-vue'
import { useHealthStore } from '../stores/health'

const store = useHealthStore()

const params = computed(() => {
  const fp = store.meta?.frozenParams
  if (!fp) return []
  return [
    { label: '每分段独立标注人数', value: `${fp.requiredAnnotationsPerSegment} 人` },
    { label: '审核抽检比例', value: `${Math.round(fp.reviewSampleRate * 100)}%` },
    { label: '聚合策略', value: fp.aggregationStrategy },
    { label: '集群大小', value: `${fp.clusterSegmentSize} 段 / 集群` },
    { label: '集群锁租约', value: `${fp.lockLeaseMinutes} 分钟` },
    { label: '离职数据保留', value: `${fp.dataRetentionDays} 天` },
  ]
})

const updatedAt = computed(() => {
  if (!store.health?.time) return ''
  return new Date(store.health.time).toLocaleString('zh-CN', { hour12: false })
})

onMounted(() => {
  void store.refresh()
})
</script>

<template>
  <div class="page">
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <div class="brand-mark">9</div>
          <div>
            <div class="brand-name">Nine Axis Label</div>
            <div class="brand-sub">犬类行为视频标注管理系统</div>
          </div>
        </div>
        <div class="topbar-tools">
          <RouterLink to="/" class="landing-link">新首页预览 <span aria-hidden="true">→</span></RouterLink>
          <el-tag type="primary" effect="plain" round>框架脚手架 · 阶段 0</el-tag>
        </div>
      </div>
    </header>

    <main class="content">
      <section class="hero">
        <p class="eyebrow">FRAMEWORK SCAFFOLD</p>
        <h1>先把地基跑通，再长出业务。</h1>
        <p class="lede">
          Vue 3 + Element Plus 前端已与 Fastify + TypeScript 后端连通。本轮不接数据库，先验证开发链路、共享契约与构建测试。
        </p>
      </section>

      <div class="grid">
        <el-card class="panel" shadow="never">
          <template #header>
            <div class="card-head">
              <div class="card-title">
                <el-icon :size="18"><Connection /></el-icon>
                <span>后端连通性</span>
              </div>
              <span class="card-hint">GET /api/health</span>
            </div>
          </template>

          <div v-if="store.loading && !store.health" class="state-block">
            <el-skeleton :rows="3" animated />
          </div>

          <div v-else-if="store.error" class="state-block">
            <el-alert
              type="error"
              :closable="false"
              show-icon
              title="后端暂不可达"
              :description="store.error"
            />
            <p class="hint">请确认 `pnpm dev` 已启动 API（默认 http://127.0.0.1:3000）。</p>
          </div>

          <template v-else-if="store.health">
            <div class="status-row">
              <el-icon class="status-icon ok" :size="26"><CircleCheckFilled /></el-icon>
              <div>
                <div class="status-title">后端服务正常</div>
                <div class="status-sub">{{ store.health.service }} · {{ store.health.stage }}</div>
              </div>
              <el-tag type="success" effect="light" round>{{ store.health.status }}</el-tag>
            </div>
            <div class="meta-row">
              <span>最近检测</span>
              <span>{{ updatedAt }}</span>
            </div>
          </template>

          <el-button
            class="refresh-btn"
            type="primary"
            :icon="Refresh"
            :loading="store.loading"
            @click="store.refresh()"
          >
            重新检测
          </el-button>
        </el-card>

        <el-card class="panel" shadow="never">
          <template #header>
            <div class="card-head">
              <div class="card-title">
                <el-icon :size="18"><CircleCheckFilled /></el-icon>
                <span>已冻结参数</span>
              </div>
              <span class="card-hint">GET /api/meta · shared</span>
            </div>
          </template>

          <div v-if="store.error" class="state-block">
            <el-alert
              type="warning"
              :closable="false"
              show-icon
              title="元信息暂不可用"
              description="等待后端连通后自动显示冻结参数。"
            />
          </div>

          <el-descriptions v-else-if="params.length" :column="1" border class="params">
            <el-descriptions-item v-for="item in params" :key="item.label" :label="item.label">
              <span class="param-value">{{ item.value }}</span>
            </el-descriptions-item>
          </el-descriptions>

          <el-skeleton v-else :rows="5" animated />
        </el-card>
      </div>

      <el-card class="next-card" shadow="never">
        <template #header>
          <div class="card-head">
            <div class="card-title">
              <el-icon :size="18"><WarningFilled /></el-icon>
              <span>本轮边界与下一步</span>
            </div>
            <span class="card-hint">T01 + T02 · 2026-12-18</span>
          </div>
        </template>
        <el-steps :active="1" align-center finish-status="success">
          <el-step title="框架连通" description="已就绪：Vue + Element Plus / Fastify + TS" />
          <el-step title="数据模型" description="T03：本机 PostgreSQL 16 + Prisma（不用 Docker）" />
          <el-step title="标注闭环" description="T04–T12：鉴权、集群锁、工具台、聚合、审核、导出" />
        </el-steps>
      </el-card>

      <p class="footnote">
        本轮未安装数据库 / Docker / Redis / nginx；Git 指令由用户操控，AI 不执行 git 命令。
      </p>
    </main>
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.topbar {
  background: rgba(255, 255, 255, 0.86);
  border-bottom: 1px solid var(--line);
  backdrop-filter: blur(12px);
}

.topbar-inner {
  max-width: 1120px;
  margin: 0 auto;
  padding: 14px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.topbar-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
}

.landing-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 14px;
  border: 1px solid #cfe0df;
  border-radius: 999px;
  background: linear-gradient(135deg, #f4fbf7, #eef8f3);
  color: #315e4d;
  font-size: 13px;
  text-decoration: none;
  transition: border-color 0.2s ease, background 0.2s ease, transform 0.2s ease;
}

.landing-link:hover {
  border-color: #9dc9b7;
  background: #f8fdf9;
  transform: translateY(-1px);
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.brand-mark {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  color: #fff;
  font-size: 20px;
  font-weight: 700;
  background: linear-gradient(135deg, #2563eb, #0ea5e9);
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.25);
}

.brand-name {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.brand-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--muted);
}

.content {
  width: min(1120px, calc(100% - 48px));
  margin: 0 auto;
  padding: 42px 0 28px;
  flex: 1;
}

.hero {
  margin-bottom: 26px;
}

.eyebrow {
  margin: 0 0 10px;
  color: #2563eb;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.14em;
}

.hero h1 {
  margin: 0;
  font-size: clamp(28px, 4vw, 40px);
  line-height: 1.18;
  letter-spacing: -0.02em;
}

.lede {
  max-width: 760px;
  margin: 14px 0 0;
  color: var(--muted);
  font-size: 15px;
  line-height: 1.8;
}

.grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
}

.panel,
.next-card {
  border-radius: 14px;
  border: 1px solid var(--line);
  background: var(--surface);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.04);
}

.panel :deep(.el-card__header),
.next-card :deep(.el-card__header) {
  padding: 16px 20px;
  border-bottom-color: var(--line);
}

.panel :deep(.el-card__body) {
  padding: 20px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 650;
}

.card-hint {
  color: #94a3b8;
  font-size: 12px;
  font-family: Consolas, 'Cascadia Code', monospace;
}

.status-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 0 16px;
}

.status-icon.ok {
  color: #16a34a;
}

.status-title {
  font-size: 17px;
  font-weight: 650;
}

.status-sub {
  margin-top: 3px;
  color: var(--muted);
  font-size: 13px;
  word-break: break-all;
}

.status-row .el-tag {
  margin-left: auto;
}

.meta-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-top: 1px dashed var(--line);
  color: var(--muted);
  font-size: 13px;
}

.refresh-btn {
  width: 100%;
  margin-top: 8px;
}

.state-block {
  min-height: 126px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
}

.hint {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
}

.params :deep(.el-descriptions__label) {
  width: 148px;
  color: #52627a;
  background: #f8fafc;
}

.param-value {
  font-weight: 600;
  font-family: Consolas, 'Cascadia Code', monospace;
}

.next-card {
  margin-top: 18px;
}

.next-card :deep(.el-card__body) {
  padding: 22px 20px 16px;
}

.footnote {
  margin: 18px 0 0;
  color: #94a3b8;
  font-size: 12px;
  text-align: center;
}

@media (max-width: 900px) {
  .grid {
    grid-template-columns: 1fr;
  }

  .content {
    padding-top: 28px;
  }
}

@media (max-width: 560px) {
  .topbar-inner {
    padding: 12px 16px;
  }

  .content {
    width: calc(100% - 28px);
  }

  .brand-sub {
    display: none;
  }

  .card-hint {
    display: none;
  }
}
</style>
