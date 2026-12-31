<!--
  模块：CSV 切分计划页（/app/data/import，CSV 切分计划 · 2026-12-28）
  职责：仅 can_import_split 用户可用；上传 CSV、指定视频文件夹与输出文件夹，异步扫描生成计划，在同一页审阅并确认执行，最后显示 txt/data_pose/data_video 结果。
  边界：本页不写文件/数据库，全部通过 /api/split-plans；只读展示计划与窗口；窗长 1–10 秒可选；不渲染视频、不提供实体切片。
  关联：router/index.ts、profilePermissions.ts、views/AppPermissionsView.vue、AppPoseView.vue、splitPlan.ts、apps/api/src/routes/split-plans.ts。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'
import type { SplitPetSize, SplitPublicPlan, SplitRejection, SplitWindow } from '../splitPlan'

const auth = useAuthStore()
const canImport = computed(() => auth.user?.permissions.canImportSplit ?? false)

const loadingInitial = ref(true)
const loadError = ref('')
const pollError = ref('')
const actionError = ref('')
const formError = ref('')
const submitting = ref(false)
const confirming = ref(false)
const cancelling = ref(false)
const current = ref<SplitPublicPlan | null>(null)
const showNewForm = ref(false)
const acknowledged = ref(false)

const selectedFile = ref<File | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const videoDir = ref('')
const outputDir = ref('')
const windowSeconds = ref(2)
const slotCount = computed(() => windowSeconds.value * 60)
const minValidRows = computed(() => Math.ceil((slotCount.value * 100) / 120))
const ignoreMismatchedVideos = ref(true)
// 仅本页发起/确认过的计划才允许展示 completed 结果；重新登录或刷新时不回显上次完成结果。
const allowCompleted = ref(false)

// 与后端 parseSourceFilename 保持一致的命名规范：{宠物名}_{small|large}_{14位时间}.csv
const SOURCE_NAME_RE = /^([A-Za-z][A-Za-z0-9_-]{0,31})_(small|large)_(20\d{12})(?:_[A-Za-z0-9]+)?\.csv$/i
const groupPreview = computed(() => {
  const match = SOURCE_NAME_RE.exec(selectedFile.value?.name.trim() ?? '')
  if (!match) return null
  const size = (match[2] ?? '').toLowerCase() as SplitPetSize
  return { pet: match[1] ?? '', size, name: `${match[1]}_${size}` }
})

const windows = ref<SplitWindow[]>([])
const windowsTotal = ref(0)
const windowsPage = ref(1)
const windowsPageSize = 50
const windowsLoading = ref(false)
const windowsError = ref('')

let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollingPlanId: string | null = null

const showForm = computed(() => showNewForm.value || (!loadingInitial.value && !current.value))
const plan = computed(() => current.value?.plan ?? null)
const warnings = computed(() => plan.value?.warnings ?? [])
const isBusy = computed(() => current.value?.status === 'scanning' || current.value?.status === 'executing')
const totalWindowPages = computed(() => Math.max(1, Math.ceil(windowsTotal.value / windowsPageSize)))

function isAbsoluteServerPath(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value.trim())
}

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { message?: unknown; details?: unknown } | undefined
    if (data && Array.isArray(data.details) && data.details.length > 0) {
      return `${typeof data.message === 'string' ? data.message : fallback}：${data.details.slice(0, 4).join('；')}`
    }
    if (typeof data?.message === 'string' && data.message.length > 0) return data.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动'
  }
  return error instanceof Error && error.message ? error.message : fallback
}

function fileSizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/** 与后端一致的固定 UTC+8 CST 显示。 */
function formatCst(ms: number): string {
  const date = new Date(ms + 8 * 60 * 60 * 1000)
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`
}

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(3)} 秒`
}

function delimiterLabel(value: string): string {
  if (value === '\t') return 'Tab'
  if (value === ',') return '逗号'
  if (value === ';') return '分号'
  return value
}

function startSourceLabel(value: string): string {
  if (value === 'video_starts') return 'video_starts.csv'
  if (value === 'filename') return '文件名 14 位时间'
  if (value === 'creation_time') return 'creation_time'
  return '无'
}

function rejectionLabel(rejection: SplitRejection): string {
  if (rejection.reason === 'empty') return '空窗'
  if (rejection.reason === 'invalid_rows') return '含无效行'
  if (rejection.reason === 'lt100') return '有效行 <100'
  return '无完整视频覆盖'
}

function qualityLabel(value: string): string {
  if (value === 'ok') return 'ok'
  if (value === 'pad') return 'pad · 少量缺失'
  return 'short · 缺口较多'
}

function petSizeLabel(value: string): string {
  return value === 'small' ? '小体型' : '大体型'
}

function planWarningsText(planValue: SplitPublicPlan | null): string {
  return planValue?.plan?.warnings.length ? '该计划有需要确认的警告或剔除项。' : ''
}

function fileChanged(event: Event): void {
  const input = event.target as HTMLInputElement
  selectedFile.value = input.files?.[0] ?? null
  formError.value = ''
}

function startNewSplit(): void {
  stopPolling()
  allowCompleted.value = false
  showNewForm.value = true
  actionError.value = ''
  pollError.value = ''
  formError.value = ''
  acknowledged.value = false
  windows.value = []
  windowsTotal.value = 0
  windowsError.value = ''
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  pollingPlanId = null
}

