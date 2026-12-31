<!--
  模块：姿态标注视频预览页（/app/pose，姿态标注预览 · 2026-12-27）
  职责：读取 /api/pose/clips 的窗口，按 (segmentSeconds, petSize) 切分方案分组；三路 video 轮换——一路显示当前窗口，另两路提前载入并解码下一段与下下段，点击“下一段”只做切换；预热未命中时立刻切到目标槽并显示 poster 首帧（静态图），视频 ready 后开播；支持上一段/下一段、加载/空/错误态与重试。
  边界：只读窗口预览；每次只持有当前与后两段三片（不加载、不缓存完整源视频）；不读 data、不写标注结果、不做标签选择/提交、不按角色分叉、不接入正式任务分配；三角色登录后看到同一页面。
  关联：poseClips.ts、router/index.ts、apps/api/src/routes/pose-clips.ts；ADR-0014。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, type ComponentPublicInstance } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import {
  posePetSizeText,
  type PoseClipGroup,
  type PoseClipItem,
  type PoseClipsResponse,
} from '../poseClips'

const groups = ref<PoseClipGroup[]>([])
const selectedKey = ref('')
const clips = ref<PoseClipItem[]>([])
const currentIndex = ref(0)
const pageLoading = ref(true)
const pageError = ref('')
const groupLoading = ref(false)
const groupError = ref('')
const videoLoading = ref(false)
const videoError = ref('')
/** 三路 video 轮换：一路显示当前窗口，另两路提前预热下一段与下下段（快速连点两下也能命中）。 */
const SLOT_COUNT = 3
const WARM_AHEAD = 2
const slotSrc = ref<string[]>(['', '', ''])
const slotPoster = ref<string[]>(['', '', ''])
const slotReady = ref<boolean[]>([false, false, false])
const activeSlot = ref(0)
const pendingSlot = ref<number | null>(null)
const loadingSlot = ref<number | null>(null)
const lastSwitchMs = ref<number | null>(null)
const slotVideoEls: (HTMLVideoElement | null)[] = [null, null, null]

function setSlotElement(index: number, el: Element | ComponentPublicInstance | null): void {
  slotVideoEls[index] = el instanceof HTMLVideoElement ? el : null
}

let listRequestId = 0
let disposed = false
let switchStartedAt = 0
const switchSamples: { videoId: number; ms: number; warmed: boolean }[] = []

function slotElements(): (HTMLVideoElement | null)[] {
  return slotVideoEls
}

const selectedGroup = computed(() => groups.value.find((group) => group.key === selectedKey.value) ?? null)
const currentClip = computed(() => clips.value[currentIndex.value] ?? null)
const schemeText = computed(() =>
  selectedGroup.value
    ? `${selectedGroup.value.segmentSeconds} 秒 · ${posePetSizeText(selectedGroup.value.petSize)}`
    : '未选择方案',
)
const canGoPrevious = computed(() => currentIndex.value > 0 && !groupLoading.value)
const canGoNext = computed(() => currentIndex.value < clips.value.length - 1 && !groupLoading.value)

function groupLabel(group: PoseClipGroup): string {
  return `${group.segmentSeconds} 秒 · ${posePetSizeText(group.petSize)}（${group.clipCount} 段）`
}

function formatSeconds(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function timeRangeText(clip: PoseClipItem): string {
  return `${formatSeconds(clip.startSeconds)} – ${formatSeconds(clip.endSeconds)} 秒`
}

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const payload = error.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动'
  }
  return fallback
}

function pauseAllVideos(): void {
  for (const element of slotVideoEls) element?.pause()
}

function resetClipView(): void {
  pauseAllVideos()
  clips.value = []
  currentIndex.value = 0
  videoLoading.value = false
  videoError.value = ''
  pendingSlot.value = null
  loadingSlot.value = null
  slotSrc.value = ['', '', '']
  slotPoster.value = ['', '', '']
  slotReady.value = [false, false, false]
  activeSlot.value = 0
}

