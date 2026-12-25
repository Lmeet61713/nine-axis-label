<!--
  模块：离线视频导入与切分页（/app/data/import，离线视频切分 · 2026-12-23）
  职责：仅 can_import_split 用户可用的 MP4 上传表单：选择文件、输出文件夹、1–10 秒/段、small|large 体型，创建切分任务并轮询进度/完成/失败状态；后端按源哈希+秒数+体型判重时弹出「该视频已经切分过」对话框。
  边界：本页只负责上传、参数和任务状态，不渲染视频播放器、缩略图或切片列表；任务状态在 API 进程内存中，完成后由后端写入 data_video；权限由后端二次校验。
  关联：router/index.ts、views/AppPermissionsView.vue、videoImport.ts、apps/api/src/routes/video-imports.ts、media/videoImportJobs.ts。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'
import {
  VIDEO_IMPORT_DEFAULT_OUTPUT,
  VIDEO_IMPORT_DEFAULT_SECONDS,
  VIDEO_IMPORT_MAX_SECONDS,
  VIDEO_IMPORT_MIN_SECONDS,
  type DuplicateVideoExisting,
  type VideoImportJob,
  type VideoPetSize,
} from '../videoImport'

const auth = useAuthStore()
const canImport = computed(() => auth.user?.permissions.canImportSplit ?? false)

const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const outputDir = ref(VIDEO_IMPORT_DEFAULT_OUTPUT)
const segmentSeconds = ref<number | string>(VIDEO_IMPORT_DEFAULT_SECONDS)
const petSize = ref<VideoPetSize>('small')
const formError = ref('')
const submitting = ref(false)
const job = ref<VideoImportJob | null>(null)
const pollError = ref('')
const loadingInitial = ref(true)
const duplicateDialog = ref<{ message: string; existing?: DuplicateVideoExisting } | null>(null)
const duplicateCloseButton = ref<HTMLButtonElement | null>(null)

let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollingJobId: string | null = null

const isActiveJob = computed(() => job.value?.status === 'queued' || job.value?.status === 'processing')
const progressPercent = computed(() => {
  if (!job.value || job.value.totalClips <= 0) return 0
  return Math.min(100, Math.round((job.value.processedClips / job.value.totalClips) * 100))
})
const progressTitle = computed(() => {
  if (!job.value) return ''
  if (job.value.status === 'queued') return '已收到文件，排队中…'
  if (job.value.totalClips <= 0) return '正在分析视频并计算切片计划…'
  return `正在切分 ${job.value.processedClips} / ${job.value.totalClips} 段…`
})
const petSizeLabel = computed(() => (petSize.value === 'small' ? '小体型' : '大体型'))

function fileSizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { message?: unknown } | undefined
    if (typeof data?.message === 'string' && data.message.length > 0) return data.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动'
  }
  return error instanceof Error && error.message ? error.message : fallback
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
  pollingJobId = null
}

async function pollJob(jobId: string): Promise<void> {
  if (pollingJobId !== jobId) return
  try {
    const response = await http.get<{ job: VideoImportJob }>(`/video-imports/${jobId}`)
    if (pollingJobId !== jobId) return
    const latest = response.data.job
    if (latest.status === 'failed' && latest.errorCode === 'ALREADY_SPLIT') {
      stopPolling()
      job.value = null
      pollError.value = ''
      duplicateDialog.value = { message: latest.errorMessage ?? '该视频已经切分过，请更换视频源，或调整秒数/体型后再试。' }
      return
    }
    job.value = latest
    pollError.value = ''
    if (latest.status === 'queued' || latest.status === 'processing') {
      pollTimer = setTimeout(() => void pollJob(jobId), 900)
    } else {
      stopPolling()
    }
  } catch (error) {
    if (pollingJobId !== jobId) return
    stopPolling()
    if (axios.isAxiosError(error) && error.response?.status === 404) {
      job.value = null
      pollError.value = '任务状态已丢失（可能是 API 服务重启）。已完成的结果仍在 data_video 表中，请重新开始切分。'
    } else {
      pollError.value = errorMessage(error, '读取任务进度失败，请稍后重试。')
    }
  }
}

function beginPolling(jobId: string): void {
  stopPolling()
  pollingJobId = jobId
  void pollJob(jobId)
}

async function loadCurrentJob(): Promise<void> {
  loadingInitial.value = true
  try {
    const response = await http.get<{ job: VideoImportJob | null }>('/video-imports/current')
    const current = response.data.job
    // 只恢复仍在进行中的任务；已完成/失败的历史任务不再在重新进入页面时拦住新上传。
    if (current && (current.status === 'queued' || current.status === 'processing')) {
      job.value = current
      beginPolling(current.jobId)
    }
  } catch {
    // 当前任务恢复失败不阻塞新上传；页面仍可填表。
  } finally {
    loadingInitial.value = false
  }
}

function handleFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  selectedFile.value = input.files?.[0] ?? null
  formError.value = ''
}

function resetForm(): void {
  stopPolling()
  job.value = null
  pollError.value = ''
  formError.value = ''
  selectedFile.value = null
  if (fileInput.value) fileInput.value.value = ''
}

function retryPoll(): void {
  if (job.value) beginPolling(job.value.jobId)
}

function closeDuplicateDialog(): void {
  duplicateDialog.value = null
}

function chooseAnotherVideo(): void {
  duplicateDialog.value = null
  formError.value = ''
  selectedFile.value = null
  if (fileInput.value) fileInput.value.value = ''
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && duplicateDialog.value) duplicateDialog.value = null
}

async function submit(): Promise<void> {
  if (submitting.value) return
  formError.value = ''
  pollError.value = ''
  const seconds = Number(segmentSeconds.value)
  if (!selectedFile.value) {
    formError.value = '请先选择一个 .mp4 视频文件。'
    return
  }
  if (!selectedFile.value.name.toLowerCase().endsWith('.mp4')) {
    formError.value = '只接受 .mp4 文件。'
    return
  }
  if (!outputDir.value.trim()) {
    formError.value = '请填写输出文件夹。'
    return
  }
  if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(outputDir.value.trim())) {
    formError.value = '输出文件夹请填写服务器上的绝对路径，例如 D:\\nine-axis-label-data\\media\\slices。'
    return
  }
  if (!Number.isInteger(seconds) || seconds < VIDEO_IMPORT_MIN_SECONDS || seconds > VIDEO_IMPORT_MAX_SECONDS) {
    formError.value = `每段秒数必须是 ${VIDEO_IMPORT_MIN_SECONDS}–${VIDEO_IMPORT_MAX_SECONDS} 的整数。`
    return
  }

  submitting.value = true
  try {
    const data = new FormData()
    data.append('outputDir', outputDir.value.trim())
    data.append('segmentSeconds', String(seconds))
    data.append('petSize', petSize.value)
    data.append('file', selectedFile.value, selectedFile.value.name)
    const response = await http.post<{ job: VideoImportJob }>('/video-imports', data, { timeout: 0 })
    job.value = response.data.job
    beginPolling(response.data.job.jobId)
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const data = error.response?.data as { error?: string; message?: string; existing?: DuplicateVideoExisting } | undefined
      if (error.response?.status === 409 && data?.error === 'VIDEO_ALREADY_SPLIT') {
        duplicateDialog.value = {
          message: data.message ?? '该视频已经切分过，请更换视频源，或调整秒数/体型后再试。',
          existing: data.existing,
        }
        return
      }
    }
    formError.value = errorMessage(error, '上传失败，请稍后重试。')
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleDialogKeydown)
  if (canImport.value) void loadCurrentJob()
  else loadingInitial.value = false
})

watch(duplicateDialog, (value) => {
  if (value) void nextTick(() => duplicateCloseButton.value?.focus())
})

onBeforeUnmount(() => {
  stopPolling()
  window.removeEventListener('keydown', handleDialogKeydown)
})
</script>

