<!--
  模块：抄送标注管理员处理页（/app/review · 2027-01-02）
  职责：仅 canHandleConfuse 可进入；按待处理/已处理读取 GET /api/admin/annotations，展示数据编号、标注类型、五票分布、管理员终判/处理人/时间；对待办案件预览视频、投票标签并提交 POST 终判。
  边界：不修改五票、不写标注/计票；本轮仅姿态（labelType=0），音频案件接口会拒绝；分页结果不替代后端权限校验，无权限时不发请求。
  关联：AppShell.vue、router/index.ts、routes/admin-annotations.ts、stores/auth.ts；ADR-0022。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, onMounted, ref } from 'vue'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'

type ReviewStatus = 'pending' | 'handled'

interface ReviewVote {
  slotNo: number
  label: string
  annotatedAt: string
}

interface ReviewVoteSummary {
  label: string
  count: number
}

interface AdminResultSummary {
  adminResultId: string
  labelType: number
  sourceId: string
  finalLabel: string
  handledAt: string
  handledBy: { displayName: string; username: string }
}

interface ReviewCase {
  sourceId: string
  labelType: number
  labelTypeName: string
  isConfuse: boolean
  confuseAt: string | null
  filledSlots: number
  votes: ReviewVote[]
  voteSummary: ReviewVoteSummary[]
  videoId: number
  rawVideo: string
  startSeconds: number
  endSeconds: number
  playUrl: string
  adminResult: AdminResultSummary | null
}

interface ReviewListResponse {
  labels: string[]
  total: number
  page: number
  pageSize: number
  items: ReviewCase[]
}

const auth = useAuthStore()
const canHandle = computed(() => auth.user?.permissions.canHandleConfuse === true)
const status = ref<ReviewStatus>('pending')
const page = ref(1)
const pageSize = 20
const total = ref(0)
const items = ref<ReviewCase[]>([])
const labels = ref<string[]>([])
const loading = ref(false)
const error = ref('')
const selectedId = ref<string | null>(null)
const selected = computed(() => items.value.find((item) => item.sourceId === selectedId.value) ?? null)
const choice = ref<string | null>(null)
const submitting = ref(false)
const actionError = ref('')
const actionNotice = ref('')
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

function errorMessage(cause: unknown, fallback: string): string {
  if (axios.isAxiosError(cause)) {
    const payload = cause.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (!cause.response) return '无法连接后端，请确认 API 服务已启动。'
  }
  return fallback
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

function formatSeconds(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '')
}

function voteSummaryText(item: ReviewCase): string {
  return item.voteSummary.map((entry) => `${entry.label}×${entry.count}`).join(' · ')
}

async function loadCases(): Promise<void> {
  if (!canHandle.value) return
  loading.value = true
  error.value = ''
  try {
    const response = await http.get<ReviewListResponse>('/admin/annotations', {
      params: { labelType: 0, status: status.value, page: page.value, pageSize },
    })
    items.value = response.data.items
    labels.value = response.data.labels
    total.value = response.data.total
    if (selectedId.value && !items.value.some((item) => item.sourceId === selectedId.value)) {
      selectedId.value = null
    }
  } catch (cause) {
    items.value = []
    total.value = 0
    error.value = errorMessage(cause, '抄送列表加载失败，请稍后重试。')
  } finally {
    loading.value = false
  }
}

function switchStatus(next: ReviewStatus): void {
  if (status.value === next && page.value === 1) return
  status.value = next
  page.value = 1
  selectedId.value = null
  choice.value = null
  actionError.value = ''
  actionNotice.value = ''
  void loadCases()
}

function selectCase(item: ReviewCase): void {
  selectedId.value = item.sourceId
  choice.value = null
  actionError.value = ''
  actionNotice.value = ''
}

async function changePage(delta: number): Promise<void> {
  const next = page.value + delta
  if (next < 1 || next > pageCount.value) return
  page.value = next
  selectedId.value = null
  choice.value = null
  await loadCases()
}

async function submitDecision(): Promise<void> {
  const item = selected.value
  const finalLabel = choice.value
  if (!item || !finalLabel || submitting.value) return
  submitting.value = true
  actionError.value = ''
  actionNotice.value = ''
  try {
    await http.post('/admin/annotations', {
      labelType: item.labelType,
      sourceId: item.sourceId,
      finalLabel,
    })
    // 处理后切到已处理并尝试继续显示该案件，让管理员立即看到落表的终判。
    status.value = 'handled'
    page.value = 1
    selectedId.value = item.sourceId
    choice.value = null
    actionNotice.value = '终判已保存，原始五票保持不变。'
    await loadCases()
  } catch (cause) {
    actionError.value = errorMessage(cause, '终判保存失败，请稍后重试。')
    await loadCases()
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  if (canHandle.value) void loadCases()
})
</script>