function applyResponse(data: PoseClipsResponse): void {
  groups.value = data.groups
  selectedKey.value = data.selected?.key ?? ''
  clips.value = data.items
  currentIndex.value = 0
  groupError.value = ''
  videoError.value = ''
  const first = data.items[0]
  if (!first) {
    videoLoading.value = false
    slotSrc.value = ['', '', '']
    slotPoster.value = ['', '', '']
    slotReady.value = [false, false, false]
    return
  }
  activeSlot.value = 0
  pendingSlot.value = 0
  loadingSlot.value = 0
  slotReady.value = [false, false, false]
  slotSrc.value = [first.playUrl, data.items[1]?.playUrl ?? '', data.items[2]?.playUrl ?? '']
  slotPoster.value = [first.posterUrl, data.items[1]?.posterUrl ?? '', data.items[2]?.posterUrl ?? '']
  videoLoading.value = true
}

async function loadInitial(): Promise<void> {
  const requestId = ++listRequestId
  pageLoading.value = true
  pageError.value = ''
  resetClipView()
  try {
    const response = await http.get<PoseClipsResponse>('/pose/clips')
    if (disposed || requestId !== listRequestId) return
    applyResponse(response.data)
  } catch (error) {
    if (disposed || requestId !== listRequestId) return
    pageError.value = errorMessage(error, '切片列表加载失败，请稍后重试。')
    groups.value = []
    selectedKey.value = ''
    resetClipView()
  } finally {
    if (!disposed && requestId === listRequestId) pageLoading.value = false
  }
}

async function loadGroup(group: PoseClipGroup): Promise<void> {
  const requestId = ++listRequestId
  groupLoading.value = true
  groupError.value = ''
  resetClipView()
  try {
    const response = await http.get<PoseClipsResponse>('/pose/clips', {
      params: { segmentSeconds: group.segmentSeconds, petSize: group.petSize },
    })
    if (disposed || requestId !== listRequestId) return
    applyResponse(response.data)
  } catch (error) {
    if (disposed || requestId !== listRequestId) return
    groupError.value = errorMessage(error, '切分方案加载失败，请稍后重试。')
  } finally {
    if (!disposed && requestId === listRequestId) groupLoading.value = false
  }
}

function handleGroupChange(): void {
  const target = groups.value.find((group) => group.key === selectedKey.value)
  if (target) void loadGroup(target)
}

function retryCurrentGroup(): void {
  const target = selectedGroup.value
  if (target) void loadGroup(target)
  else void loadInitial()
}

function moveClip(offset: -1 | 1): void {
  if (groupLoading.value || clips.value.length === 0) return
  const nextIndex = currentIndex.value + offset
  if (nextIndex < 0 || nextIndex >= clips.value.length) return
  switchStartedAt = performance.now()
  lastSwitchMs.value = null
  currentIndex.value = nextIndex
  activateClip(nextIndex)
}

/** 切换目标片段：命中预热槽就直接对调；未命中则立刻把这个槽切到前台（显示首帧海报），视频 ready 后再开播。 */
function activateClip(index: number): void {
  const clip = clips.value[index]
  if (!clip) return
  videoError.value = ''
  const warmSlot = slotSrc.value.findIndex(
    (src, i) => src === clip.playUrl && slotReady.value[i] === true,
  )
  if (warmSlot >= 0) {
    slotPoster.value[warmSlot] = clip.posterUrl
    swapToSlot(warmSlot, clip, true)
    return
  }
  // 未命中：该片段若已在某个非当前槽预热加载中则复用它，否则挑一个空闲槽。
  let slot = slotSrc.value.findIndex((src, i) => i !== activeSlot.value && src === clip.playUrl)
  if (slot < 0) slot = pickFreeSlot()
  pendingSlot.value = slot
  loadingSlot.value = slot
  videoLoading.value = true
  if (slotSrc.value[slot] !== clip.playUrl) {
    slotReady.value[slot] = false
    slotSrc.value[slot] = clip.playUrl
  }
  slotPoster.value[slot] = clip.posterUrl
  showSlotNow(slot)
  warmPoster(clip.posterUrl)
}

/** 选一个非当前槽：优先当前未在加载中的那个。 */
function pickFreeSlot(): number {
  for (let offset = 1; offset < SLOT_COUNT; offset += 1) {
    const candidate = (activeSlot.value + offset) % SLOT_COUNT
    if (candidate !== pendingSlot.value) return candidate
  }
  return (activeSlot.value + 1) % SLOT_COUNT
}

