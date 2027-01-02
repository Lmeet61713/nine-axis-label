<!--
  模块：姿态标注页（/app/pose，姿态标注预览 + 基础标注 · 2026-12-27 / 2026-12-31；多标注员结果列 2027-01-01；小集群 2027-01-02）
  职责：读取 /api/pose/clips 的窗口与小集群列表并三路 video 轮换预热；当前方案展示集群列表与标注进度，点击集群手动切换；上一段/下一段、预热与提交后自动前进只在当前集群内，到边界禁用且不自动跳集群；右侧面板选择 9 个姿态标签提交，写入当前账号按 user_id 归属的槽位，并显示本人标注、最近修改 token、已填人数、五人多数/抄送/管理员终判状态。
  边界：每次只持有当前与后两段三片；标签清单、集群与状态全部来自接口，前端不重排/重建集群；任何 can_label 账号可写，窗满 5 票后标签与提交均冻结；编辑时必须携带接口返回的 updatedAt 作 expectedUpdatedAt，冲突时刷新；无集群（未分组旧/测试数据）保持全列表线性导航；不做草稿/自动保存、审核返工或任务分配。
  关联：poseClips.ts、stores/auth.ts、router/index.ts、apps/api/src/routes/pose-clips.ts、apps/api/src/routes/pose-annotations.ts、apps/api/src/auth/labelerSlot.ts；ADR-0014、ADR-0017、ADR-0032。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import {
  posePetSizeText,
  type PoseAnnotationSaved,
  type PoseCluster,
  type PoseClipGroup,
  type PoseClipItem,
  type PoseClipsResponse,
} from '../poseClips'
import { useAuthStore } from '../stores/auth'

/** 前端导航用的集群视图：聚合当前方案窗口与集群内顺序；不发起额外请求。 */
interface ClusterNavigationGroup {
  key: string
  clusterId: string | null
  clusterNo: number | null
  startSeconds: number
  endSeconds: number
  clipCount: number
  /** clips 数组下标，已分组集群按 clusterSeq 升序（同值按 videoId），未分组按播放时间升序。 */
  indices: number[]
}

const auth = useAuthStore()
const canLabel = computed(() => auth.user?.permissions.canLabel === true)
/** 统一标注员身份：凡 can_label 账号都可写，按窗口动态占最小空列；普通管理员按权限也可写，抄送终判走 /app/review。 */
const canAnnotate = computed(() => canLabel.value)
/** 元数据显隐权限：超管始终可用；其他角色由 role.vision_data 决定（默认开启，超管可关闭）。 */
const visionDataAllowed = computed(
  () => auth.user?.roleCode === 'super_admin' || auth.user?.permissions.visionData === true,
)
const metadataExpanded = ref(true)
const metadataDenied = ref(false)
let metadataDeniedTimer: number | null = null

function clearMetadataDeniedTimer(): void {
  if (metadataDeniedTimer !== null) {
    window.clearTimeout(metadataDeniedTimer)
    metadataDeniedTimer = null
  }
}

function showMetadataDenied(): void {
  metadataDenied.value = true
  clearMetadataDeniedTimer()
  metadataDeniedTimer = window.setTimeout(() => {
    metadataDeniedTimer = null
    metadataDenied.value = false
  }, 2000)
}

function toggleMetadata(): void {
  if (!visionDataAllowed.value) {
    showMetadataDenied()
    return
  }
  metadataDenied.value = false
  metadataExpanded.value = !metadataExpanded.value
}

watch(
  visionDataAllowed,
  (allowed) => {
    metadataExpanded.value = allowed
    if (allowed) metadataDenied.value = false
  },
  { immediate: true },
)