<template>
  <section class="review-page" aria-labelledby="review-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />ADMIN REVIEW · 抄送处理</p>
        <h1 id="review-title">抄送终判</h1>
        <p class="page-lead">只处理五人无多数（最高众数 ≤2）的抄送案件；管理员终判写入独立表，不修改五票、不等于第六票。</p>
      </div>
      <span class="type-badge">当前仅姿态</span>
    </div>

    <section v-if="!canHandle" class="state-card state-card--denied" role="alert">
      <h2>当前账号不能处理抄送标注</h2>
      <p>需要超级管理员在“个人主页 → 我的权限”开启“处理抄送标注”。</p>
    </section>

    <template v-else>
      <div class="toolbar">
        <div class="tabs" role="tablist" aria-label="抄送案件状态">
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ 'is-active': status === 'pending' }"
            :aria-selected="status === 'pending'"
            @click="switchStatus('pending')"
          >
            待处理
          </button>
          <button
            type="button"
            role="tab"
            class="tab"
            :class="{ 'is-active': status === 'handled' }"
            :aria-selected="status === 'handled'"
            @click="switchStatus('handled')"
          >
            已处理
          </button>
        </div>
        <button type="button" class="refresh" :disabled="loading" @click="loadCases">{{ loading ? '加载中…' : '刷新' }}</button>
      </div>

      <p v-if="actionNotice" class="notice" role="status">{{ actionNotice }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>

      <div class="review-layout">
        <section class="list-card" aria-label="抄送案件列表">
          <div v-if="loading && items.length === 0" class="state-line" role="status">正在读取抄送案件…</div>
          <div v-else-if="!error && items.length === 0" class="state-line">
            {{ status === 'pending' ? '当前没有待处理的抄送案件。' : '还没有已处理的抄送案件。' }}
          </div>
          <div v-else-if="items.length > 0" class="table-scroll">
            <table class="case-table">
              <thead>
                <tr>
                  <th scope="col">数据编号</th>
                  <th scope="col">标注类型</th>
                  <th scope="col">五票分布</th>
                  <th scope="col">{{ status === 'pending' ? '抄送时间' : '管理员终判' }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="item in items"
                  :key="item.sourceId"
                  :class="{ 'is-selected': item.sourceId === selectedId }"
                  tabindex="0"
                  :aria-label="`查看数据编号 ${item.sourceId}`"
                  @click="selectCase(item)"
                  @keydown.enter.prevent="selectCase(item)"
                >
                  <td class="cell-id" :title="item.sourceId">{{ item.sourceId }}</td>
                  <td><span class="type-pill">{{ item.labelTypeName }}</span></td>
                  <td>{{ voteSummaryText(item) }}</td>
                  <td>
                    <template v-if="item.adminResult">
                      <strong>{{ item.adminResult.finalLabel }}</strong>
                      <span class="subline">{{ item.adminResult.handledBy.displayName }}</span>
                    </template>
                    <template v-else>{{ formatTime(item.confuseAt) }}</template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="state-line">暂无可显示的案件。</div>
          <footer class="pager">
            <span>共 {{ total }} 件 · 第 {{ page }} / {{ pageCount }} 页</span>
            <div class="pager-buttons">
              <button type="button" :disabled="page <= 1 || loading" @click="changePage(-1)">上一页</button>
              <button type="button" :disabled="page >= pageCount || loading" @click="changePage(1)">下一页</button>
            </div>
          </footer>
        </section>

        <aside class="detail-card" aria-label="案件详情">
          <div v-if="!selected" class="state-line state-line--detail">从左侧选择一条抄送案件查看五票并处理。</div>
          <template v-else>
            <header class="detail-head">
              <div>
                <p class="detail-kicker">CASE · {{ selected.labelTypeName }}</p>
                <h2>{{ selected.sourceId }}</h2>
              </div>
              <span class="status-pill" :class="{ 'is-done': selected.adminResult !== null }">
                {{ selected.adminResult ? '已终判' : '待处理' }}
              </span>
            </header>

            <video
              :key="selected.videoId"
              class="case-video"
              controls
              preload="metadata"
              :src="selected.playUrl"
            >
              当前浏览器无法播放该案件视频。
            </video>
            <p class="video-meta">
              video_id {{ selected.videoId }} · {{ selected.rawVideo }} ·
              {{ formatSeconds(selected.startSeconds) }}–{{ formatSeconds(selected.endSeconds) }} 秒
            </p>

            <div class="votes-box">
              <h3>五票原始结果</h3>
              <ol class="vote-list">
                <li v-for="vote in selected.votes" :key="vote.slotNo">
                  <span class="vote-slot">labeler_{{ vote.slotNo }}</span>
                  <strong>{{ vote.label }}</strong>
                </li>
              </ol>
              <p class="vote-distribution">票数分布：{{ voteSummaryText(selected) }}</p>
            </div>

            <div v-if="selected.adminResult" class="final-box">
              <p class="final-kicker">ADMIN FINAL</p>
              <h3>{{ selected.adminResult.finalLabel }}</h3>
              <p>处理人：{{ selected.adminResult.handledBy.displayName }}（{{ selected.adminResult.handledBy.username }}）</p>
              <p>处理时间：{{ formatTime(selected.adminResult.handledAt) }}</p>
              <p class="final-lock">终判已冻结，本轮不支持改判；五票保持原样。</p>
            </div>

            <form v-else class="decision-form" @submit.prevent="submitDecision">
              <h3>选择管理员终判</h3>
              <div class="label-grid" role="group" aria-label="管理员终判标签">
                <button
                  v-for="label in labels"
                  :key="label"
                  type="button"
                  class="label-chip"
                  :class="{ 'is-active': choice === label }"
                  :aria-pressed="choice === label"
                  :disabled="submitting"
                  @click="choice = label"
                >
                  {{ label }}
                </button>
              </div>
              <button type="submit" class="submit-button" :disabled="choice === null || submitting">
                {{ submitting ? '提交中…' : '提交终判' }}
              </button>
              <p class="form-hint">提交后终判立即冻结，五票与计件保持不变。</p>
            </form>
          </template>
        </aside>
      </div>
    </template>
  </section>
</template>

<style scoped>
.review-page {
  --ink: #20322b;
  --ink-soft: #5b7165;
  --line: rgba(70, 104, 91, 0.14);
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  width: min(1160px, calc(100% - 48px));
  margin: 0 auto;
  padding: 34px 0 80px;
  color: var(--ink);
  font-family: var(--sans);
}

.page-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 22px;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 9px;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.13em;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c59a5b;
}

h1, h2, h3 {
  margin: 0;
  font-family: var(--serif);
  font-weight: 700;
}

h1 {
  font-size: clamp(2rem, 4vw, 2.8rem);
  letter-spacing: 0.015em;
}

.page-lead {
  max-width: 760px;
  margin: 9px 0 0;
  color: var(--ink-soft);
  font-size: 13px;
  line-height: 1.8;
}

.type-badge {
  flex: none;
  padding: 6px 12px;
  border: 1px solid rgba(197, 154, 91, 0.32);
  border-radius: 999px;
  background: rgba(253, 244, 224, 0.8);
  color: #8c6b3e;
  font-size: 11px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.tabs {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: rgba(255, 254, 249, 0.76);
}

.tab {
  padding: 8px 18px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #697d71;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.tab.is-active {
  background: rgba(126, 189, 164, 0.26);
  color: #22513f;
  font-weight: 600;
}

.refresh {
  padding: 8px 14px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: #fffef9;
  color: #456757;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.refresh:disabled, .pager button:disabled {
  opacity: 0.45;
  cursor: wait;
}

.notice, .error {
  margin: 0 0 12px;
  padding: 10px 13px;
  border-radius: 11px;
  font-size: 12px;
  line-height: 1.7;
}

.notice {
  border: 1px solid rgba(93, 156, 124, 0.28);
  background: rgba(236, 250, 242, 0.82);
  color: #2d6d52;
}

.error {
  border: 1px solid rgba(190, 92, 74, 0.3);
  background: #fff7f4;
  color: #a04b3c;
}

.review-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.18fr) minmax(310px, 0.82fr);
  gap: 18px;
  align-items: start;
}