/** 只切换显示槽（不播放）：让该槽的 poster 首帧立即出现。 */
function showSlotNow(slot: number): void {
  const previous = activeSlot.value
  if (previous === slot) return
  activeSlot.value = slot
  slotElements()[previous]?.pause()
}

/** 把海报图拉进浏览器缓存，保证点击时 poster 立即出现。 */
function warmPoster(url: string): void {
  if (!url) return
  const image = new Image()
  image.src = url
}

function swapToSlot(slot: number, clip: PoseClipItem, warmed: boolean): void {
  const previous = activeSlot.value
  activeSlot.value = slot
  pendingSlot.value = null
  loadingSlot.value = null
  videoLoading.value = false
  videoError.value = ''
  const elements = slotElements()
  elements[slot]?.play().catch(() => undefined)
  if (previous !== slot) elements[previous]?.pause()
  // 计时到“下一帧真正绘制出来”为止：只切 visibility 是亚毫秒级，但用户看到画面要等合成器出一帧。
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      recordSwitch(clip, warmed)
    })
  })
  warmNextClip()
}

function recordSwitch(clip: PoseClipItem, warmed: boolean): void {
  if (switchStartedAt <= 0) return
  const ms = Math.round(performance.now() - switchStartedAt)
  lastSwitchMs.value = ms
  switchSamples.push({ videoId: clip.videoId, ms, warmed })
  if (switchSamples.length > 50) switchSamples.shift()
  ;(window as unknown as { __poseMetrics?: typeof switchSamples }).__poseMetrics = switchSamples
  if (import.meta.env.DEV) {
    console.info(
      `[pose] 窗口 ${clip.videoId} ${warmed ? '预热命中' : '现场加载'} 点击到可播放 ${ms}ms（已记录 ${switchSamples.length} 次）`,
    )
  }
}

/** 把后面两段装进空闲槽预热（下载并解码首帧）；不播放，不影响正在看的一段。 */
function warmNextClip(): void {
  const used = new Set<number>([activeSlot.value])
  for (let ahead = 1; ahead <= WARM_AHEAD; ahead += 1) {
    const clip = clips.value[currentIndex.value + ahead]
    if (!clip) continue
    const existing = slotSrc.value.findIndex((src, i) => i !== activeSlot.value && src === clip.playUrl)
    if (existing >= 0) {
      used.add(existing)
      slotPoster.value[existing] = clip.posterUrl
      continue
    }
    let slot = -1
    for (let offset = 1; offset < SLOT_COUNT; offset += 1) {
      const candidate = (activeSlot.value + offset) % SLOT_COUNT
      if (used.has(candidate)) continue
      slot = candidate
      break
    }
    if (slot < 0) continue
    used.add(slot)
    slotReady.value[slot] = false
    slotSrc.value[slot] = clip.playUrl
    slotPoster.value[slot] = clip.posterUrl
    warmPoster(clip.posterUrl)
  }
}

function retryVideo(): void {
  const clip = currentClip.value
  if (!clip) return
  videoError.value = ''
  videoLoading.value = true
  const slot = activeSlot.value
  pendingSlot.value = slot
  loadingSlot.value = slot
  slotReady.value[slot] = false
  slotSrc.value[slot] = ''
  void nextTick(() => {
    const separator = clip.playUrl.includes('?') ? '&' : '?'
    slotSrc.value[slot] = `${clip.playUrl}${separator}retry=${Date.now()}`
  })
}

function handleSlotLoadStart(slot: number): void {
  slotReady.value[slot] = false
  if (loadingSlot.value === slot) videoLoading.value = true
}

function handleSlotReady(slot: number): void {
  slotReady.value[slot] = true
  if (pendingSlot.value !== slot) return
  const clip = clips.value[currentIndex.value]
  if (clip) swapToSlot(slot, clip, false)
}

function handleSlotError(slot: number): void {
  if (pendingSlot.value !== slot && slot !== activeSlot.value) return
  videoLoading.value = false
  pendingSlot.value = null
  loadingSlot.value = null
  videoError.value = '该片段暂时无法播放，请重试或切换下一段。'
}