const groups = ref<PoseClipGroup[]>([])
const selectedKey = ref('')
const clips = ref<PoseClipItem[]>([])
const clusters = ref<PoseCluster[]>([])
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
/** 标注区：标签清单与已选标签来自接口下发；保存成功后短暂提示并自动跳下一段。 */
const labelOptions = ref<string[]>([])
const selectedLabel = ref<string | null>(null)
const saving = ref(false)
const saveError = ref('')
const saveNotice = ref('')
let advanceTimer: number | null = null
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
/** 有集群数据时进入“集群内导航”；无集群（未分组旧/测试数据）保持原全列表线性导航。 */
const clustered = computed(() => clusters.value.length > 0)
const clusterGroups = computed<ClusterNavigationGroup[]>(() => {
  if (clusters.value.length === 0) return []
  const knownIds = new Set(clusters.value.map((cluster) => cluster.clusterId))
  const entriesByCluster = new Map<string, { index: number; seq: number; videoId: number }[]>()
  for (const cluster of clusters.value) entriesByCluster.set(cluster.clusterId, [])
  const ungrouped: { index: number; startSeconds: number; videoId: number }[] = []
  clips.value.forEach((clip, index) => {
    if (clip.clusterId !== null && knownIds.has(clip.clusterId)) {
      entriesByCluster.get(clip.clusterId)?.push({
        index,
        seq: clip.clusterSeq ?? Number.MAX_SAFE_INTEGER,
        videoId: clip.videoId,
      })
    } else {
      ungrouped.push({ index, startSeconds: clip.startSeconds, videoId: clip.videoId })
    }
  })
  const groups: ClusterNavigationGroup[] = clusters.value.map((cluster) => {
    const entries = entriesByCluster.get(cluster.clusterId) ?? []
    entries.sort((left, right) => left.seq - right.seq || left.videoId - right.videoId)
    return {
      key: `cluster:${cluster.clusterId}`,
      clusterId: cluster.clusterId,
      clusterNo: cluster.clusterNo,
      startSeconds: cluster.startSeconds,
      endSeconds: cluster.endSeconds,
      clipCount: cluster.clipCount,
      indices: entries.map((entry) => entry.index),
    }
  })
  if (ungrouped.length > 0) {
    // 混合数据兜底：已分组方案中偶有未分组旧窗时收进“未分组”，避免无法浏览；纯未分组方案仍走线性模式。
    ungrouped.sort((left, right) => left.startSeconds - right.startSeconds || left.videoId - right.videoId)
    groups.push({
      key: 'ungrouped',
      clusterId: null,
      clusterNo: null,
      startSeconds: Math.min(...ungrouped.map((entry) => entry.startSeconds)),
      endSeconds: Math.max(...ungrouped.map((entry) => clips.value[entry.index]?.endSeconds ?? entry.startSeconds)),
      clipCount: ungrouped.length,
      indices: ungrouped.map((entry) => entry.index),
    })
  }
  return groups
})
const activeClusterGroup = computed<ClusterNavigationGroup | null>(() => {
  if (!clustered.value) return null
  const index = currentIndex.value
  return clusterGroups.value.find((group) => group.indices.includes(index)) ?? null
})
/** 线性模式为全列表下标；集群模式只含当前集群内窗口，到边界即停，不跨集群。 */
const navigationIndices = computed<number[]>(() => {
  if (!clustered.value) return clips.value.map((_clip, index) => index)
  return activeClusterGroup.value?.indices ?? clips.value.map((_clip, index) => index)
})
const navigationPosition = computed(() => navigationIndices.value.indexOf(currentIndex.value))
const canGoPrevious = computed(() => !groupLoading.value && navigationPosition.value > 0)
const canGoNext = computed(() => {
  if (groupLoading.value) return false
  const position = navigationPosition.value
  return position >= 0 && position < navigationIndices.value.length - 1
})
const clusterPosition = computed(() => (navigationPosition.value >= 0 ? navigationPosition.value + 1 : 0))
const clusterTotal = computed(() => navigationIndices.value.length)
const playerCountText = computed(() => {
  if (clustered.value && activeClusterGroup.value) {
    return `${clusterTitle(activeClusterGroup.value)} · 片段 ${String(clusterPosition.value).padStart(2, '0')} / ${String(clusterTotal.value).padStart(2, '0')}`
  }
  return `片段 ${String(currentIndex.value + 1).padStart(2, '0')} / ${String(clips.value.length).padStart(2, '0')}`
})
const positionCaption = computed(() => {
  if (clustered.value && activeClusterGroup.value) {
    return `${clusterTitle(activeClusterGroup.value)} · 第 ${clusterPosition.value} / ${clusterTotal.value} 段`
  }
  return `第 ${currentIndex.value + 1} / ${clips.value.length} 段`
})
const annotatedCount = computed(() => clips.value.filter((clip) => clip.annotation !== null).length)
const groupTotal = computed(() => clips.value.length)
/** 我的标注（可改标签）；本账号对应的 labeler_N 列为空时为 null。 */
const mineAnnotation = computed(() => {
  const annotation = currentClip.value?.annotation ?? null
  return annotation?.mine ? annotation : null
})
const windowFrozen = computed(() => (currentClip.value?.filledSlots ?? 0) >= 5)
const saveDisabled = computed(
  () =>
    !canAnnotate.value ||
    saving.value ||
    selectedLabel.value === null ||
    (mineAnnotation.value !== null &&
      (mineAnnotation.value.label === selectedLabel.value || windowFrozen.value)) ||
    (mineAnnotation.value === null && currentClip.value?.nextSlot === null),
)