.list-card, .detail-card, .state-card {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.9);
  box-shadow: 0 14px 34px rgba(39, 75, 59, 0.07);
}

.detail-card {
  position: sticky;
  top: 92px;
  padding: 18px;
}

.table-scroll {
  overflow-x: auto;
}

.case-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.case-table th {
  padding: 13px 14px;
  border-bottom: 1px solid var(--line);
  color: #819287;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-align: left;
  white-space: nowrap;
}

.case-table td {
  padding: 13px 14px;
  border-bottom: 1px solid rgba(70, 104, 91, 0.09);
  color: #334d40;
  line-height: 1.65;
  vertical-align: top;
}

.case-table tbody tr {
  cursor: pointer;
  outline: none;
  transition: background-color 0.16s ease;
}

.case-table tbody tr:hover, .case-table tbody tr:focus-visible {
  background: rgba(126, 189, 164, 0.1);
}

.case-table tbody tr.is-selected {
  background: rgba(126, 189, 164, 0.17);
}

.case-table tbody tr:last-child td {
  border-bottom: 0;
}

.cell-id {
  max-width: 210px;
  overflow-wrap: anywhere;
  font-family: var(--mono);
  font-size: 10.5px;
  color: #6a7e72 !important;
}

.type-pill, .status-pill {
  display: inline-flex;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(225, 232, 226, 0.8);
  color: #62766a;
  font-size: 10.5px;
  white-space: nowrap;
}