onMounted(() => {
  void loadInitial()
})

onBeforeUnmount(() => {
  disposed = true
  listRequestId += 1
  pauseAllVideos()
})
</script>

<template>
  <section class="pose-page" aria-labelledby="pose-title">
    <header class="pose-heading">
      <div class="heading-copy">
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />POSE ANNOTATION · 姿态标注</p>
        <h1 id="pose-title">姿态视频预览</h1>
        <p class="page-lead">
          选择切分方案，逐段查看实验切片的真实画面。当前先完成预览与播放，标注操作将在正式任务接入后开放。
        </p>
      </div>
      <div class="heading-side">
        <span class="preview-pill"><span class="preview-dot" aria-hidden="true" />VIDEO PREVIEW</span>
        <RouterLink to="/app" class="back-link">← 返回内部首页</RouterLink>
      </div>
    </header>

    <section v-if="pageLoading" class="state-card" aria-live="polite" aria-busy="true">
      <span class="spinner" aria-hidden="true" />
      <p class="state-kicker">LOADING CLIPS</p>
      <h2>正在读取切片…</h2>
      <p>正在整理切分方案与视频信息。</p>
    </section>

    <section v-else-if="pageError" class="state-card state-card--error" role="alert">
      <span class="state-symbol" aria-hidden="true">!</span>
      <p class="state-kicker">UNAVAILABLE</p>
      <h2>暂时无法读取切片</h2>
      <p>{{ pageError }}</p>
      <button type="button" class="action-button" @click="loadInitial">重新加载</button>
    </section>

    <section v-else-if="groups.length === 0" class="state-card">
      <span class="state-symbol" aria-hidden="true">∅</span>
      <p class="state-kicker">NO CLIPS YET</p>
      <h2>还没有可预览的切片</h2>
      <p>先到“数据导入与切分”完成一次 CSV 切分并执行；完成后这里会按“窗长 · 体型”分组展示窗口，点击即可播放对应视频区间。</p>
    </section>

    <template v-else>
      <div class="pose-toolbar">
        <div class="scheme-field">
          <label for="pose-scheme">切分方案</label>
          <div class="select-shell">
            <select
              id="pose-scheme"
              v-model="selectedKey"
              :disabled="groupLoading"
              aria-describedby="scheme-hint"
              @change="handleGroupChange"
            >
              <option v-for="group in groups" :key="group.key" :value="group.key">{{ groupLabel(group) }}</option>
            </select>
            <svg class="select-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m3.5 6 4.5 4.5L12.5 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>
        </div>
        <p id="scheme-hint" class="toolbar-hint">按「秒数 · 体型」分组，同一时刻只查看一组实验切片。</p>
      </div>

      <section v-if="groupLoading" class="state-card state-card--compact" aria-live="polite" aria-busy="true">
        <span class="spinner" aria-hidden="true" />
        <p class="state-kicker">SWITCHING SCHEME</p>
        <h2>正在切换切分方案…</h2>
      </section>

      <section v-else-if="groupError" class="state-card state-card--compact state-card--error" role="alert">
        <span class="state-symbol" aria-hidden="true">!</span>
        <p class="state-kicker">SCHEME UNAVAILABLE</p>
        <h2>该切分方案暂时无法读取</h2>
        <p>{{ groupError }}</p>
        <button type="button" class="action-button" @click="retryCurrentGroup">重试当前方案</button>
      </section>

      <section v-else-if="clips.length === 0" class="state-card state-card--compact">
        <span class="state-symbol" aria-hidden="true">∅</span>
        <p class="state-kicker">EMPTY SCHEME</p>
        <h2>这个方案下暂无切片</h2>
        <p>换一个切分方案，或等待新的切片完成导入。</p>
      </section>

      <div v-else-if="currentClip" class="pose-workspace">
        <div class="player-card">
          <div class="player-topline">
            <span class="player-tag"><span class="live-dot" aria-hidden="true" />EXPERIMENT CLIP</span>
            <span class="player-count">片段 {{ String(currentIndex + 1).padStart(2, '0') }} / {{ String(clips.length).padStart(2, '0') }}</span>
          </div>

          <div class="player-stage" role="region" aria-label="姿态视频播放器">
            <video
              v-for="slotNo in SLOT_COUNT"
              :key="slotNo"
              :ref="(el) => setSlotElement(slotNo - 1, el)"
              class="player-video"
              :class="{ 'player-video--inactive': activeSlot !== slotNo - 1 }"
              :src="slotSrc[slotNo - 1] || undefined"
              :poster="slotPoster[slotNo - 1] || undefined"
              controls
              muted
              loop
              playsinline
              preload="auto"
              :aria-hidden="activeSlot !== slotNo - 1"
              :aria-label="`${currentClip.rawVideo} ${timeRangeText(currentClip)} 姿态视频预览（缓冲 ${slotNo}）`"
              @loadstart="handleSlotLoadStart(slotNo - 1)"
              @loadeddata="handleSlotReady(slotNo - 1)"
              @error="handleSlotError(slotNo - 1)"
            >
              当前浏览器不支持 HTML5 视频播放。
            </video>

            <div v-if="videoLoading && !videoError" class="video-overlay video-overlay--loading" role="status" aria-live="polite">
              <span class="loading-chip">
                <span class="spinner spinner--light" aria-hidden="true" />
                <span>正在载入视频…</span>
              </span>
            </div>

            <div v-if="videoError" class="video-overlay video-overlay--error" role="alert">
              <span class="overlay-sign" aria-hidden="true">!</span>
              <p>{{ videoError }}</p>
              <div class="overlay-actions">
                <button type="button" class="dark-button" @click="retryVideo">重试</button>
                <button v-if="canGoNext" type="button" class="dark-button dark-button--ghost" @click="moveClip(1)">下一段</button>
              </div>
            </div>
          </div>

          <div class="player-footer">
            <button type="button" class="nav-button" :disabled="!canGoPrevious" @click="moveClip(-1)">
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M11 3.5 5.5 9 11 14.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              上一段
            </button>
            <div class="player-caption" aria-live="polite">
              <strong>{{ schemeText }}</strong>
              <span>第 {{ currentIndex + 1 }} / {{ clips.length }} 段</span>
            </div>
            <button type="button" class="nav-button" :disabled="!canGoNext" @click="moveClip(1)">
              下一段
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M7 3.5 12.5 9 7 14.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </div>

        <aside class="clip-panel" aria-labelledby="clip-panel-title">
          <p class="panel-kicker">CLIP INFORMATION</p>
          <h2 id="clip-panel-title">当前片段</h2>
          <p class="panel-lead">实验切片预览，不记录标注结果。</p>

          <dl class="clip-facts">
            <div>
              <dt>当前方案</dt>
              <dd>{{ schemeText }} · {{ clips.length }} 段</dd>
            </div>
            <div>
              <dt>源视频</dt>
              <dd class="fact-strong" :title="currentClip.rawVideo">{{ currentClip.rawVideo }}</dd>
            </div>
            <div>
              <dt>时间区间</dt>
              <dd>{{ timeRangeText(currentClip) }}</dd>
            </div>
            <div v-if="lastSwitchMs !== null">
              <dt>切换耗时</dt>
              <dd>{{ lastSwitchMs }} ms</dd>
            </div>
            <div>
              <dt>切分时长</dt>
              <dd>{{ currentClip.segmentSeconds }} 秒 / 段</dd>
            </div>
            <div>
              <dt>宠物体型</dt>
              <dd>{{ posePetSizeText(currentClip.petSize) }}</dd>
            </div>
            <div>
              <dt>片段编号</dt>
              <dd class="fact-mono">video_id {{ currentClip.videoId }}</dd>
            </div>
          </dl>

          <div class="panel-note">
            <span class="note-mark" aria-hidden="true">i</span>
            <p>正式标注、任务分配与 <code>segmentSeconds</code> 校验将在 CSV 切分流程完成后接入；当前仅供预览。</p>
          </div>
        </aside>
      </div>
    </template>
  </section>