function schedulePoll(planId: string): void {
  if (pollingPlanId !== planId) {
    stopPolling()
    pollingPlanId = planId
  }
  if (pollTimer !== null) return
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollPlan(planId)
  }, 700)
}

async function loadWindows(page: number): Promise<void> {
  const id = current.value?.planId
  if (!id) return
  windowsLoading.value = true
  windowsError.value = ''
  try {
    const response = await http.get<{ total: number; page: number; pageSize: number; items: SplitWindow[] }>(
      `/split-plans/${id}/windows`,
      { params: { page, pageSize: windowsPageSize } },
    )
    if (current.value?.planId !== id) return
    windows.value = response.data.items
    windowsTotal.value = response.data.total
    windowsPage.value = response.data.page
  } catch (error) {
    windowsError.value = errorMessage(error, '读取窗口列表失败')
  } finally {
    windowsLoading.value = false
  }
}

function applyPlan(next: SplitPublicPlan | null): void {
  const previousId = current.value?.planId
  current.value = next
  if (!next) {
    stopPolling()
    return
  }
  if (next.planId !== previousId) {
    acknowledged.value = false
    windows.value = []
    windowsTotal.value = 0
    windowsPage.value = 1
    windowsError.value = ''
  }
  pollError.value = ''
  if (next.status === 'scanning' || next.status === 'executing') {
    schedulePoll(next.planId)
  } else if (next.status === 'pending_review') {
    stopPolling()
    void loadWindows(1)
  } else {
    stopPolling()
  }
}

async function refreshPlanById(planId: string): Promise<void> {
  const response = await http.get<{ plan: SplitPublicPlan | null }>(`/split-plans/${planId}`)
  applyPlan(response.data.plan)
}

async function loadCurrent(): Promise<void> {
  loadingInitial.value = true
  loadError.value = ''
  try {
    const response = await http.get<{ plan: SplitPublicPlan | null }>('/split-plans/current')
    const plan = response.data.plan
    if (plan && plan.status === 'completed' && !allowCompleted.value) {
      // 刷新/重新登录后不再停留上一次完成的结果，直接回到表单。
      applyPlan(null)
      showNewForm.value = true
      return
    }
    applyPlan(plan)
  } catch (error) {
    loadError.value = errorMessage(error, '读取当前切分计划失败')
  } finally {
    loadingInitial.value = false
  }
}

async function pollPlan(planId: string): Promise<void> {
  if (pollingPlanId !== planId) return
  try {
    const response = await http.get<{ plan: SplitPublicPlan | null }>(`/split-plans/${planId}`)
    if (pollingPlanId !== planId) return
    pollError.value = ''
    applyPlan(response.data.plan)
  } catch (error) {
    if (pollingPlanId !== planId) return
    stopPolling()
    pollError.value = errorMessage(error, '读取计划进度失败')
  }
}

async function retryCurrent(): Promise<void> {
  pollError.value = ''
  if (current.value?.planId) {
    try {
      await refreshPlanById(current.value.planId)
    } catch (error) {
      pollError.value = errorMessage(error, '重试读取状态失败')
    }
  } else {
    await loadCurrent()
  }
}

async function submit(): Promise<void> {
  if (submitting.value) return
  formError.value = ''
  actionError.value = ''
  if (!selectedFile.value) {
    formError.value = '请先选择一个 .csv 文件。'
    return
  }
  if (!selectedFile.value.name.toLowerCase().endsWith('.csv')) {
    formError.value = '只接受 .csv 文件。'
    return
  }
  if (!groupPreview.value) {
    formError.value = 'CSV 文件名必须为 {宠物名}_{small|large}_{14位时间}.csv，例如 qiqi_large_20261228123022.csv。'
    return
  }
  if (!isAbsoluteServerPath(videoDir.value)) {
    formError.value = '视频文件夹请填写服务器上的绝对路径。'
    return
  }
  if (!isAbsoluteServerPath(outputDir.value)) {
    formError.value = '输出文件夹请填写服务器上的绝对路径。'
    return
  }
  submitting.value = true
  try {
    const data = new FormData()
    data.append('videoDir', videoDir.value.trim())
    data.append('outputDir', outputDir.value.trim())
    data.append('windowSeconds', String(windowSeconds.value))
    data.append('ignoreMismatchedVideos', ignoreMismatchedVideos.value ? 'true' : 'false')
    data.append('file', selectedFile.value, selectedFile.value.name)
    const response = await http.post<{ planId: string; status: string }>('/split-plans', data, { timeout: 0 })
    allowCompleted.value = true
    showNewForm.value = false
    acknowledged.value = false
    windows.value = []
    windowsTotal.value = 0
    await refreshPlanById(response.data.planId)
  } catch (error) {
    formError.value = errorMessage(error, '上传或扫描失败，请稍后重试。')
  } finally {
    submitting.value = false
  }
}