<template>
  <section class="import-page" aria-labelledby="import-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />OFFLINE VIDEO SPLIT · 离线数据切分</p>
        <h1 id="import-title">导入视频并切分</h1>
        <p class="page-lead">上传一个 MP4，按 1–10 秒切成小视频并写入 data_video 表。仅超级管理员可以使用。</p>
      </div>
      <div class="heading-links">
        <RouterLink to="/app/profile/permissions" class="back-link">← 返回权限总览</RouterLink>
        <RouterLink to="/app" class="back-link">返回内部首页</RouterLink>
      </div>
    </div>

    <section v-if="!canImport" class="panel notice-panel" aria-label="无权限提示">
      <p class="panel-index">ACCESS DENIED</p>
      <h2>当前账号没有导入与切分权限</h2>
      <p>需要超级管理员角色，且账号的 <code>can_import_split</code> 为允许。</p>
      <RouterLink to="/app/profile/permissions" class="text-link">查看我的权限 →</RouterLink>
    </section>

    <section v-else-if="loadingInitial" class="panel state-panel" role="status">
      <span class="spinner" aria-hidden="true" />
      <p>正在读取最近任务状态…</p>
    </section>

    <template v-else>
      <section v-if="job && isActiveJob" class="panel state-panel" aria-live="polite">
        <div class="state-heading">
          <span class="spinner" aria-hidden="true" />
          <div>
            <p class="panel-index">SPLITTING · 切分中</p>
            <h2>{{ progressTitle }}</h2>
          </div>
        </div>
        <div class="progress-track" role="progressbar" :aria-valuenow="job.totalClips > 0 ? progressPercent : undefined" :aria-valuemin="0" :aria-valuemax="100">
          <span class="progress-fill" :class="{ 'is-indeterminate': job.totalClips <= 0 }" :style="{ width: job.totalClips > 0 ? `${progressPercent}%` : undefined }" />
        </div>
        <dl class="job-facts">
          <div><dt>原视频</dt><dd>{{ job.originalFilename }}</dd></div>
          <div><dt>每段秒数</dt><dd>{{ job.segmentSeconds }} 秒</dd></div>
          <div><dt>体型</dt><dd>{{ job.petSize === 'small' ? '小体型' : '大体型' }}</dd></div>
          <div><dt>输出文件夹</dt><dd>{{ job.outputDir }}</dd></div>
        </dl>
        <p class="state-hint">请保持此页面打开；完成后会在 data_video 表写入对应的切片行。</p>
        <p v-if="pollError" class="form-message is-error" role="alert">{{ pollError }}</p>
        <button v-if="pollError" class="button button--secondary" type="button" @click="retryPoll">重试获取状态</button>
      </section>

      <section v-else-if="job && job.status === 'completed'" class="panel state-panel state-panel--success" aria-live="polite">
        <p class="panel-index">COMPLETED · 切分完成</p>
        <h2>已生成 {{ job.totalClips }} 段视频</h2>
        <p class="state-lead">data_video 表已写入 {{ job.totalClips }} 行；原视频：{{ job.originalFilename }}</p>
        <dl class="job-facts">
          <div><dt>输出文件夹</dt><dd>{{ job.outputDir }}</dd></div>
          <div><dt>每段窗口</dt><dd>{{ job.segmentSeconds }} 秒 · {{ job.petSize === 'small' ? '小体型' : '大体型' }}</dd></div>
          <div><dt>任务号</dt><dd class="mono">{{ job.jobId }}</dd></div>
        </dl>
        <div class="state-actions">
          <button class="button button--primary" type="button" @click="resetForm">再切一个视频</button>
          <RouterLink to="/app/profile/permissions" class="text-link">返回权限总览 →</RouterLink>
        </div>
      </section>

      <section v-else-if="job && job.status === 'failed'" class="panel state-panel state-panel--error" aria-live="assertive">
        <p class="panel-index">FAILED · 切分失败</p>
        <h2>这次没有切分成功</h2>
        <p class="state-lead">{{ job.errorMessage ?? '切分失败，请检查视频文件与输出目录后重试。' }}</p>
        <dl class="job-facts">
          <div><dt>原视频</dt><dd>{{ job.originalFilename }}</dd></div>
          <div><dt>输出文件夹</dt><dd>{{ job.outputDir }}</dd></div>
        </dl>
        <div class="state-actions">
          <button class="button button--primary" type="button" @click="resetForm">重新选择并切分</button>
        </div>
      </section>

      <form v-else class="panel import-form" novalidate @submit.prevent="submit">
        <div class="form-heading">
          <p class="panel-index">01 · 选择视频</p>
          <h2>导入视频数据</h2>
        </div>

        <label class="file-drop" for="video-file">
          <input id="video-file" ref="fileInput" type="file" accept=".mp4,video/mp4" :disabled="submitting" @change="handleFileChange" />
          <span class="file-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 15V4m0 0L8 8m4-4 4 4M5 14.5v4A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-4" />
            </svg>
          </span>
          <span class="file-copy">
            <strong>{{ selectedFile ? selectedFile.name : '选择 MP4 文件' }}</strong>
            <span>{{ selectedFile ? `${fileSizeText(selectedFile.size)} · 点击可更换文件` : '只接受 .mp4；最大 2 GB' }}</span>
          </span>
        </label>

        <div class="form-grid">
          <label class="field-group" for="video-output-dir">
            <span>输出文件夹（服务器本机绝对路径）</span>
            <input
              id="video-output-dir"
              v-model="outputDir"
              type="text"
              spellcheck="false"
              autocomplete="off"
              placeholder="D:\nine-axis-label-data\media\slices"
              :disabled="submitting"
              @input="formError = ''"
            />
            <small>浏览器不能直接选择服务器文件夹；这里填写本机路径，不存在会自动创建。切片文件会保存到这里。</small>
          </label>

          <div class="parameter-grid">
            <label class="field-group" for="video-seconds">
              <span>每段秒数</span>
              <input
                id="video-seconds"
                v-model.number="segmentSeconds"
                type="number"
                min="1"
                max="10"
                step="1"
                inputmode="numeric"
                :disabled="submitting"
                @input="formError = ''"
              />
              <small>1–10 的整数，最后不足该秒数的尾段保留。</small>
            </label>
            <fieldset class="size-field">
              <legend>宠物体型</legend>
              <label class="size-option" :class="{ 'is-selected': petSize === 'small' }">
                <input v-model="petSize" type="radio" name="pet-size" value="small" :disabled="submitting" />
                <span><strong>小体型</strong><small>small 前缀</small></span>
              </label>
              <label class="size-option" :class="{ 'is-selected': petSize === 'large' }">
                <input v-model="petSize" type="radio" name="pet-size" value="large" :disabled="submitting" />
                <span><strong>大体型</strong><small>large 前缀</small></span>
              </label>
            </fieldset>
          </div>
        </div>

        <p v-if="formError" class="form-message is-error" role="alert">{{ formError }}</p>
        <div class="form-actions">
          <button class="button button--primary button--submit" type="submit" :disabled="submitting">
            {{ submitting ? '正在上传…' : '开始切分' }}
          </button>
          <span class="hint">开始后请保持页面打开，完成后查看 data_video 表。</span>
        </div>
      </form>
    </template>
  </section>

  <Teleport to="body">
    <div v-if="duplicateDialog" class="duplicate-backdrop" @click.self="closeDuplicateDialog">
      <section
        class="duplicate-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-title"
        aria-describedby="duplicate-description"
      >
        <p class="duplicate-eyebrow">DUPLICATE SOURCE</p>
        <h2 id="duplicate-title">该视频已经切分过</h2>
        <p id="duplicate-description" class="duplicate-message">{{ duplicateDialog.message }}</p>
        <p v-if="duplicateDialog.existing" class="duplicate-source">
          <span>原视频</span>
          <strong>{{ duplicateDialog.existing.rawVideo }}</strong>
        </p>
        <div class="duplicate-actions">
          <button ref="duplicateCloseButton" class="button button--secondary" type="button" @click="closeDuplicateDialog">关闭</button>
          <button class="button button--primary" type="button" @click="chooseAnotherVideo">重新选择视频</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.import-page {
  --ink: #20322b;
  --ink-soft: #586c62;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  width: min(960px, calc(100% - 48px));
  margin: 0 auto;
  padding: 38px 0 72px;
  color: var(--ink);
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
h2 {
  margin: 0;
  font-family: var(--serif);
  font-weight: 700;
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

.page-lead {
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
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  padding-bottom: 2px;
}

.back-link:hover,
.text-link:hover {
  border-color: currentColor;
}

.panel {
  padding: 26px 28px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.9);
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

.state-panel .panel-index {
  margin-bottom: 9px;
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
    rgba(255, 254, 249, 0.92);
}

.state-panel--error {
  border-color: rgba(177, 85, 65, 0.22);
  background: rgba(255, 249, 244, 0.94);
}

.state-lead {
  margin: 10px 0 17px;
  color: #536d5f;
  font-size: 13px;
  line-height: 1.85;
  overflow-wrap: anywhere;
}

.state-hint {
  margin: 14px 0 10px;
  color: #819389;
  font-size: 11.5px;
  line-height: 1.75;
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

.progress-track {
  position: relative;
  height: 8px;
  margin-top: 20px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(126, 189, 164, 0.17);
}

.progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #7ebda4, #4b9778);
  transition: width 0.3s ease;
}

.progress-fill.is-indeterminate {
  width: 38%;
  animation: slide 1.15s ease-in-out infinite alternate;
}

@keyframes slide {
  from { transform: translateX(-80%); }
  to { transform: translateX(265%); }
}

.job-facts {
  display: grid;
  gap: 8px;
  margin: 18px 0 0;
}

.job-facts > div {
  display: flex;
  gap: 16px;
  align-items: baseline;
}

.job-facts dt {
  flex: none;
  width: 78px;
  color: #8a9b90;
  font-size: 11px;
}

.job-facts dd {
  margin: 0;
  min-width: 0;
  color: #375748;
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.job-facts dd.mono {
  font-family: var(--mono);
  font-size: 10.5px;
}

.state-actions,
.form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 18px;
  margin-top: 20px;
}

.form-heading {
  margin-bottom: 18px;
}

.form-heading h2 {
  margin-top: 6px;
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
  font-weight: 600;
  overflow-wrap: anywhere;
}

.file-copy span {
  color: #889b8e;
  font-size: 11px;
}

.form-grid {
  display: grid;
  gap: 18px;
  margin-top: 22px;
}

.parameter-grid {
  display: grid;
  grid-template-columns: minmax(160px, 0.55fr) minmax(0, 1.45fr);
  gap: 22px;
  align-items: start;
}

.field-group {
  display: grid;
  gap: 6px;
  color: #50695b;
  font-size: 11.5px;
}

.field-group input[type='text'],
.field-group input[type='number'] {
  width: 100%;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid rgba(70, 104, 91, 0.23);
  border-radius: 9px;
  background: #fffefa;
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.field-group input:focus {
  border-color: #57937a;
  box-shadow: 0 0 0 3px rgba(126, 189, 164, 0.17);
}

.field-group input:disabled {
  opacity: 0.65;
}

.field-group small {
  color: #8a9c91;
  font-size: 10.5px;
  line-height: 1.6;
}

.size-field {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.size-field legend {
  margin-bottom: 6px;
  color: #50695b;
  font-size: 11.5px;
}

.size-option {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 126px;
  margin-right: 8px;
  padding: 9px 12px;
  border: 1px solid rgba(70, 104, 91, 0.19);
  border-radius: 10px;
  background: rgba(255, 255, 251, 0.7);
  cursor: pointer;
}

.size-option.is-selected {
  border-color: rgba(79, 147, 120, 0.62);
  background: rgba(222, 240, 227, 0.8);
}

.size-option input {
  accent-color: #3f8064;
}

.size-option span {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.size-option strong {
  color: #345445;
  font-size: 12px;
  font-weight: 600;
}

.size-option small {
  color: #8a9c91;
  font-size: 10px;
}

.hint {
  color: #84968b;
  font-size: 10.5px;
  line-height: 1.6;
}

.form-message {
  margin: 15px 0 0;
  padding: 9px 11px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.65;
}

.form-message.is-error {
  border: 1px solid rgba(177, 85, 65, 0.22);
  background: rgba(255, 237, 229, 0.72);
  color: #9a4434;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 7px 17px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-family: var(--sans);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.button--primary {
  background: #244d3d;
  color: #fff7e6;
}

.button--primary:hover:not(:disabled) {
  background: #1c3f32;
}

.button--secondary {
  border-color: rgba(70, 104, 91, 0.24);
  background: rgba(255, 255, 255, 0.7);
  color: #315345;
}

.button--submit {
  min-width: 130px;
}

.duplicate-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(17, 35, 28, 0.46);
  backdrop-filter: blur(4px);
}

.duplicate-dialog {
  --ink: #20322b;
  --ink-soft: #586c62;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  width: min(490px, 100%);
  padding: 26px 28px 24px;
  border: 1px solid rgba(70, 104, 91, 0.18);
  border-radius: 20px;
  background: #fffef9;
  box-shadow: 0 26px 70px rgba(20, 48, 36, 0.25);
  color: var(--ink);
  font-family: var(--sans);
}

.duplicate-eyebrow {
  margin: 0 0 8px;
  color: #a06b43;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.13em;
}

.duplicate-dialog h2 {
  margin: 0;
  font-family: var(--serif);
  font-size: 25px;
  line-height: 1.35;
}

.duplicate-message {
  margin: 12px 0 0;
  color: var(--ink-soft);
  font-size: 13px;
  line-height: 1.85;
  overflow-wrap: anywhere;
}

.duplicate-source {
  display: flex;
  align-items: baseline;
  gap: 9px;
  margin: 14px 0 0;
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(239, 245, 239, 0.8);
  color: #385649;
  font-size: 11.5px;
  line-height: 1.7;
}

.duplicate-source span {
  flex: none;
  color: #8a9b90;
  font-size: 10.5px;
}

.duplicate-source strong {
  min-width: 0;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.duplicate-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 20px;
}

.button:focus-visible,
.text-link:focus-visible,
.back-link:focus-visible,
.file-drop:focus-within {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

@media (max-width: 760px) {
  .import-page {
    width: min(100% - 32px, 960px);
    padding-top: 26px;
  }

  .page-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }

  .heading-links {
    justify-content: flex-start;
  }

  .parameter-grid {
    grid-template-columns: 1fr;
  }

  .panel {
    padding: 21px 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .spinner,
  .progress-fill.is-indeterminate {
    animation: none;
  }

  .progress-fill,
  .button,
  .field-group input,
  .file-drop {
    transition: none;
  }
}
</style>