</template>

<style scoped>
.pose-page {
  --ink: #20322b;
  --ink-soft: #5b7165;
  --line: rgba(70, 104, 91, 0.14);
  --mint: #7ebda4;
  --gold: #c59a5b;
  --cream: #fffef9;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
  padding: 34px 0 68px;
  color: var(--ink);
  font-family: var(--sans);
}

.pose-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 28px;
  margin-bottom: 22px;
}

.heading-copy {
  min-width: 0;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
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
  background: var(--gold);
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}

h1,
h2 {
  margin: 0;
  font-family: var(--serif);
  font-weight: 700;
}

h1 {
  font-size: clamp(2rem, 3.5vw, 2.75rem);
  line-height: 1.25;
  letter-spacing: 0.015em;
}

.page-lead {
  max-width: 720px;
  margin: 10px 0 0;
  color: var(--ink-soft);
  font-size: 13.5px;
  line-height: 1.85;
}

.heading-side {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 12px;
}

.preview-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid rgba(126, 189, 164, 0.34);
  border-radius: 999px;
  background: rgba(255, 254, 249, 0.7);
  color: #4b7b66;
  font-family: var(--mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.08em;
}

.preview-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #64a486;
  box-shadow: 0 0 0 2px rgba(100, 164, 134, 0.16);
}