async function confirmPlan(): Promise<void> {
  if (confirming.value || !current.value || !plan.value) return
  actionError.value = ''
  if (plan.value.windowCount === 0) {
    actionError.value = '没有任何可执行窗口，不能确认。'
    return
  }
  if (plan.value.warnings.length > 0 && !acknowledged.value) {
    actionError.value = '请先勾选确认已核对警告与剔除项。'
    return
  }
  confirming.value = true
  try {
    await http.post(`/split-plans/${current.value.planId}/confirm`, {
      planHash: plan.value.planHash,
      acknowledgedWarnings: acknowledged.value || plan.value.warnings.length === 0,
    })
    await refreshPlanById(current.value.planId)
  } catch (error) {
    actionError.value = errorMessage(error, '确认执行失败，请稍后重试。')
    if (current.value?.planId) await refreshPlanById(current.value.planId).catch(() => undefined)
  } finally {
    confirming.value = false
  }
}

async function cancelPending(): Promise<void> {
  if (cancelling.value || !current.value) return
  actionError.value = ''
  cancelling.value = true
  try {
    await http.post(`/split-plans/${current.value.planId}/cancel`)
    stopPolling()
    current.value = null
    showNewForm.value = true
    acknowledged.value = false
    windows.value = []
    windowsTotal.value = 0
  } catch (error) {
    actionError.value = errorMessage(error, '取消计划失败，请稍后重试。')
  } finally {
    cancelling.value = false
  }
}

function changeWindowPage(page: number): void {
  if (page < 1 || page > totalWindowPages.value || page === windowsPage.value) return
  void loadWindows(page)
}

onMounted(() => {
  if (canImport.value) void loadCurrent()
  else loadingInitial.value = false
})

onBeforeUnmount(() => stopPolling())
</script>