function groupLabel(group: PoseClipGroup): string {
  return `${group.segmentSeconds} 秒 · ${posePetSizeText(group.petSize)}（${group.clipCount} 段）`
}

function clusterTitle(group: Pick<ClusterNavigationGroup, 'clusterNo'>): string {
  return group.clusterNo === null ? '未分组' : `集群 ${group.clusterNo}`
}

/** 集群“已完成”沿用现有 annotation 口径（当前账号已标注窗口数）；五票已满数另按 filledSlots 口径仅用于提示。 */
function clusterCompletedCount(group: ClusterNavigationGroup): number {
  return group.indices.reduce((count, index) => {
    const clip = clips.value[index]
    return count + (clip && clip.annotation !== null ? 1 : 0)
  }, 0)
}

function clusterFullCount(group: ClusterNavigationGroup): number {
  return group.indices.reduce((count, index) => {
    const clip = clips.value[index]
    return count + (clip && clip.filledSlots >= 5 ? 1 : 0)
  }, 0)
}

function clusterProgressWidth(group: ClusterNavigationGroup): string {
  if (group.indices.length === 0) return '0%'
  return `${Math.round((clusterCompletedCount(group) / group.indices.length) * 100)}%`
}

function clusterTooltip(group: ClusterNavigationGroup): string {
  return `${clusterTitle(group)} · ${formatSeconds(group.startSeconds)} – ${formatSeconds(group.endSeconds)} 秒 · 当前账号已完成 ${clusterCompletedCount(group)} / ${group.indices.length} · 五票已满 ${clusterFullCount(group)} / ${group.indices.length}`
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
  clearAdvanceTimer()
  clips.value = []
  clusters.value = []
  currentIndex.value = 0
  videoLoading.value = false
  videoError.value = ''
  labelOptions.value = []
  selectedLabel.value = null
  saving.value = false
  saveError.value = ''
  saveNotice.value = ''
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
  labelOptions.value = data.labels
  clips.value = data.items
  clusters.value = data.clusters ?? []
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
  // 初始三路预热也只装当前集群内后续窗口（无集群时即全列表后续窗口），避免跨集群预加载。
  const warmIndices = navigationIndices.value
  const warmPosition = warmIndices.indexOf(currentIndex.value)
  const aheadIndices = warmPosition >= 0 ? warmIndices.slice(warmPosition + 1, warmPosition + 1 + WARM_AHEAD) : []
  const second = aheadIndices[0] !== undefined ? data.items[aheadIndices[0]] : undefined
  const third = aheadIndices[1] !== undefined ? data.items[aheadIndices[1]] : undefined
  slotSrc.value = [first.playUrl, second?.playUrl ?? '', third?.playUrl ?? '']
  slotPoster.value = [first.posterUrl, second?.posterUrl ?? '', third?.posterUrl ?? '']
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
  clearAdvanceTimer()
  const position = navigationPosition.value
  if (position < 0) return
  const nextIndex = navigationIndices.value[position + offset]
  if (nextIndex === undefined) return
  switchStartedAt = performance.now()
  lastSwitchMs.value = null
  currentIndex.value = nextIndex
  activateClip(nextIndex)
}

/** 手动切换集群：只跳到目标集群首窗并取消待执行的自动前进；不自动跨集群。 */
function selectCluster(group: ClusterNavigationGroup): void {
  if (groupLoading.value) return
  if (activeClusterGroup.value?.key === group.key) return
  const targetIndex = group.indices[0]
  if (targetIndex === undefined) return
  clearAdvanceTimer()
  switchStartedAt = performance.now()
  lastSwitchMs.value = null
  currentIndex.value = targetIndex
  activateClip(targetIndex)
}

function clearAdvanceTimer(): void {
  if (advanceTimer !== null) {
    window.clearTimeout(advanceTimer)
    advanceTimer = null
  }
}