.back-link {
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  padding-bottom: 2px;
}

.back-link:hover {
  border-color: currentColor;
}

.back-link:focus-visible,
.action-button:focus-visible,
.nav-button:focus-visible,
.dark-button:focus-visible,
.select-shell select:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.pose-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px 24px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: rgba(255, 254, 249, 0.82);
  box-shadow: 0 8px 22px rgba(39, 75, 59, 0.04);
}

.scheme-field {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.scheme-field label {
  flex: none;
  color: #365b4a;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.select-shell {
  position: relative;
  min-width: 250px;
}

.select-shell select {
  width: 100%;
  appearance: none;
  padding: 9px 38px 9px 13px;
  border: 1px solid rgba(77, 119, 98, 0.25);
  border-radius: 11px;
  background: #fbfdf8;
  color: #28483a;
  font-family: var(--sans);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  cursor: pointer;
}

.select-shell select:disabled {
  cursor: wait;
  opacity: 0.65;
}

.select-chevron {
  position: absolute;
  top: 50%;
  right: 13px;
  width: 14px;
  height: 14px;
  color: #688577;
  pointer-events: none;
  transform: translateY(-50%);
}

.toolbar-hint {
  margin: 0;
  color: #7a8f82;
  font-size: 11.5px;
  line-height: 1.6;
}

.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 330px;
  padding: 38px 24px;
  border: 1px solid var(--line);
  border-radius: 22px;
  background:
    radial-gradient(ellipse 50% 60% at 50% 0%, rgba(204, 235, 217, 0.38), transparent 70%),
    rgba(255, 254, 249, 0.82);
  text-align: center;
}

.state-card--compact {
  min-height: 260px;
}

.state-card--error {
  border-color: rgba(181, 116, 97, 0.24);
  background:
    radial-gradient(ellipse 50% 60% at 50% 0%, rgba(255, 233, 219, 0.42), transparent 70%),
    rgba(255, 252, 247, 0.86);
}

.state-symbol {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border: 1px solid rgba(126, 189, 164, 0.36);
  border-radius: 50%;
  color: #4f846b;
  font-family: var(--serif);
  font-size: 18px;
}

.state-card--error .state-symbol {
  border-color: rgba(181, 116, 97, 0.35);
  color: #a26351;
}

.state-kicker {
  margin: 15px 0 0;
  color: #8a9e91;
  font-family: var(--mono);
  font-size: 9px;
  letter-spacing: 0.12em;
}

.state-card h2 {
  margin-top: 8px;
  font-size: 22px;
  line-height: 1.4;
}

.state-card p:not(.state-kicker) {
  max-width: 470px;
  margin: 9px 0 0;
  color: var(--ink-soft);
  font-size: 12.5px;
  line-height: 1.85;
}

.action-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 18px;
  padding: 9px 20px;
  border: 1px solid #3f725c;
  border-radius: 999px;
  background: #356b55;
  color: #fbfdf9;
  font-family: var(--sans);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.16s ease, transform 0.16s ease;
}

.action-button:hover {
  background: #2c5d49;
  transform: translateY(-1px);
}