<template>
  <section class="split-page" aria-labelledby="split-title">
    <header class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />CSV SPLIT PLAN · CSV 切分计划</p>
        <h1 id="split-title">CSV 切分计划</h1>
        <p class="page-lead">
          上传 CSV，扫描视频文件夹，按所选窗长（1–10 秒）生成窗口计划；审阅确认后只输出桌面兼容 txt，并将窗口写入 data_pose、data_video。仅超级管理员可用。
        </p>
      </div>
      <div class="heading-links">
        <RouterLink to="/app/profile/permissions" class="back-link">← 返回权限总览</RouterLink>
        <RouterLink to="/app" class="back-link">返回内部首页</RouterLink>
      </div>
    </header>

    <section v-if="!canImport" class="panel notice-panel" aria-label="无权限提示">
      <p class="panel-index">ACCESS DENIED</p>
      <h2>当前账号没有切分权限</h2>
      <p>需要超级管理员角色，且账号的 <code>can_import_split</code> 为允许。</p>
      <RouterLink to="/app/profile/permissions" class="text-link">查看我的权限 →</RouterLink>
    </section>

    <section v-else-if="loadingInitial" class="panel state-panel" role="status">
      <span class="spinner" aria-hidden="true" />
      <p>正在读取当前切分计划…</p>
    </section>

    <template v-else>
      <p v-if="loadError" class="notice-line is-error" role="alert">{{ loadError }}</p>
      <p v-if="pollError" class="notice-line is-error" role="alert">
        {{ pollError }}
        <button type="button" class="inline-action" @click="retryCurrent">重试读取状态</button>
      </p>

      <form v-if="showForm" class="panel form-panel" novalidate @submit.prevent="submit">
        <div class="panel-heading">
          <div>
            <p class="panel-index">01 · 输入 CSV 与文件夹</p>
            <h2>扫描生成切分计划</h2>
          </div>
          <span class="fixed-window">{{ windowSeconds }} 秒窗</span>
        </div>

        <label class="file-drop" for="split-csv-file">
          <input id="split-csv-file" ref="fileInput" type="file" accept=".csv,text/csv" :disabled="submitting" @change="fileChanged" />
          <span class="file-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 15V4m0 0L8 8m4-4 4 4M5 14.5v4A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-4" />
            </svg>
          </span>
          <span class="file-copy">
            <strong>{{ selectedFile ? selectedFile.name : '选择 CSV 文件' }}</strong>
            <span>{{ selectedFile ? `${fileSizeText(selectedFile.size)} · 点击可更换文件` : '只接受带表头的 CSV；文件名必须是 {宠物名}_{small|large}_{14位时间}.csv' }}</span>
          </span>
        </label>

        <div class="form-grid">
          <label class="field-group" for="split-video-dir">
            <span>视频文件夹（服务器本机绝对路径）</span>
            <input id="split-video-dir" v-model="videoDir" type="text" spellcheck="false" autocomplete="off" placeholder="D:\nine-axis-label-data\videos\qiqi" :disabled="submitting" @input="formError = ''" />
            <small>视频文件名必须与 CSV 同组，例如 qiqi_large_20261228123023.mp4；只扫描顶层，起点优先取文件名 14 位时间，可用 video_starts.csv 覆盖。</small>
          </label>
          <label class="field-group" for="split-output-dir">
            <span>输出根目录（服务器本机绝对路径）</span>
            <input id="split-output-dir" v-model="outputDir" type="text" spellcheck="false" autocomplete="off" placeholder="D:\nine-axis-label-data\split-output" :disabled="submitting" @input="formError = ''" />
            <small>组目录自动创建：输出根\{宠物名}_{体型}\labels_txt\win_*.txt；同组再次切分会跳过重复窗口并续号追加，根目录下会维护 collections.txt。</small>
          </label>
          <label class="field-group" for="split-window-seconds">
            <span>切分窗长（秒）</span>
            <select id="split-window-seconds" v-model.number="windowSeconds" :disabled="submitting">
              <option v-for="seconds in 10" :key="seconds" :value="seconds">{{ seconds }} 秒</option>
            </select>
            <small>可选 1–10 秒；当前为 {{ slotCount }} 槽、至少 {{ minValidRows }} 有效行。窗长与已有组内窗口不同会按新网格追加，不会覆盖。</small>
          </label>
        </div>

        <label class="mismatch-option">
          <input v-model="ignoreMismatchedVideos" type="checkbox" :disabled="submitting" />
          <span>自动跳过文件名与当前组不一致的视频（例如文件夹里混入 qiqi_small_*.mp4）；关闭后遇到不一致会直接失败。</span>
        </label>

        <div class="form-row">
          <div class="rules-note">
            <strong>命名规范（CSV 与视频一致）</strong>
            <span>CSV 如 qiqi_large_20261228123022.csv，视频如 qiqi_large_20261228123023.mp4；宠物名以字母开头，时间 14 位。视频前缀与 CSV 不一致会直接拒绝切分。</span>
          </div>
          <div class="rules-note">
            <strong>当前窗口口径</strong>
            <span>{{ windowSeconds }} 秒窗、{{ windowSeconds }} 秒步长、不重叠；名义 {{ slotCount }} 槽，窗口内所有现存行有效且至少 {{ minValidRows }} 行才保留。缺失槽只做质量标记，不会把后续窗口前移。</span>
          </div>
        </div>
        <p v-if="groupPreview" class="hint">
          识别到组 <strong>{{ groupPreview.name }}</strong>（{{ petSizeLabel(groupPreview.size) }}），将写入
          <code>{{ outputDir.trim() || '输出根目录' }}\{{ groupPreview.name }}\labels_txt\</code>
        </p>

        <p v-if="formError" class="form-message is-error" role="alert">{{ formError }}</p>
        <div class="form-actions">
          <button class="button button--primary" type="submit" :disabled="submitting">
            {{ submitting ? '正在上传并扫描…' : '扫描并生成切分计划' }}
          </button>
          <span class="hint">扫描只生成计划，不写用户输出目录、不写数据库。</span>
        </div>
      </form>

      <template v-else-if="current">
        <section v-if="current.status === 'scanning' || current.status === 'executing'" class="panel state-panel" aria-live="polite">
          <div class="state-heading">
            <span class="spinner" aria-hidden="true" />
            <div>
              <p class="panel-index">{{ current.status === 'scanning' ? 'SCANNING · 正在扫描' : 'EXECUTING · 正在执行' }}</p>
              <h2>{{ current.status === 'scanning' ? '正在解析 CSV 与视频文件…' : '正在切出窗口片段并写入 txt 与数据库…' }}</h2>
            </div>
          </div>
          <dl class="facts">
            <div><dt>CSV</dt><dd>{{ current.originalFilename }}</dd></div>
            <div><dt>计划号</dt><dd class="mono">{{ current.planId }}</dd></div>
            <div><dt>输出文件夹</dt><dd>{{ current.outputDir }}</dd></div>
            <div v-if="current.progress"><dt>进度</dt><dd>{{ current.progress.message }}</dd></div>
          </dl>
          <p class="hint">请保持页面打开；刷新页面会读取服务端状态继续显示。</p>
        </section>

        <section v-else-if="current.status === 'pending_review' && plan" class="panel review-panel" aria-live="polite">
          <div class="panel-heading">
            <div>
              <p class="panel-index">02 · 审阅切分计划</p>
              <h2>{{ plan.source.filename }}</h2>
            </div>
            <span class="status-badge">待确认</span>
          </div>
          <p class="review-lead">
            这是一份已扫描完成的切分计划。确认后才会写入输出目录与数据库，并切出每个窗口的实体切片（clips/）与首帧海报（posters/）；窗口较多时需要等待约 1 分钟。
          </p>

          <div class="summary-grid" aria-label="计划摘要">
            <div><span>将生成 txt</span><strong>{{ plan.windowCount }}</strong><small>labels_txt/win_*.txt</small></div>
            <div><span>将写 data_pose</span><strong>{{ plan.windowCount }}</strong><small>一行一个保留窗口</small></div>
            <div><span>将写 data_video</span><strong>{{ plan.windowCount }}</strong><small>materialized=true</small></div>
            <div><span>被剔除窗口</span><strong>{{ plan.counts.candidateWindows - plan.counts.keptWindows }}</strong><small>详见下方原因</small></div>
          </div>

          <div class="info-grid">
            <div class="info-card">
              <h3>解析口径</h3>
              <dl class="facts">
                <div><dt>编码 / 分隔符</dt><dd>{{ plan.source.encoding }} / {{ delimiterLabel(plan.source.delimiter) }}</dd></div>
                <div><dt>数据行数</dt><dd>{{ plan.source.rowsRead }} 行</dd></div>
                <div><dt>时间列</dt><dd><code>{{ plan.source.timeColumn }}</code> · {{ plan.source.timeFormat }}</dd></div>
                <div><dt>序号列</dt><dd>{{ plan.source.sequenceColumn ?? '未识别（按时间判定）' }}</dd></div>
                <div><dt>无效九轴行</dt><dd>{{ plan.source.rowsWithInvalidAxes }} 行</dd></div>
                <div><dt>窗口 / 门槛</dt><dd>{{ plan.params.windowSeconds }} 秒 · {{ plan.params.slotCount }} 槽 · 至少 {{ plan.params.minValidRows }} 行</dd></div>
                <div><dt>体型</dt><dd>{{ petSizeLabel(plan.params.petSize) }}</dd></div>
                <div><dt>组名</dt><dd>{{ plan.group?.name ?? '未分组（旧计划）' }}</dd></div>
                <div><dt>目标目录</dt><dd class="break">{{ plan.append?.groupDir ?? (plan.group ? `${plan.outputDir}\\${plan.group.name}` : '—') }}</dd></div>
                <div><dt>输出目录</dt><dd class="break">{{ plan.outputDir }}</dd></div>
              </dl>
            </div>
            <div class="info-card">
              <h3>视频清单</h3>
              <div class="mini-table-wrap">
                <table class="mini-table">
                  <thead><tr><th>文件</th><th>起点</th><th>时长</th><th>状态</th></tr></thead>
                  <tbody>
                    <tr v-for="video in plan.videos" :key="video.name">
                      <td class="break">{{ video.name }}</td>
                      <td>
                        {{ video.startMs != null ? formatCst(video.startMs) : '—' }}
                        <small>{{ startSourceLabel(video.startSource) }}</small>
                      </td>
                      <td>{{ formatDuration(video.durationMs) }}</td>
                      <td>
                        <span v-if="video.usable" class="ok-text">可用</span>
                        <span v-else class="bad-text" :title="video.error ?? ''">不可用</span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div v-if="plan.append" class="info-grid">
            <div class="info-card">
              <h3>追加信息</h3>
              <dl class="facts">
                <div><dt>组名</dt><dd>{{ plan.group?.name ?? '—' }}</dd></div>
                <div><dt>目标目录</dt><dd class="break">{{ plan.append.groupDir }}</dd></div>
                <div><dt>组内已有窗口</dt><dd>{{ plan.append.existingWindows }} 个</dd></div>
                <div><dt>跳过重复窗口</dt><dd>{{ plan.append.skippedExistingWindows }} 个</dd></div>
                <div><dt>本次追加窗口</dt><dd>{{ plan.append.newWindows }} 个</dd></div>
                <div><dt>下一个 win_id</dt><dd>{{ plan.append.nextWinId }}</dd></div>
                <div><dt>组内最后窗口结束</dt><dd>{{ plan.append.existingLastEndMs != null ? formatCst(plan.append.existingLastEndMs) : '—' }}</dd></div>
                <div><dt>时间差（首窗 − 组内末窗结束）</dt><dd>{{ plan.append.timeDeltaSeconds == null ? '—' : `${plan.append.timeDeltaSeconds.toFixed(3)} 秒` }}</dd></div>
              </dl>
            </div>
          </div>

          <div v-if="warnings.length > 0" class="warning-box">
            <h3>需要确认的警告与剔除项</h3>
            <ul>
              <li v-for="(warning, index) in warnings" :key="index">{{ warning }}</li>
            </ul>
            <details v-if="plan.rejections.length > 0" class="rejections">
              <summary>查看剔除窗口明细（{{ plan.rejections.length }} 条）</summary>
              <div class="table-wrap">
                <table class="data-table">
                  <thead><tr><th>原因</th><th>窗口</th><th>行数</th><th>说明</th></tr></thead>
                  <tbody>
                    <tr v-for="(rejection, index) in plan.rejections" :key="index">
                      <td>{{ rejectionLabel(rejection) }}</td>
                      <td>{{ formatCst(rejection.startMs) }}<br />{{ formatCst(rejection.endMs) }}</td>
                      <td>{{ rejection.rowCount }}</td>
                      <td>{{ rejection.detail }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </details>
          </div>

          <div class="window-section">
            <div class="section-heading">
              <div>
                <h3>保留窗口</h3>
                <p>共 {{ windowsTotal }} 个窗口；以下为服务端分页明细。</p>
              </div>
              <span class="page-indicator">第 {{ windowsPage }} / {{ totalWindowPages }} 页</span>
            </div>
            <p v-if="windowsError" class="form-message is-error" role="alert">{{ windowsError }}</p>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>win_id</th><th>源视频</th><th>t_start / t_end</th><th>行范围</th><th>n_rows</th><th>quality</th></tr>
                </thead>
                <tbody>
                  <tr v-for="window in windows" :key="window.winId">
                    <td class="mono">{{ window.winId }}</td>
                    <td class="break">{{ window.videoName }}</td>
                    <td>{{ formatCst(window.startMs) }}<br />{{ formatCst(window.endMs) }}</td>
                    <td>{{ window.rowStart }}–{{ window.rowEnd }}</td>
                    <td>{{ window.nRows }}</td>
                    <td><span class="quality" :class="`quality--${window.quality}`">{{ qualityLabel(window.quality) }}</span></td>
                  </tr>
                </tbody>
              </table>
              <p v-if="!windowsLoading && windows.length === 0 && !windowsError" class="empty-line">没有保留窗口。</p>
            </div>
            <div class="pager">
              <button type="button" class="button button--ghost" :disabled="windowsLoading || windowsPage <= 1" @click="changeWindowPage(windowsPage - 1)">上一页</button>
              <button type="button" class="button button--ghost" :disabled="windowsLoading || windowsPage >= totalWindowPages" @click="changeWindowPage(windowsPage + 1)">下一页</button>
            </div>
          </div>

          <label v-if="warnings.length > 0" class="confirm-check">
            <input v-model="acknowledged" type="checkbox" :disabled="confirming" />
            <span>我已核对以上警告和剔除项；确认按这份计划执行。</span>
          </label>
          <p v-if="actionError" class="form-message is-error" role="alert">{{ actionError }}</p>
          <div class="form-actions">
            <button
              class="button button--primary"
              type="button"
              :disabled="confirming || cancelling || plan.windowCount === 0 || (warnings.length > 0 && !acknowledged)"
              @click="confirmPlan"
            >
              {{ confirming ? '正在确认…' : `确认并执行切分（${plan.windowCount} 窗）` }}
            </button>
            <button class="button button--secondary" type="button" :disabled="confirming || cancelling" @click="cancelPending">
              {{ cancelling ? '正在取消…' : '取消待审计划' }}
            </button>
            <span class="hint">确认后只写 txt 与数据库；不生成视频文件。</span>
          </div>
          <p v-if="plan.windowCount === 0" class="form-message is-error">当前计划没有可执行窗口，不能确认；请调整 CSV 或视频文件夹后重新扫描。</p>
        </section>

        <section v-else-if="current.status === 'completed'" class="panel state-panel state-panel--success" aria-live="polite">
          <p class="panel-index">COMPLETED · 切分完成</p>
          <h2>已生成 {{ current.result?.txtCount ?? 0 }} 个窗口 txt</h2>
          <p class="state-lead">data_pose 与 data_video 各写入 {{ current.result?.dataPoseCount ?? 0 }} 行；用户输出目录中只有 {组名}/labels_txt/*.txt。</p>
          <dl class="facts">
            <div v-if="current.result?.groupName"><dt>组名</dt><dd>{{ current.result?.groupName }}</dd></div>
            <div v-if="current.result?.groupDir"><dt>写入目录</dt><dd class="break">{{ current.result?.groupDir }}</dd></div>
            <div v-if="current.result?.skippedWindows"><dt>跳过重复窗口</dt><dd>{{ current.result?.skippedWindows }} 个</dd></div>
            <div><dt>输出根目录</dt><dd class="break">{{ current.result?.outputDir ?? current.outputDir }}</dd></div>
            <div><dt>CSV</dt><dd>{{ current.originalFilename }}</dd></div>
            <div><dt>计划号</dt><dd class="mono">{{ current.planId }}</dd></div>
            <div><dt>完成时间</dt><dd>{{ current.result?.completedAt ? new Date(current.result.completedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—' }}</dd></div>
          </dl>
          <div class="state-actions">
            <button class="button button--primary" type="button" @click="startNewSplit">开始新的切分</button>
            <RouterLink to="/app/profile/permissions" class="text-link">返回权限总览 →</RouterLink>
          </div>
        </section>

        <section v-else class="panel state-panel state-panel--error" aria-live="assertive">
          <p class="panel-index">FAILED · 切分失败</p>
          <h2>{{ current.originalFilename || '这次没有生成可执行计划' }}</h2>
          <p class="state-lead">{{ current.error?.message ?? '扫描或执行失败，请检查输入后重试。' }}</p>
          <ul v-if="current.error?.details?.length" class="error-details">
            <li v-for="(detail, index) in current.error.details" :key="index">{{ detail }}</li>
          </ul>
          <dl v-if="current.planId" class="facts">
            <div><dt>计划号</dt><dd class="mono">{{ current.planId }}</dd></div>
            <div><dt>CSV</dt><dd>{{ current.originalFilename }}</dd></div>
            <div><dt>输出文件夹</dt><dd class="break">{{ current.outputDir }}</dd></div>
          </dl>
          <div class="state-actions">
            <button class="button button--primary" type="button" @click="startNewSplit">重新扫描</button>
          </div>
        </section>
      </template>
    </template>
  </section>
</template>

<style scoped>
.split-page {
  --ink: #20322b;
  --ink-soft: #586c62;
  --line: rgba(70, 104, 91, 0.16);
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  width: min(1120px, calc(100% - 48px));
  margin: 0 auto;
  padding: 38px 0 72px;
  color: var(--ink);
  font-family: var(--sans);
}

.page-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 22px;
}

.eyebrow,
.panel-index {
  margin: 0;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.13em;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c59a5b;
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}

h1,
h2,
h3 {
  margin: 0;
  font-family: var(--serif);
}

h1 {
  font-size: clamp(2rem, 4vw, 2.9rem);
  line-height: 1.25;
  letter-spacing: 0.015em;
}

h2 {
  font-size: 23px;
  line-height: 1.4;
}

h3 {
  font-size: 16px;
}

.page-lead {
  max-width: 820px;
  margin: 9px 0 0;
  color: var(--ink-soft);
  font-size: 13.5px;
  line-height: 1.8;
}

.heading-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px 18px;
}

.back-link,
.text-link {
  padding-bottom: 2px;
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
  border-bottom: 1px solid transparent;
}

.back-link:hover,
.text-link:hover {
  border-color: currentColor;
}

.panel {
  padding: 26px 28px;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.93);
  box-shadow: 0 12px 30px rgba(39, 75, 59, 0.055);
}

.notice-panel h2 {
  margin: 7px 0 9px;
}

.notice-panel p:not(.panel-index) {
  margin: 0 0 15px;
  color: #667d70;
  font-size: 13px;
  line-height: 1.8;
}

.notice-panel code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(227, 241, 232, 0.8);
  font-family: var(--mono);
  font-size: 11px;
}

.notice-line {
  margin: 0 0 14px;
  padding: 11px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.7;
}

.notice-line.is-error {
  border: 1px solid rgba(177, 85, 65, 0.22);
  background: rgba(255, 244, 236, 0.92);
  color: #9e4f3e;
}

.inline-action {
  margin-left: 10px;
  padding: 0;
  border: 0;
  color: #3e725e;
  background: none;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.state-panel {
  display: grid;
  gap: 4px;
}

.state-heading {
  display: flex;
  align-items: flex-start;
  gap: 15px;
}

.state-heading h2 {
  font-size: 22px;
}

.state-panel--success {
  background:
    radial-gradient(circle at 95% 5%, rgba(190, 227, 208, 0.52), transparent 38%),
    rgba(255, 254, 249, 0.93);
}

.state-panel--error {
  border-color: rgba(177, 85, 65, 0.22);
  background: rgba(255, 249, 244, 0.94);
}

.state-lead {
  margin: 10px 0 16px;
  color: #536d5f;
  font-size: 13px;
  line-height: 1.85;
  overflow-wrap: anywhere;
}

.state-actions,
.form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 18px;
  margin-top: 20px;
}

.spinner {
  flex: none;
  width: 23px;
  height: 23px;
  margin-top: 5px;
  border: 2.5px solid rgba(126, 189, 164, 0.25);
  border-top-color: #4b9778;
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.facts {
  display: grid;
  gap: 8px;
  margin: 16px 0 0;
}

.facts > div {
  display: flex;
  align-items: baseline;
  gap: 14px;
}

.facts dt {
  flex: none;
  width: 112px;
  color: #8a9b90;
  font-size: 11px;
}

.facts dd {
  min-width: 0;
  margin: 0;
  color: #375748;
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.mono {
  font-family: var(--mono);
  font-size: 10.5px;
}

.break {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.hint {
  color: #819389;
  font-size: 11.5px;
  line-height: 1.75;
}

.form-message {
  margin: 14px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
}

.form-message.is-error {
  color: #9e4f3e;
}

.panel-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 18px;
}

.panel-heading h2 {
  margin-top: 6px;
  overflow-wrap: anywhere;
}

.fixed-window,
.status-badge {
  flex: none;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(126, 189, 164, 0.16);
  color: #3e725e;
  font-size: 11px;
}

.file-drop {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 18px 20px;
  border: 1px dashed rgba(70, 104, 91, 0.32);
  border-radius: 14px;
  background: rgba(239, 247, 240, 0.62);
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease;
}

.file-drop:hover,
.file-drop:focus-within {
  border-color: #57937a;
  background: rgba(229, 243, 232, 0.9);
}

.file-drop input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}

.file-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: rgba(126, 189, 164, 0.18);
  color: #3f8064;
}

.file-icon svg {
  width: 23px;
  height: 23px;
}

.file-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.file-copy strong {
  color: #2e4e3f;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.file-copy span {
  color: #7e9185;
  font-size: 11.5px;
  line-height: 1.6;
}

.form-grid {
  display: grid;
  gap: 16px;
  margin-top: 20px;
}

.field-group {
  display: grid;
  gap: 7px;
}

.field-group > span,
.size-field legend {
  color: #506b5b;
  font-size: 12px;
  font-weight: 600;
}

.field-group input[type='text'] {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid rgba(70, 104, 91, 0.24);
  border-radius: 10px;
  outline: none;
  background: #fffef9;
  color: #304e40;
  font-family: var(--mono);
  font-size: 11.5px;
}

.field-group input[type='text']:focus,
.field-group select:focus {
  border-color: #6fa88c;
  box-shadow: 0 0 0 3px rgba(126, 189, 164, 0.16);
}

.field-group select {
  width: 100%;
  padding: 11px 13px;
  border: 1px solid rgba(70, 104, 91, 0.24);
  border-radius: 10px;
  outline: none;
  background: #fffef9;
  color: #304e40;
  font-family: var(--sans);
  font-size: 12.5px;
}

.field-group small {
  color: #82958a;
  font-size: 11px;
  line-height: 1.65;
}

.form-row {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 16px;
  margin-top: 18px;
}

.size-field {
  flex: 1 1 330px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
  border: 0;
}

.size-field legend {
  width: 100%;
  margin-bottom: 2px;
}

.size-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border: 1px solid rgba(70, 104, 91, 0.2);
  border-radius: 10px;
  background: #fffef9;
  cursor: pointer;
}

.size-option.is-selected {
  border-color: #6fa88c;
  background: rgba(231, 244, 235, 0.85);
}

.size-option input {
  accent-color: #4b9778;
}

.size-option span {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.size-option strong {
  font-size: 12px;
  font-weight: 600;
}

.size-option small {
  color: #819389;
  font-size: 10px;
}

.rules-note {
  flex: 1 1 420px;
  display: grid;
  gap: 4px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(244, 238, 222, 0.66);
  color: #6d624a;
  font-size: 11.5px;
  line-height: 1.7;
}

.rules-note strong {
  color: #5e553f;
  font-size: 12px;
}

.mismatch-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px dashed rgba(126, 146, 120, 0.45);
  background: rgba(250, 247, 238, 0.7);
  color: #5f6b57;
  font-size: 11.5px;
  line-height: 1.6;
  cursor: pointer;
}

.mismatch-option input {
  margin-top: 2px;
  accent-color: #6f8b63;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 16px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-family: var(--sans);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, opacity 0.16s ease;
}

.button:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.button--primary {
  background: #3f7d63;
  color: #fffef8;
}

.button--primary:hover:not(:disabled) {
  background: #356c56;
}

.button--secondary {
  border-color: rgba(70, 104, 91, 0.24);
  background: #fffef9;
  color: #3d6452;
}

.button--secondary:hover:not(:disabled) {
  border-color: #7ba993;
  background: #f4faf5;
}

.button--ghost {
  padding: 7px 13px;
  border-color: var(--line);
  background: transparent;
  color: #486a58;
  font-weight: 500;
}

.review-lead {
  margin: 0 0 16px;
  color: #61766a;
  font-size: 12.5px;
  line-height: 1.8;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}

.summary-grid > div {
  display: grid;
  gap: 3px;
  padding: 13px 14px;
  border-radius: 12px;
  background: rgba(233, 244, 236, 0.66);
}

.summary-grid span {
  color: #70867a;
  font-size: 11px;
}

.summary-grid strong {
  color: #2e5744;
  font-family: var(--serif);
  font-size: 25px;
  line-height: 1.3;
}

.summary-grid small {
  color: #8a9e91;
  font-size: 10.5px;
}

.info-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 14px;
  margin-bottom: 16px;
}

.info-card {
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: rgba(255, 254, 249, 0.7);
}

.info-card h3 {
  margin-bottom: 4px;
}

.info-card .facts {
  margin-top: 8px;
}

.info-card .facts > div {
  align-items: flex-start;
}

.info-card .facts dt {
  width: 98px;
}

.mini-table-wrap,
.table-wrap {
  overflow-x: auto;
}

.mini-table,
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  line-height: 1.55;
}

.mini-table th,
.mini-table td,
.data-table th,
.data-table td {
  padding: 8px 9px;
  border-bottom: 1px solid rgba(70, 104, 91, 0.1);
  text-align: left;
  vertical-align: top;
}

.mini-table th,
.data-table th {
  color: #7a8f82;
  font-weight: 600;
  white-space: nowrap;
}

.mini-table small {
  display: block;
  margin-top: 2px;
  color: #8fa095;
  font-size: 10px;
}

.ok-text {
  color: #3f8064;
}

.bad-text {
  color: #a45a49;
}

.warning-box {
  margin: 16px 0;
  padding: 14px 16px;
  border: 1px solid rgba(197, 154, 91, 0.34);
  border-radius: 13px;
  background: rgba(253, 247, 232, 0.8);
  color: #75623c;
  font-size: 12px;
  line-height: 1.75;
}

.warning-box h3 {
  color: #6d5a35;
  font-size: 14px;
}

.warning-box ul {
  margin: 8px 0 4px;
  padding-left: 18px;
}

.rejections {
  margin-top: 8px;
}

.rejections summary {
  cursor: pointer;
  color: #806b42;
  font-size: 11.5px;
}

.rejections .table-wrap {
  margin-top: 8px;
  border-radius: 8px;
  background: rgba(255, 254, 249, 0.72);
}

.window-section {
  margin-top: 18px;
}

.section-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 8px;
}

.section-heading p {
  margin: 4px 0 0;
  color: #819389;
  font-size: 11px;
}

.page-indicator {
  color: #82958a;
  font-size: 11px;
  white-space: nowrap;
}

.data-table td.mono {
  white-space: nowrap;
}

.quality {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  white-space: nowrap;
}

.quality--ok {
  background: rgba(126, 189, 164, 0.18);
  color: #3e725e;
}

.quality--pad {
  background: rgba(197, 154, 91, 0.18);
  color: #80622f;
}

.quality--short {
  background: rgba(177, 85, 65, 0.14);
  color: #9e4f3e;
}

.empty-line {
  margin: 14px 0;
  color: #82958a;
  font-size: 12px;
}

.pager {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.confirm-check {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 20px;
  padding: 11px 13px;
  border-radius: 10px;
  background: rgba(251, 243, 222, 0.62);
  color: #6b5a37;
  font-size: 12px;
  line-height: 1.65;
}

.confirm-check input {
  flex: none;
  margin-top: 3px;
  accent-color: #4b9778;
}

.error-details {
  margin: 2px 0 8px;
  padding-left: 18px;
  color: #9e4f3e;
  font-size: 11.5px;
  line-height: 1.75;
}

@media (max-width: 820px) {
  .split-page {
    width: min(100% - 28px, 1120px);
    padding-top: 24px;
  }

  .page-heading,
  .panel-heading {
    flex-direction: column;
    align-items: flex-start;
  }

  .heading-links {
    justify-content: flex-start;
  }

  .panel {
    padding: 20px 17px;
  }

  .summary-grid,
  .info-grid {
    grid-template-columns: 1fr 1fr;
  }
}

@media (max-width: 560px) {
  .summary-grid,
  .info-grid {
    grid-template-columns: 1fr;
  }

  .facts > div {
    gap: 8px;
  }

  .facts dt {
    width: 91px;
  }
}
</style>