/** 刷新当前方案但保留正在看的窗口（空列被并发占用时刷新 nextSlot / 占用状态）。 */
async function refreshPreservingClip(): Promise<void> {
  const group = selectedGroup.value
  const keepVideoId = currentClip.value?.videoId ?? null
  if (!group) return
  await loadGroup(group)
  if (keepVideoId === null) return
  const index = clips.value.findIndex((item) => item.videoId === keepVideoId)
  if (index > 0) {
    currentIndex.value = index
    activateClip(index)
  }
}

/** 提交当前窗口标签：统一标注员身份，按窗口动态占下一个空列（或更新本人已占列）；成功后 260ms 自动下一段。 */
async function submitAnnotation(): Promise<void> {
  const clip = currentClip.value
  const label = selectedLabel.value
  if (!canAnnotate.value || !clip || label === null || saveDisabled.value) return
  const submittedVideoId = clip.videoId
  saving.value = true
  saveError.value = ''
  saveNotice.value = ''
  try {
    const wasMine = clip.annotation !== null
    const payload: { label: string; slotNo?: number; expectedUpdatedAt?: string } = { label }
    if (!wasMine && clip.nextSlot !== null) payload.slotNo = clip.nextSlot
    if (wasMine && clip.annotation !== null) payload.expectedUpdatedAt = clip.annotation.updatedAt
    const response = await http.put<PoseAnnotationSaved>(`/pose/clips/${clip.videoId}/annotation`, payload)
    clip.annotation = {
      label: response.data.label,
      annotatedAt: response.data.annotatedAt,
      updatedAt: response.data.updatedAt,
      mine: true,
      slotNo: response.data.slotNo,
      annotatorDisplayName: null,
    }
    clip.nextSlot = null
    clip.filledSlots = response.data.filledSlots
    clip.isConfuse = response.data.isConfuse
    clip.voteState = response.data.voteState
    clip.finalLabel = response.data.finalLabel
    clip.finalizedBy = response.data.finalizedBy
    // 保存期间用户可能已手动切换集群/窗口或方案：只在仍停留于本次提交窗口时提示并自动前进，且自动前进仍受集群边界约束。
    if (currentClip.value?.videoId === submittedVideoId) {
      let outcome = ''
      if (response.data.voteState === 'confused') outcome = ' · 五票无多数，已抄送管理员'
      else if (response.data.voteState === 'final' && response.data.finalLabel) {
        outcome = ` · 多数定稿：${response.data.finalLabel}`
      } else if (response.data.voteState === 'resolved' && response.data.finalLabel) {
        outcome = ` · 管理员终判：${response.data.finalLabel}`
      }
      saveNotice.value = `已保存：${response.data.label} · labeler_${response.data.slotNo}${outcome}`
      if (canGoNext.value) {
        clearAdvanceTimer()
        advanceTimer = window.setTimeout(() => {
          advanceTimer = null
          if (currentClip.value?.videoId !== submittedVideoId) return
          moveClip(1)
        }, 260)
      }
    }
  } catch (error) {
    const message = errorMessage(error, '保存标注失败，请稍后重试。')
    const status = axios.isAxiosError(error) ? error.response?.status : undefined
    if (status === 409) {
      await refreshPreservingClip()
    }
    saveError.value = message
  } finally {
    saving.value = false
  }
}

// 换段后把标签选择恢复成该段已有的“我的标注”，避免上一段的选择串到下一段。
watch(currentClip, (clip) => {
  clearAdvanceTimer()
  saveError.value = ''
  saveNotice.value = ''
  const mine = clip?.annotation?.mine ? clip.annotation : null
  selectedLabel.value = mine?.label ?? null
})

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
  const list = navigationIndices.value
  const position = list.indexOf(currentIndex.value)
  if (position < 0) return
  for (let ahead = 1; ahead <= WARM_AHEAD; ahead += 1) {
    const index = list[position + ahead]
    if (index === undefined) break
    const clip = clips.value[index]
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
  clearAdvanceTimer()
  clearMetadataDeniedTimer()
  pauseAllVideos()
})
</script>