.spinner {
  width: 24px;
  height: 24px;
  border: 2px solid rgba(111, 153, 132, 0.22);
  border-top-color: #5a987e;
  border-radius: 50%;
  animation: pose-spin 0.75s linear infinite;
}

.spinner--light {
  width: 20px;
  height: 20px;
  border-color: rgba(255, 255, 255, 0.2);
  border-top-color: #f8f3e6;
}

@keyframes pose-spin {
  to {
    transform: rotate(360deg);
  }
}

.pose-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  align-items: start;
  gap: 18px;
}

.player-card {
  overflow: hidden;
  border: 1px solid rgba(226, 213, 185, 0.35);
  border-radius: 22px;
  background: #12231c;
  box-shadow:
    0 22px 44px rgba(26, 53, 43, 0.17),
    0 3px 8px rgba(21, 42, 34, 0.12);
}

.player-topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 17px;
  color: rgba(246, 241, 225, 0.7);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
}

.player-tag {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: rgba(246, 241, 225, 0.86);
}

.live-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #d5b47d;
  box-shadow: 0 0 0 3px rgba(213, 180, 125, 0.14);
}

.player-count {
  color: rgba(246, 241, 225, 0.6);
}

.player-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background:
    radial-gradient(ellipse 55% 80% at 50% 45%, rgba(82, 127, 105, 0.26), transparent 72%),
    #0b1713;
  aspect-ratio: 16 / 9;
}

.player-video {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  background: #0b1713;
  object-fit: contain;
}

/* 隐藏的一路只做预加载：保留渲染能力（不用 display:none），否则浏览器会停掉解码。 */
.player-video--inactive {
  visibility: hidden;
}

.video-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 11px;
  padding: 24px;
  background: rgba(8, 20, 15, 0.7);
  color: rgba(247, 243, 232, 0.9);
  font-size: 12px;
  letter-spacing: 0.02em;
  text-align: center;
  backdrop-filter: blur(3px);
}

.video-overlay--error {
  background:
    radial-gradient(ellipse at 50% 35%, rgba(116, 66, 48, 0.4), transparent 70%),
    rgba(18, 22, 18, 0.9);
}

/* 载入中不遮住 poster 首帧：只在底部浮一枚状态胶囊，快速连点时先看到静态首帧。 */
.video-overlay--loading {
  justify-content: flex-end;
  padding: 0 0 16px;
  background: transparent;
  backdrop-filter: none;
  pointer-events: none;
}

.loading-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(8, 20, 15, 0.72);
  color: rgba(247, 243, 232, 0.9);
  font-size: 12px;
  letter-spacing: 0.02em;
}

.overlay-sign {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid rgba(244, 202, 174, 0.45);
  border-radius: 50%;
  color: #f0c5ad;
  font-family: var(--serif);
  font-size: 17px;
}

.video-overlay p {
  max-width: 340px;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
}

.overlay-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}