.status-pill.is-done {
  background: rgba(213, 239, 222, 0.9);
  color: #34735a;
}

.subline {
  display: block;
  color: #8b9b91;
  font-size: 10.5px;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-top: 1px solid var(--line);
  color: #7c8e83;
  font-size: 11px;
}

.pager-buttons {
  display: flex;
  gap: 6px;
}

.pager button {
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  color: #496658;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.state-line {
  padding: 42px 20px;
  color: #7d8f84;
  font-size: 12.5px;
  line-height: 1.8;
  text-align: center;
}

.state-line--detail {
  padding: 60px 20px;
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.detail-kicker {
  margin: 0 0 5px;
  color: #8a9a90;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
}

.detail-head h2 {
  font-size: 17px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.case-video {
  display: block;
  width: 100%;
  max-height: 250px;
  border-radius: 12px;
  background: #15231d;
}

.video-meta {
  margin: 7px 0 0;
  color: #839388;
  font-size: 10.5px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.votes-box, .final-box, .decision-form {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed rgba(70, 104, 91, 0.2);
}

.votes-box h3, .final-box h3, .decision-form h3 {
  margin-bottom: 9px;
  font-size: 15px;
}

.vote-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.vote-list li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  background: rgba(246, 250, 245, 0.9);
  font-size: 12px;
}

.vote-slot {
  color: #8b9c92;
  font-family: var(--mono);
  font-size: 9.5px;
}

.vote-distribution {
  margin: 9px 0 0;
  color: #586d60;
  font-size: 11.5px;
  line-height: 1.7;
}

.final-box {
  padding: 14px;
  border: 1px solid rgba(197, 154, 91, 0.34);
  border-radius: 13px;
  background: rgba(253, 246, 230, 0.7);
}

.final-kicker {
  margin: 0 0 4px;
  color: #9a7b4f;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
}

.final-box h3 {
  margin-bottom: 6px;
  font-size: 24px;
  color: #2d503d;
}

.final-box p {
  margin: 3px 0 0;
  color: #6d604a;
  font-size: 11.5px;
  line-height: 1.7;
}

.final-box .final-lock {
  margin-top: 9px;
  color: #8d7754;
}

.label-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.label-chip {
  padding: 7px 12px;
  border: 1px solid rgba(70, 104, 91, 0.18);
  border-radius: 999px;
  background: #fffef9;
  color: #4e6658;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.label-chip.is-active {
  border-color: #3f7d61;
  background: rgba(126, 189, 164, 0.3);
  color: #1f4f3b;
  font-weight: 600;
}

.label-chip:disabled {
  cursor: wait;
  opacity: 0.6;
}

.submit-button {
  width: 100%;
  margin-top: 13px;
  padding: 10px 14px;
  border: 0;
  border-radius: 11px;
  background: #2e604b;
  color: #fffdf6;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.submit-button:disabled {
  cursor: wait;
  opacity: 0.5;
}

.form-hint {
  margin: 8px 0 0;
  color: #8a9a90;
  font-size: 10.5px;
  line-height: 1.7;
}

.state-card {
  padding: 28px;
}

.state-card h2 {
  font-size: 20px;
}

.state-card p {
  margin: 8px 0 0;
  color: var(--ink-soft);
  font-size: 12.5px;
  line-height: 1.8;
}

.case-table tbody tr:focus-visible, .tab:focus-visible, .refresh:focus-visible, .pager button:focus-visible, .label-chip:focus-visible, .submit-button:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

@media (max-width: 920px) {
  .review-layout {
    grid-template-columns: 1fr;
  }

  .detail-card {
    position: static;
  }
}

@media (max-width: 620px) {
  .review-page {
    width: min(100% - 32px, 1160px);
    padding-top: 24px;
  }

  .page-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }

  .vote-list {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .case-table tbody tr {
    transition: none;
  }
}
</style>