<template>
  <section class="pose-page" aria-labelledby="pose-title">
    <header class="pose-heading">
      <div class="heading-copy">
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />POSE ANNOTATION · 姿态标注</p>
        <h1 id="pose-title">姿态视频标注</h1>
        <p class="page-lead">
          逐段查看姿态窗口并给出标签；同一窗口最多五位不同标注员各写一列。每 5 个连续窗口组成一个小集群，上一段/下一段与提交后自动前进只在当前集群内，到边界停住；满五位冻结，按众数定稿或抄送管理员。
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
        <p id="scheme-hint" class="toolbar-hint">{{ clustered ? '按「秒数 · 体型」分组；每 5 个连续窗口为一个小集群，导航只在当前集群内。' : '按「秒数 · 体型」分组，同一时刻只查看一组窗口。' }}</p>
        <p v-if="!groupLoading && clips.length > 0" class="toolbar-progress">
          本组已标注 <strong>{{ annotatedCount }}</strong> / {{ groupTotal }}
        </p>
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

      <template v-else-if="currentClip">
        <section v-if="clustered" class="cluster-nav" aria-labelledby="cluster-nav-title">
          <div class="cluster-nav-head">
            <div>
              <p class="panel-kicker">CLUSTER NAVIGATION</p>
              <h2 id="cluster-nav-title" class="cluster-nav-title">小集群</h2>
            </div>
            <p class="cluster-nav-hint">每 5 个连续窗口一组；点击手动切换，上一段/下一段与自动前进只在当前集群内。</p>
          </div>
          <div class="cluster-list" role="group" aria-label="当前方案的小集群">
            <button
              v-for="group in clusterGroups"
              :key="group.key"
              type="button"
              class="cluster-chip"
              :class="{ 'is-active': activeClusterGroup?.key === group.key }"
              :disabled="groupLoading || group.indices.length === 0"
              :aria-pressed="activeClusterGroup?.key === group.key"
              :title="clusterTooltip(group)"
              @click="selectCluster(group)"
            >
              <span class="cluster-chip-head">
                <span class="cluster-chip-name">{{ clusterTitle(group) }}</span>
                <span class="cluster-chip-range">{{ formatSeconds(group.startSeconds) }} – {{ formatSeconds(group.endSeconds) }} 秒</span>
              </span>
              <span class="cluster-chip-progress">
                <span>已完成 {{ clusterCompletedCount(group) }} / {{ group.indices.length }}</span>
                <span class="cluster-chip-bar" aria-hidden="true">
                  <span :style="{ width: clusterProgressWidth(group) }" />
                </span>
              </span>
            </button>
          </div>
        </section>

        <div class="pose-workspace">
        <div class="player-card">
          <div class="player-topline">
            <span class="player-tag"><span class="live-dot" aria-hidden="true" />EXPERIMENT CLIP</span>
            <span class="player-count">{{ playerCountText }}</span>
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
              <span>{{ positionCaption }}</span>
            </div>
            <button type="button" class="nav-button" :disabled="!canGoNext" @click="moveClip(1)">
              下一段
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M7 3.5 12.5 9 7 14.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </div>

        <aside class="clip-panel" :class="{ 'clip-panel--facts-hidden': !metadataExpanded }" aria-labelledby="clip-panel-title">
          <div class="panel-head">
            <div>
              <p class="panel-kicker">CLIP ANNOTATION</p>
              <h2 id="clip-panel-title">当前片段</h2>
            </div>
            <button
              type="button"
              class="metadata-toggle"
              :aria-expanded="metadataExpanded"
              aria-controls="clip-facts"
              @click="toggleMetadata"
            >
              {{ metadataExpanded ? '隐藏元数据' : '展开元数据' }}
            </button>
          </div>
          <p v-if="metadataDenied" class="metadata-denied" role="status">暂无权限</p>
          <p class="panel-lead">选择姿态标签并提交，结果写入 annotation_result。</p>

          <dl v-show="metadataExpanded" id="clip-facts" class="clip-facts">
            <div>
              <dt>当前方案</dt>
              <dd>{{ schemeText }} · {{ clips.length }} 段</dd>
            </div>
            <div v-if="clustered && activeClusterGroup">
              <dt>所属集群</dt>
              <dd>{{ clusterTitle(activeClusterGroup) }} · 第 {{ clusterPosition }} / {{ clusterTotal }} 段</dd>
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

          <div class="annotation-box">
            <div class="annotation-head">
              <h3>姿态标签</h3>
              <span class="annotation-progress">已标注 {{ annotatedCount }} / {{ groupTotal }}</span>
            </div>

            <p v-if="mineAnnotation" class="annotation-status annotation-status--mine">
              我的标注：<strong>{{ mineAnnotation.label }}</strong> · labeler_{{ mineAnnotation.slotNo }}
            </p>
            <p v-else-if="canAnnotate && currentClip.nextSlot !== null" class="annotation-status">
              尚未标注 · 本次写入 labeler_{{ currentClip.nextSlot }}（已填 {{ currentClip.filledSlots }} / 5）
            </p>
            <p v-else-if="canAnnotate" class="annotation-status annotation-status--locked">
              该窗口 5 个标注位已填满
            </p>
            <p v-else class="annotation-status">尚未标注</p>

            <p v-if="currentClip.voteState === 'final' && currentClip.finalLabel" class="annotation-status annotation-status--locked">
              五人多数定稿：<strong>{{ currentClip.finalLabel }}</strong>
            </p>
            <p v-else-if="currentClip.voteState === 'confused'" class="annotation-status annotation-status--locked">
              五票无多数，已抄送管理员待终判
            </p>
            <p v-else-if="currentClip.voteState === 'resolved' && currentClip.finalLabel" class="annotation-status annotation-status--locked">
              管理员终判：<strong>{{ currentClip.finalLabel }}</strong>
            </p>

            <div v-if="currentClip.otherAnnotations.length > 0" class="other-annotations" aria-label="其他标注员结果">
              <p
                v-for="item in currentClip.otherAnnotations"
                :key="item.slotNo"
                class="annotation-status annotation-status--locked"
              >
                labeler_{{ item.slotNo }}：<strong>{{ item.label }}</strong> · {{ item.annotatorDisplayName }}
              </p>
            </div>

            <div v-if="canAnnotate" class="label-grid" role="group" aria-label="姿态标签">
              <button
                v-for="label in labelOptions"
                :key="label"
                type="button"
                class="label-chip"
                :class="{ 'is-active': selectedLabel === label }"
                :disabled="saving || windowFrozen"
                :aria-pressed="selectedLabel === label"
                @click="selectedLabel = label"
              >
                {{ label }}
              </button>
            </div>
            <p v-else class="annotation-note">当前账号没有标注权限（仅可预览）。</p>

            <p v-if="saveError" class="annotation-error" role="alert">{{ saveError }}</p>
            <p v-else-if="saveNotice" class="annotation-notice" aria-live="polite">{{ saveNotice }}</p>

            <button
              v-if="canAnnotate"
              type="button"
              class="annotation-submit"
              :disabled="saveDisabled"
              @click="submitAnnotation"
            >
              {{ saving ? '保存中…' : windowFrozen ? '窗口已冻结' : '提交标注' }}
            </button>
          </div>
        </aside>
        </div>
      </template>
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