.dark-button {
  padding: 7px 14px;
  border: 1px solid rgba(247, 243, 232, 0.55);
  border-radius: 999px;
  background: rgba(247, 243, 232, 0.9);
  color: #20322b;
  font-family: var(--sans);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.dark-button--ghost {
  background: transparent;
  color: #f5f0e2;
  border-color: rgba(247, 243, 232, 0.28);
}

.dark-button:hover {
  background: #fffdf5;
}

.dark-button--ghost:hover {
  background: rgba(247, 243, 232, 0.1);
}

.player-footer {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 13px 16px 15px;
  background: linear-gradient(180deg, #13251e, #10201a);
}

.nav-button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 8px 11px;
  border: 1px solid rgba(241, 234, 215, 0.18);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  color: #f1ecde;
  font-family: var(--sans);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}

.nav-button svg {
  width: 15px;
  height: 15px;
}

.nav-button:hover:not(:disabled) {
  border-color: rgba(241, 234, 215, 0.4);
  background: rgba(255, 255, 255, 0.11);
}

.nav-button:disabled {
  cursor: not-allowed;
  opacity: 0.32;
}

.nav-button:focus-visible {
  outline-color: #e7ddc4;
}

.player-caption {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 0;
  color: rgba(242, 238, 226, 0.65);
  font-family: var(--sans);
  font-size: 10.5px;
  text-align: center;
}

.player-caption strong {
  color: #f4efdf;
  font-family: var(--serif);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.clip-panel {
  padding: 22px 20px 20px;
  border: 1px solid var(--line);
  border-radius: 22px;
  background:
    radial-gradient(ellipse 95% 40% at 100% 0%, rgba(201, 232, 215, 0.36), transparent 70%),
    rgba(255, 254, 249, 0.9);
  box-shadow: 0 12px 30px rgba(39, 75, 59, 0.06);
}

.panel-kicker {
  margin: 0;
  color: #94a298;
  font-family: var(--mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.11em;
}

.clip-panel h2 {
  margin-top: 7px;
  font-size: 23px;
  line-height: 1.35;
}

.panel-lead {
  margin: 6px 0 0;
  color: #768b7e;
  font-size: 11.5px;
  line-height: 1.7;
}

.clip-facts {
  margin: 17px 0 0;
}

.clip-facts > div {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  padding: 10px 0;
  border-top: 1px dashed rgba(70, 104, 91, 0.16);
}

.clip-facts dt {
  color: #8a9b90;
  font-size: 11px;
  line-height: 1.6;
}

.clip-facts dd {
  margin: 0;
  color: #385446;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.clip-facts .fact-strong {
  color: #263f34;
  font-weight: 600;
}

.clip-facts .fact-mono {
  color: #6a8475;
  font-family: var(--mono);
  font-size: 10.5px;
}

.panel-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 10px;
  padding: 11px 11px 10px;
  border: 1px solid rgba(197, 154, 91, 0.22);
  border-radius: 12px;
  background: rgba(253, 247, 233, 0.76);
}

.note-mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  margin-top: 1px;
  border: 1px solid rgba(171, 128, 72, 0.45);
  border-radius: 50%;
  color: #9a7545;
  font-family: var(--serif);
  font-size: 9px;
  font-weight: 700;
}

.panel-note p {
  margin: 0;
  color: #7c6b51;
  font-size: 11px;
  line-height: 1.75;
}

.panel-note code {
  font-family: var(--mono);
  font-size: 9.5px;
}

@media (max-width: 980px) {
  .pose-workspace {
    grid-template-columns: minmax(0, 1fr);
  }

  .clip-panel {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    column-gap: 24px;
  }

  .clip-panel > .panel-kicker,
  .clip-panel > h2,
  .clip-panel > .panel-lead {
    grid-column: 1 / -1;
  }

  .clip-facts {
    margin-top: 12px;
  }

  .panel-note {
    align-self: end;
    margin-top: 12px;
  }
}

@media (max-width: 760px) {
  .pose-page {
    width: min(100% - 32px, 1180px);
    padding: 24px 0 46px;
  }

  .pose-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 16px;
    margin-bottom: 16px;
  }

  .heading-side {
    flex-direction: row;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
  }

  .pose-toolbar {
    align-items: flex-start;
    flex-direction: column;
    gap: 9px;
    padding: 12px 13px;
  }

  .scheme-field {
    width: 100%;
    align-items: flex-start;
    flex-direction: column;
    gap: 6px;
  }

  .select-shell {
    width: 100%;
    min-width: 0;
  }

  .player-topline {
    padding: 11px 13px;
    font-size: 8.5px;
  }

  .player-footer {
    grid-template-columns: auto auto;
    gap: 9px;
    padding: 11px 12px 13px;
  }

  .player-caption {
    grid-column: 1 / -1;
    grid-row: 1;
    padding-bottom: 2px;
  }

  .player-footer .nav-button:first-child {
    grid-column: 1;
    grid-row: 2;
    justify-self: start;
  }

  .player-footer .nav-button:last-child {
    grid-column: 2;
    grid-row: 2;
    justify-self: end;
  }

  .clip-panel {
    display: block;
    padding: 19px 17px 17px;
    border-radius: 18px;
  }

  .clip-facts {
    margin-top: 14px;
  }

  .state-card {
    min-height: 280px;
    padding: 28px 18px;
    border-radius: 18px;
  }

  .player-card {
    border-radius: 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .action-button,
  .nav-button {
    transition: none;
  }

  .spinner {
    animation-duration: 1.8s;
  }
}
</style>