.toolbar-progress {
  margin: 0;
  color: #4f7b66;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.toolbar-progress strong {
  color: #2f5c48;
  font-family: var(--mono);
  font-size: 12px;
}

/* 小集群导航：无集群（未分组旧/测试数据）时不渲染，保持原全列表线性模式。 */
.cluster-nav {
  margin-bottom: 16px;
  padding: 14px 16px 16px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: rgba(255, 254, 249, 0.82);
  box-shadow: 0 8px 22px rgba(39, 75, 59, 0.04);
}

.cluster-nav-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px 18px;
  flex-wrap: wrap;
}

.cluster-nav-title {
  margin-top: 5px;
  font-size: 18px;
  line-height: 1.35;
}

.cluster-nav-hint {
  margin: 0;
  color: #7a8f82;
  font-size: 11.5px;
  line-height: 1.6;
}

.cluster-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 8px;
  margin-top: 11px;
}

.cluster-chip {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 9px 11px 10px;
  border: 1px solid rgba(77, 119, 98, 0.2);
  border-radius: 11px;
  background: #fbfdf8;
  color: #33523f;
  font-family: var(--sans);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease, transform 0.14s ease;
}

.cluster-chip:hover:not(:disabled) {
  border-color: rgba(77, 119, 98, 0.45);
  background: #f3faf4;
  transform: translateY(-1px);
}

.cluster-chip.is-active {
  border-color: #4f9378;
  background: #e8f5ec;
  box-shadow: 0 0 0 2px rgba(79, 147, 120, 0.14);
}

.cluster-chip:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

.cluster-chip:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.cluster-chip-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.cluster-chip-name {
  flex: none;
  color: #24503c;
  font-family: var(--serif);
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.cluster-chip.is-active .cluster-chip-name {
  color: #1c4735;
}

.cluster-chip-range {
  overflow: hidden;
  color: #7b8f83;
  font-family: var(--mono);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cluster-chip-progress {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: #617d6d;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.cluster-chip-bar {
  display: block;
  overflow: hidden;
  height: 3px;
  border-radius: 999px;
  background: rgba(77, 119, 98, 0.14);
}

.cluster-chip-bar > span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #7ebda4;
  transition: width 0.2s ease;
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

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.metadata-toggle {
  flex: none;
  margin-top: 4px;
  padding: 5px 10px;
  border: 1px solid rgba(70, 104, 91, 0.22);
  border-radius: 999px;
  background: #fbfdf8;
  color: #4f6d5d;
  font-family: var(--sans);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}

.metadata-toggle:hover {
  border-color: rgba(77, 119, 98, 0.45);
  background: #f3faf4;
  color: #2f4f3f;
}

.metadata-toggle:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

.metadata-denied {
  margin: 8px 0 0;
  padding: 6px 10px;
  border: 1px solid rgba(190, 92, 74, 0.26);
  border-radius: 8px;
  background: rgba(255, 245, 240, 0.82);
  color: #9a4434;
  font-size: 11px;
  line-height: 1.5;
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

.annotation-box {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.annotation-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.annotation-head h3 {
  margin: 0;
  color: #2f4c3e;
  font-family: var(--serif);
  font-size: 15px;
  font-weight: 700;
}

.annotation-progress {
  color: #7b8f83;
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.annotation-status {
  margin: 8px 0 0;
  color: #7a8f82;
  font-size: 11.5px;
  line-height: 1.65;
}

.annotation-status--mine {
  color: #3d6a55;
}

.annotation-status--mine strong {
  color: #24503c;
}

.annotation-status--locked {
  color: #8a6a4c;
}

.other-annotations {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(247, 251, 245, 0.72);
}

.other-annotations .annotation-status {
  margin: 0;
}

.other-annotations .annotation-status + .annotation-status {
  margin-top: 4px;
}

.label-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-top: 10px;
}

.label-chip {
  padding: 7px 6px;
  border: 1px solid rgba(77, 119, 98, 0.22);
  border-radius: 9px;
  background: #fbfdf8;
  color: #33523f;
  font-family: var(--sans);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}

.label-chip:hover:not(:disabled) {
  border-color: rgba(77, 119, 98, 0.45);
  background: #f3faf4;
}

.label-chip.is-active {
  border-color: #4f9378;
  background: #e8f5ec;
  color: #1f4634;
  font-weight: 600;
}

.label-chip:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.label-chip.is-active:disabled {
  opacity: 0.7;
}

.annotation-note {
  margin: 10px 0 0;
  color: #8a9b90;
  font-size: 11px;
  line-height: 1.7;
}

.annotation-error,
.annotation-notice {
  margin: 9px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
}

.annotation-error {
  color: #a45a45;
}

.annotation-notice {
  color: #3d6a55;
}

.annotation-submit {
  width: 100%;
  margin-top: 12px;
  padding: 9px 14px;
  border: 1px solid #3f725c;
  border-radius: 10px;
  background: #356b55;
  color: #fbfdf9;
  font-family: var(--sans);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.16s ease;
}

.annotation-submit:hover:not(:disabled) {
  background: #2c5d49;
}

.annotation-submit:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.annotation-submit:focus-visible,
.label-chip:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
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

  .clip-panel > .panel-head,
  .clip-panel > .metadata-denied,
  .clip-panel > .panel-lead {
    grid-column: 1 / -1;
  }

  .clip-facts {
    margin-top: 12px;
  }

  .annotation-box {
    align-self: end;
    margin-top: 12px;
  }

  .clip-panel--facts-hidden .annotation-box {
    grid-column: 1 / -1;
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

  .cluster-nav {
    padding: 12px 12px 13px;
  }

  .cluster-nav-hint {
    font-size: 11px;
  }

  .cluster-list {
    grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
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
  .nav-button,
  .cluster-chip,
  .label-chip,
  .annotation-submit {
    transition: none;
  }

  .cluster-chip-bar > span {
    transition: none;
  }

  .spinner {
    animation-duration: 1.8s;
  }
}
</style>
