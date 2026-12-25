<!--
  模块：宠派智能科技品牌首屏（`/`，`/landing` 重定向，视觉演示）
  职责：宋体大标题、水彩拱门/星点/小狗插画、暂停动效与响应式布局；右下角原创摄影师举相机拍向左边小狗；鼠标邻近点亮星点与 Canvas 漂浮粒子；2026-12-23 新增开场三幕——小狗偏左走两步（1s）→ 镜头斜向后拉进入重黑边取景框 → 拉远回首页、文字平稳升起。
  边界：不接后端业务；开场只在桌面且未减少动效时每文档播放一次，可点击/Esc 跳过；≤720px 跳过开场并沿用现有移动端布局；品牌首页链接指向 `/`，顶部「登录」按钮跳转 `/login`；全部插画与图标为原创 SVG/CSS，不搬运第三方素材。
  关联：用户 2026-12-20 视觉需求、2026-12-23 三幕开场细节；landingIntro.ts、components/LandingIntroOverlay.vue、三幕样图 frontend-opening-storyboard-20261223。
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import LandingIntroOverlay from '../components/LandingIntroOverlay.vue'
import {
  clamp,
  getIntroBezelTargets,
  getIntroCloseScale,
  getIntroWalkDistance,
  hasPlayedLandingIntro,
  INTRO_TIMING,
  isLandingIntroViewport,
  lerp,
  markLandingIntroPlayed,
  sampleLandingIntro,
  type IntroFrame,
} from '../landingIntro'

const paused = ref(false)
const toast = ref('')
const heroRef = ref<HTMLElement | null>(null)
const particleCanvas = ref<HTMLCanvasElement | null>(null)

const introActive = ref(false)
const introEligibleAtSetup =
  typeof window !== 'undefined' &&
  isLandingIntroViewport(window.innerWidth, window.innerHeight) &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
  !hasPlayedLandingIntro()
if (introEligibleAtSetup) introActive.value = true

type IntroMetrics = {
  width: number
  height: number
  restDogCenter: { x: number; y: number }
  dogPxPerUser: number
  closeScale: number
  walkDistance: number
  bobPx: number
  bezel: { side: number; top: number; bottom: number; radius: number }
  heroRise: number
  headerRise: number
  exploreRise: number
  photographerRise: number
}

type IntroDevApi = {
  seek: (elapsedMs: number) => boolean
  resume: () => void
  finish: () => void
}

const INTRO_STYLE_VARS = [
  '--intro-scene-x',
  '--intro-scene-y',
  '--intro-scene-scale',
  '--intro-dog-x',
  '--intro-dog-y',
  '--intro-gait-front-near',
  '--intro-gait-front-far',
  '--intro-gait-rear-near',
  '--intro-gait-rear-far',
  '--intro-vf-top',
  '--intro-vf-right',
  '--intro-vf-bottom',
  '--intro-vf-left',
  '--intro-vf-radius',
  '--intro-bezel-progress',
  '--intro-hud-opacity',
  '--intro-grain-opacity',
  '--intro-reticle-scale',
  '--intro-hero-y',
  '--intro-hero-opacity',
  '--intro-header-y',
  '--intro-header-opacity',
  '--intro-explore-y',
  '--intro-explore-opacity',
  '--intro-photo-y',
  '--intro-photo-opacity',
  '--intro-ambient-opacity',
] as const

type ParticleTone = 'gold' | 'mint' | 'cream'

type Mote = {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  alpha: number
  phase: number
  speed: number
  wobble: number
  tone: ParticleTone
}

type Spark = {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  maxLife: number
  size: number
  tone: ParticleTone
}

const PARTICLE_TONES: ParticleTone[] = ['gold', 'mint', 'cream']
const PARTICLE_RGB: Record<ParticleTone, [number, number, number]> = {
  gold: [232, 186, 108],
  mint: [121, 188, 161],
  cream: [255, 245, 214],
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
let flashTimer: ReturnType<typeof setTimeout> | undefined
let hoveredStar: SVGGElement | null = null
let lastTrailAt = 0
let animationFrame = 0
let lastParticleFrame = 0
let particleContext: CanvasRenderingContext2D | null = null
let particleWidth = 0
let particleHeight = 0
let motes: Mote[] = []
let sparks: Spark[] = []
let particleSprites: Record<ParticleTone, HTMLCanvasElement> | null = null
let reducedMotion = false
let introFrame = 0
let introStartAt = 0
let introFrozen = false
let introFrozenAt = 0
let introMetrics: IntroMetrics | null = null
let introRegions: HTMLElement[] = []

function notify(message: string) {
  toast.value = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.value = ''
  }, 2200)
}

function toggleMotion() {
  if (introActive.value) return
  paused.value = !paused.value
  notify(paused.value ? '动效已暂停' : '动效已继续')
}

function demoOnly(label: string) {
  notify(`${label}：演示页暂未接入`)
}

function pickTone(): ParticleTone {
  return PARTICLE_TONES[Math.floor(Math.random() * PARTICLE_TONES.length)] ?? 'mint'
}

function createMote(): Mote {
  return {
    x: Math.random() * particleWidth,
    y: Math.random() * particleHeight,
    vx: (Math.random() - 0.5) * 0.18,
    vy: -(0.1 + Math.random() * 0.34),
    r: 0.75 + Math.random() * 2.1,
    alpha: 0.3 + Math.random() * 0.52,
    phase: Math.random() * Math.PI * 2,
    speed: 0.75 + Math.random() * 1.45,
    wobble: 0.25 + Math.random() * 0.6,
    tone: pickTone(),
  }
}

function createSpark(
  x: number,
  y: number,
  vx: number,
  vy: number,
  life: number,
  size: number,
  tone: ParticleTone,
): Spark {
  return { x, y, vx, vy, life, maxLife: life, size, tone }
}

function addSpark(spark: Spark) {
  if (sparks.length >= 220) sparks.shift()
  sparks.push(spark)
}

function makeParticleSprite(tone: ParticleTone): HTMLCanvasElement {
  const sprite = document.createElement('canvas')
  sprite.width = 64
  sprite.height = 64
  const spriteContext = sprite.getContext('2d')
  if (!spriteContext) return sprite
  const [red, green, blue] = PARTICLE_RGB[tone]
  const gradient = spriteContext.createRadialGradient(32, 32, 0, 32, 32, 32)
  gradient.addColorStop(0, 'rgba(255, 255, 255, 0.95)')
  gradient.addColorStop(0.16, `rgba(${red}, ${green}, ${blue}, 0.92)`)
  gradient.addColorStop(0.42, `rgba(${red}, ${green}, ${blue}, 0.34)`)
  gradient.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0)`)
  spriteContext.fillStyle = gradient
  spriteContext.fillRect(0, 0, 64, 64)
  return sprite
}

function buildParticleSprites() {
  particleSprites = {
    gold: makeParticleSprite('gold'),
    mint: makeParticleSprite('mint'),
    cream: makeParticleSprite('cream'),
  }
}

function drawParticles() {
  const context = particleContext
  const sprites = particleSprites
  if (!context || !sprites) return
  context.clearRect(0, 0, particleWidth, particleHeight)

  const scrollOffset = (window.scrollY || 0) * 0.14
  const wrapHeight = particleHeight + 60
  for (const mote of motes) {
    const sprite = sprites[mote.tone]
    if (!sprite) continue
    let visibleY = (mote.y - scrollOffset + 30) % wrapHeight
    if (visibleY < 0) visibleY += wrapHeight
    visibleY -= 30
    const size = mote.r * 10
    const shimmer = 0.62 + 0.38 * Math.sin(mote.phase * 1.7 + 0.7)
    context.globalAlpha = Math.max(0, Math.min(1, mote.alpha * shimmer))
    context.drawImage(sprite, mote.x - size / 2, visibleY - size / 2, size, size)
  }

  for (const spark of sparks) {
    const sprite = sprites[spark.tone]
    if (!sprite) continue
    const progress = Math.max(0, spark.life / spark.maxLife)
    const size = spark.size * 12 * (0.72 + progress * 0.35)
    context.globalAlpha = Math.max(0, Math.min(1, progress * 0.95))
    context.drawImage(sprite, spark.x - size / 2, spark.y - size / 2, size, size)
  }
  context.globalAlpha = 1
}

function updateParticles(dt: number) {
  for (const mote of motes) {
    mote.phase += mote.speed * 0.018 * dt
    mote.x += (mote.vx + Math.sin(mote.phase * 0.8) * mote.wobble * 0.11) * dt
    mote.y += mote.vy * dt
    if (mote.y < -30) {
      mote.y = particleHeight + 20
      mote.x = Math.random() * particleWidth
    } else if (mote.y > particleHeight + 30) {
      mote.y = -20
    }
    if (mote.x < -30) mote.x = particleWidth + 20
    else if (mote.x > particleWidth + 30) mote.x = -20
  }

  for (let index = sparks.length - 1; index >= 0; index -= 1) {
    const spark = sparks[index]
    if (!spark) continue
    spark.life -= dt
    if (spark.life <= 0) {
      sparks.splice(index, 1)
      continue
    }
    spark.x += spark.vx * dt
    spark.y += spark.vy * dt
    spark.vx *= 0.985
    spark.vy = spark.vy * 0.985 + 0.008 * dt
  }
}

function animateParticles(now: number) {
  animationFrame = requestAnimationFrame(animateParticles)
  if (paused.value || reducedMotion || introActive.value) {
    lastParticleFrame = now
    return
  }
  if (!lastParticleFrame) lastParticleFrame = now
  const dt = Math.min((now - lastParticleFrame) / 16.6667, 2.5)
  lastParticleFrame = now
  updateParticles(dt)
  drawParticles()
}

function resizeParticleField() {
  const canvas = particleCanvas.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  particleWidth = Math.max(1, rect.width)
  particleHeight = Math.max(1, rect.height)
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(particleWidth * pixelRatio)
  canvas.height = Math.round(particleHeight * pixelRatio)
  particleContext = canvas.getContext('2d')
  if (particleContext) particleContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  const count = Math.min(72, Math.max(20, Math.round(particleWidth / 28)))
  motes = Array.from({ length: count }, () => createMote())
  sparks = []
  drawParticles()
}

function spawnSparkBurst(x: number, y: number, count = 8) {
  for (let index = 0; index < count; index += 1) {
    const angle = Math.random() * Math.PI * 2
    const speed = 0.55 + Math.random() * 1.8
    addSpark(
      createSpark(
        x,
        y,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed - 0.3,
        30 + Math.random() * 28,
        0.95 + Math.random() * 1.9,
        Math.random() > 0.36 ? 'gold' : 'cream',
      ),
    )
  }
}

function spawnPointerSpark(clientX: number, clientY: number) {
  if (paused.value || reducedMotion) return
  const canvas = particleCanvas.value
  if (!canvas) return
  const now = performance.now()
  if (now - lastTrailAt < 44) return
  lastTrailAt = now
  const rect = canvas.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) return
  addSpark(
    createSpark(
      x + (Math.random() - 0.5) * 12,
      y + (Math.random() - 0.5) * 12,
      (Math.random() - 0.5) * 0.55,
      (Math.random() - 0.5) * 0.55 - 0.12,
      24 + Math.random() * 24,
      0.8 + Math.random() * 1.35,
      pickTone(),
    ),
  )
}

function clearStarHover() {
  if (hoveredStar) {
    hoveredStar.classList.remove('is-lit', 'is-flashing')
    hoveredStar = null
  }
  if (flashTimer) {
    clearTimeout(flashTimer)
    flashTimer = undefined
  }
}

function updateStarHover(clientX: number, clientY: number) {
  const root = heroRef.value
  if (!root) return
  const anchors = Array.from(root.querySelectorAll<SVGGElement>('.star-anchor'))
  let nearest: SVGGElement | null = null
  let nearestDistance = Number.POSITIVE_INFINITY
  let nearestX = 0
  let nearestY = 0
  for (const anchor of anchors) {
    const rect = anchor.getBoundingClientRect()
    if (!rect.width && !rect.height) continue
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    const distance = Math.hypot(clientX - centerX, clientY - centerY)
    if (distance < nearestDistance) {
      nearest = anchor
      nearestDistance = distance
      nearestX = centerX
      nearestY = centerY
    }
  }
  const threshold = window.innerWidth < 760 ? 62 : 90
  if (nearest && nearestDistance <= threshold) {
    if (hoveredStar !== nearest) {
      clearStarHover()
      hoveredStar = nearest
      hoveredStar.classList.add('is-lit')
      void hoveredStar.getBoundingClientRect()
      hoveredStar.classList.add('is-flashing')
      const litStar = hoveredStar
      flashTimer = setTimeout(() => {
        if (litStar === hoveredStar) litStar.classList.remove('is-flashing')
      }, 940)
      if (!paused.value && !reducedMotion) {
        const canvas = particleCanvas.value
        if (canvas) {
          const rect = canvas.getBoundingClientRect()
          spawnSparkBurst(nearestX - rect.left, nearestY - rect.top, 9)
        }
      }
    }
  } else if (hoveredStar) {
    clearStarHover()
  }
}

function onPointerMove(event: PointerEvent) {
  if (introActive.value) return
  const el = heroRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const nx = (event.clientX - rect.left) / rect.width - 0.5
  const ny = (event.clientY - rect.top) / rect.height - 0.5
  el.style.setProperty('--px', nx.toFixed(3))
  el.style.setProperty('--py', ny.toFixed(3))
  el.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`)
  el.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`)
  updateStarHover(event.clientX, event.clientY)
  spawnPointerSpark(event.clientX, event.clientY)
}

function onPointerLeave() {
  if (introActive.value) return
  const el = heroRef.value
  if (!el) return
  el.style.setProperty('--px', '0')
  el.style.setProperty('--py', '0')
  clearStarHover()
}

function measureIntro(): IntroMetrics | null {
  const root = heroRef.value
  if (!root) return null
  const width = window.innerWidth
  const height = window.innerHeight
  if (!isLandingIntroViewport(width, height)) return null

  root.style.setProperty('--px', '0')
  root.style.setProperty('--py', '0')
  const dog = root.querySelector<SVGGElement>('.dog')
  const dogFloat = root.querySelector<SVGGElement>('.dog-float')
  if (!dog || !dogFloat) return null

  // 此时处于 is-intro 的初始回退态（场景 scale=1、狗动画与视差关闭），测得的就是最终几何位置。
  const rect = dog.getBoundingClientRect()
  if (rect.width < 80 || rect.height < 30) return null
  const ctm = dogFloat.getScreenCTM()
  const dogPxPerUser = ctm?.a || Math.max(width / 1920, height / 1080)
  if (!Number.isFinite(dogPxPerUser) || dogPxPerUser <= 0) return null

  return {
    width,
    height,
    restDogCenter: {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    },
    dogPxPerUser,
    closeScale: getIntroCloseScale(width, rect.width),
    walkDistance: getIntroWalkDistance(width),
    bobPx: clamp(height * 0.008, 5, 9),
    bezel: getIntroBezelTargets(width, height),
    heroRise: clamp(height * 0.06, 48, 66),
    headerRise: clamp(height * 0.02, 12, 22),
    exploreRise: clamp(height * 0.016, 10, 18),
    photographerRise: clamp(height * 0.032, 18, 34),
  }
}

function applyIntroFrame(frame: IntroFrame): void {
  const root = heroRef.value
  const metrics = introMetrics
  if (!root || !metrics) return

  const { width, height, restDogCenter } = metrics
  const centerX = width / 2
  const centerY = height / 2
  const scale = frame.sceneScale
  const holdCenterY = centerY + (metrics.bezel.top - metrics.bezel.bottom) / 2

  // 场景目标：狗静止中心最终落在哪；再反解 scene-art 的平移，使同一张场景连续完成 8.2×→4.7×→1×。
  let targetX = centerX + frame.arcX * width
  let targetY = centerY + (metrics.bezel.top - metrics.bezel.bottom) * 0.5 * frame.bezel + frame.arcY * height
  if (frame.phase === 'reveal' || frame.phase === 'done') {
    targetX = lerp(centerX, restDogCenter.x, frame.revealEase)
    targetY = lerp(holdCenterY, restDogCenter.y, frame.revealEase)
  }
  const sceneX = targetX - centerX - scale * (restDogCenter.x - centerX)
  const sceneY = targetY - centerY - scale * (restDogCenter.y - centerY)

  root.style.setProperty('--intro-scene-x', `${sceneX.toFixed(2)}px`)
  root.style.setProperty('--intro-scene-y', `${sceneY.toFixed(2)}px`)
  root.style.setProperty('--intro-scene-scale', scale.toFixed(5))

  // 狗的本地两步位移/起伏作用在 .dog-float 的 SVG 用户坐标上，按当前场景缩放换算。
  const userScale = metrics.dogPxPerUser * scale
  const walkScreenShift = -metrics.walkDistance * (1 - frame.walkProgress)
  const bobScreenShift = -metrics.bobPx * frame.gaitBob
  root.style.setProperty('--intro-dog-x', `${(walkScreenShift / userScale).toFixed(3)}px`)
  root.style.setProperty('--intro-dog-y', `${(bobScreenShift / userScale).toFixed(3)}px`)

  // 第一幕两步：前近腿先迈、后近腿蹬地，远侧腿反相小幅配合；第二步换相。
  const swing = frame.gaitSwing * 10
  root.style.setProperty('--intro-gait-front-near', `${(-swing).toFixed(2)}deg`)
  root.style.setProperty('--intro-gait-front-far', `${(swing * 0.6).toFixed(2)}deg`)
  root.style.setProperty('--intro-gait-rear-near', `${(swing * 0.8).toFixed(2)}deg`)
  root.style.setProperty('--intro-gait-rear-far', `${(-swing * 0.6).toFixed(2)}deg`)

  const bezel = frame.bezel
  root.style.setProperty('--intro-vf-left', `${(metrics.bezel.side * bezel).toFixed(2)}px`)
  root.style.setProperty('--intro-vf-right', `${(metrics.bezel.side * bezel).toFixed(2)}px`)
  root.style.setProperty('--intro-vf-top', `${(metrics.bezel.top * bezel).toFixed(2)}px`)
  root.style.setProperty('--intro-vf-bottom', `${(metrics.bezel.bottom * bezel).toFixed(2)}px`)
  root.style.setProperty('--intro-vf-radius', `${(metrics.bezel.radius * bezel).toFixed(2)}px`)
  root.style.setProperty('--intro-bezel-progress', bezel.toFixed(4))
  root.style.setProperty('--intro-hud-opacity', frame.hud.toFixed(4))
  root.style.setProperty('--intro-grain-opacity', (frame.hud * 0.75).toFixed(4))
  root.style.setProperty('--intro-reticle-scale', (1 + (1 - frame.focusLock) * 0.03).toFixed(4))

  root.style.setProperty('--intro-hero-opacity', frame.hero.toFixed(4))
  root.style.setProperty('--intro-hero-y', `${((1 - frame.hero) * metrics.heroRise).toFixed(2)}px`)
  root.style.setProperty('--intro-header-opacity', frame.header.toFixed(4))
  root.style.setProperty('--intro-header-y', `${((1 - frame.header) * metrics.headerRise).toFixed(2)}px`)
  root.style.setProperty('--intro-explore-opacity', (frame.explore * 0.82).toFixed(4))
  root.style.setProperty('--intro-explore-y', `${((1 - frame.explore) * metrics.exploreRise).toFixed(2)}px`)
  root.style.setProperty('--intro-photo-opacity', frame.photographer.toFixed(4))
  root.style.setProperty('--intro-photo-y', `${((1 - frame.photographer) * metrics.photographerRise).toFixed(2)}px`)
  root.style.setProperty('--intro-ambient-opacity', frame.ambient.toFixed(4))
}

function handleIntroKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && introActive.value) {
    event.preventDefault()
    finishIntro()
  }
}

function finishIntro(): void {
  if (introFrame) {
    cancelAnimationFrame(introFrame)
    introFrame = 0
  }
  window.removeEventListener('keydown', handleIntroKeydown)
  for (const region of introRegions) region.inert = false
  introRegions = []
  const root = heroRef.value
  const wasActive = introActive.value
  let scene: HTMLElement | null = null
  let photographer: HTMLElement | null = null
  if (root) {
    if (wasActive) {
      // 收尾这一帧暂停场景/摄影师的 0.9s 视差过渡，让最后一帧与最终静态布局无缝对接；下一帧恢复。
      scene = root.querySelector<HTMLElement>('.scene-art')
      photographer = root.querySelector<HTMLElement>('.photographer')
      scene?.style.setProperty('transition', 'none')
      photographer?.style.setProperty('transition', 'none')
    }
    for (const name of INTRO_STYLE_VARS) root.style.removeProperty(name)
  }
  introMetrics = null
  introFrozen = false
  introFrozenAt = 0
  if (wasActive) {
    introActive.value = false
    if (root) {
      requestAnimationFrame(() => {
        scene?.style.removeProperty('transition')
        photographer?.style.removeProperty('transition')
      })
    }
  }
}

function introTick(now: number): void {
  if (!introActive.value || introFrozen) return
  const elapsed = now - introStartAt
  if (elapsed >= INTRO_TIMING.total) {
    finishIntro()
    return
  }
  applyIntroFrame(sampleLandingIntro(elapsed, introMetrics?.closeScale))
  introFrame = requestAnimationFrame(introTick)
}

function startIntro(): void {
  const root = heroRef.value
  if (!root) {
    introActive.value = false
    return
  }
  const metrics = measureIntro()
  if (!metrics) {
    introActive.value = false
    return
  }
  introMetrics = metrics
  markLandingIntroPlayed()
  introRegions = Array.from(root.querySelectorAll<HTMLElement>('.site-header, .hero, .explore'))
  for (const region of introRegions) region.inert = true
  window.addEventListener('keydown', handleIntroKeydown)
  introStartAt = performance.now()
  introFrozen = false
  introFrozenAt = 0
  applyIntroFrame(sampleLandingIntro(0, metrics.closeScale))

  // 仅开发构建提供定格/继续/结束句柄，供无头 Edge 在准确时间点抽帧；生产构建由 Vite 常量折叠剔除。
  if (import.meta.env.DEV) {
    ;(window as Window & { __landingIntroDev?: IntroDevApi }).__landingIntroDev = {
      seek(elapsedMs: number) {
        if (!introActive.value || !introMetrics) return false
        if (introFrame) cancelAnimationFrame(introFrame)
        introFrame = 0
        introFrozen = true
        introFrozenAt = clamp(elapsedMs, 0, INTRO_TIMING.total)
        applyIntroFrame(sampleLandingIntro(introFrozenAt, introMetrics.closeScale))
        return true
      },
      resume() {
        if (!introActive.value || !introFrozen) return
        introFrozen = false
        introStartAt = performance.now() - introFrozenAt
        introFrame = requestAnimationFrame(introTick)
      },
      finish() {
        finishIntro()
      },
    }
  }

  introFrame = requestAnimationFrame(introTick)
}

function handleWindowResize(): void {
  resizeParticleField()
  // 开场靠启动时实测的狗中心反解变换；中途改变尺寸/进入窄屏时直接收尾到最终页，避免错位。
  if (introActive.value) finishIntro()
}

onMounted(() => {
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  buildParticleSprites()
  resizeParticleField()
  window.addEventListener('resize', handleWindowResize)
  if (introActive.value) startIntro()
  if (!reducedMotion) animationFrame = requestAnimationFrame(animateParticles)
})

onBeforeUnmount(() => {
  finishIntro()
  window.removeEventListener('resize', handleWindowResize)
  if (animationFrame) cancelAnimationFrame(animationFrame)
  if (toastTimer) clearTimeout(toastTimer)
  clearStarHover()
})
</script>

<template>
  <div
    ref="heroRef"
    class="landing"
    :class="{ 'is-paused': paused, 'is-intro': introActive }"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <div class="scene" aria-hidden="true">
      <svg class="scene-art" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice">
        <defs>
          <radialGradient id="sunAura" cx="50%" cy="50%" r="50%">
            <stop offset="0" stop-color="#ffd58f" stop-opacity=".92" />
            <stop offset=".45" stop-color="#f6c474" stop-opacity=".5" />
            <stop offset="1" stop-color="#f6c474" stop-opacity="0" />
          </radialGradient>
          <radialGradient id="sunBody" cx="38%" cy="35%" r="72%">
            <stop offset="0" stop-color="#ffe7b8" />
            <stop offset=".55" stop-color="#f5c77a" />
            <stop offset="1" stop-color="#e8a959" />
          </radialGradient>
          <radialGradient id="starHalo" cx="50%" cy="50%" r="50%">
            <stop offset="0" stop-color="#fff8d9" stop-opacity=".96" />
            <stop offset=".3" stop-color="#f6d68a" stop-opacity=".5" />
            <stop offset="1" stop-color="#f6d68a" stop-opacity="0" />
          </radialGradient>
          <linearGradient id="archWash" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#b9e4d1" stop-opacity=".72" />
            <stop offset=".55" stop-color="#d8f0e5" stop-opacity=".5" />
            <stop offset="1" stop-color="#f4fcf7" stop-opacity=".18" />
          </linearGradient>
          <linearGradient id="groundFade" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#e1f2e9" stop-opacity="0" />
            <stop offset=".36" stop-color="#d8efe4" stop-opacity=".62" />
            <stop offset="1" stop-color="#edf7f1" stop-opacity=".92" />
          </linearGradient>
          <linearGradient id="waterLine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#94c6b2" stop-opacity=".12" />
            <stop offset=".45" stop-color="#94c6b2" stop-opacity=".68" />
            <stop offset="1" stop-color="#94c6b2" stop-opacity=".1" />
          </linearGradient>
          <filter id="blurBig" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="70" />
          </filter>
          <filter id="blurSoft" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="20" />
          </filter>
          <filter id="watercolor" x="-15%" y="-10%" width="130%" height="120%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.008 0.013"
              numOctaves="3"
              seed="12"
              result="noise"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="17"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>

        <!-- 水彩底雾：柔和薄荷/奶油/桃色光斑 -->
        <g filter="url(#blurBig)">
          <ellipse cx="1470" cy="410" rx="520" ry="370" fill="#c9ebdc" opacity=".66" />
          <ellipse cx="1760" cy="770" rx="420" ry="250" fill="#b9e3d3" opacity=".55" />
          <ellipse cx="820" cy="160" rx="530" ry="240" fill="#e6f4eb" opacity=".85" />
          <ellipse cx="200" cy="910" rx="560" ry="300" fill="#fff2df" opacity=".7" />
          <ellipse cx="1230" cy="940" rx="560" ry="210" fill="#e5f4ec" opacity=".72" />
          <ellipse cx="1550" cy="260" rx="300" ry="230" fill="#ffe2b5" opacity=".34" />
        </g>

        <!-- 暖阳与光晕 -->
        <g class="sun-group">
          <circle cx="1492" cy="398" r="236" fill="url(#sunAura)" />
          <circle cx="1492" cy="396" r="102" fill="url(#sunBody)" opacity=".94" />
        </g>

        <!-- 轨道线 -->
        <g class="orbit-ring">
          <ellipse
            cx="1492"
            cy="405"
            rx="342"
            ry="144"
            transform="rotate(-17 1492 405)"
            fill="none"
            stroke="#c9b88f"
            stroke-width="2.2"
            opacity=".58"
          />
          <ellipse
            cx="1492"
            cy="405"
            rx="382"
            ry="176"
            transform="rotate(-17 1492 405)"
            fill="none"
            stroke="#c9b88f"
            stroke-width="1.4"
            opacity=".21"
          />
          <circle cx="1760" cy="287" r="4.8" fill="#d2a05c" opacity=".8" />
          <circle cx="1285" cy="548" r="3.2" fill="#d2a05c" opacity=".55" />
        </g>

        <!-- 地面水光 -->
        <path
          d="M0 858 C 250 840 430 864 715 854 C 1010 844 1240 870 1520 858 C 1710 850 1830 862 1920 846 L1920 1080 L0 1080 Z"
          fill="url(#groundFade)"
        />

        <!-- 远处左侧拱廊（水彩淡线） -->
        <g class="arcade-left" filter="url(#watercolor)" opacity=".82">
          <path d="M-70 646 H 772 V 864 H -70 Z" fill="#e1f3ea" opacity=".28" />
          <path d="M-70 638 H 786 V 664 H -70 Z" fill="#c6e6d8" opacity=".5" />
          <path d="M-70 638 H 786" fill="none" stroke="#8cc3ad" stroke-width="5" />
          <path d="M-70 664 H 780" fill="none" stroke="#a8d5c2" stroke-width="2.4" opacity=".8" />
          <g fill="#d8efe4" fill-opacity=".38" stroke="#91c7b2" stroke-width="4.5">
            <path d="M-52 864 V 720 C -52 688 -34 672 -11 672 C 12 672 30 688 30 720 V 864 Z" />
            <path d="M68 864 V 720 C 68 688 86 672 109 672 C 132 672 150 688 150 720 V 864 Z" />
            <path d="M188 864 V 720 C 188 688 206 672 229 672 C 252 672 270 688 270 720 V 864 Z" />
            <path d="M308 864 V 720 C 308 688 326 672 349 672 C 372 672 390 688 390 720 V 864 Z" />
            <path d="M428 864 V 720 C 428 688 446 672 469 672 C 492 672 510 688 510 720 V 864 Z" />
            <path d="M548 864 V 720 C 548 688 566 672 589 672 C 612 672 630 688 630 720 V 864 Z" />
            <path d="M668 864 V 720 C 668 688 686 672 709 672 C 732 672 750 688 750 720 V 864 Z" />
          </g>
          <g fill="none" stroke="#b9dccc" stroke-width="1.8" opacity=".7">
            <path d="M-52 704 H 750" />
            <path d="M30 650 V 858 M150 650 V 858 M270 650 V 858 M390 650 V 858 M510 650 V 858 M630 650 V 858" />
          </g>
          <path d="M-70 864 H 790" fill="none" stroke="#9cccb9" stroke-width="6" opacity=".8" />
        </g>

        <!-- 右侧较远的拱廊 -->
        <g class="arcade-right" filter="url(#watercolor)" opacity=".84">
          <path d="M1438 566 H 1930 V 886 H 1438 Z" fill="#d6eee3" opacity=".32" />
          <path d="M1426 558 H 1930 V 596 H 1426 Z" fill="#bde2d4" opacity=".48" />
          <path d="M1426 558 H 1930" fill="none" stroke="#86bea7" stroke-width="5" />
          <path d="M1438 596 H 1930" fill="none" stroke="#a6d5c2" stroke-width="2.4" opacity=".85" />
          <g fill="#d1ecdf" fill-opacity=".36" stroke="#82bea7" stroke-width="5.5">
            <path d="M1478 884 V 694 C 1478 646 1507 616 1547 616 C 1587 616 1616 646 1616 694 V 884 Z" />
            <path d="M1644 884 V 682 C 1644 634 1673 604 1713 604 C 1753 604 1782 634 1782 682 V 884 Z" />
            <path d="M1810 884 V 662 C 1810 618 1838 590 1874 590 C 1910 590 1936 618 1936 662 V 884 Z" />
          </g>
          <g fill="#c0e3d5" opacity=".62">
            <rect x="1430" y="596" width="36" height="288" rx="4" />
            <rect x="1610" y="596" width="30" height="290" rx="4" />
            <rect x="1782" y="596" width="30" height="290" rx="4" />
          </g>
          <g fill="none" stroke="#a2d2bf" stroke-width="2.2" opacity=".72">
            <path d="M1438 748 H 1930" />
            <path d="M1438 866 H 1930" />
          </g>
          <path d="M1438 884 H 1930" fill="none" stroke="#8dc4ae" stroke-width="6" opacity=".85" />
        </g>

        <!-- 主拱门：画面右侧的视觉锚点 -->
        <g class="main-arch">
          <path
            d="M1016 862 V 507 C 1016 411 1098 354 1196 354 C 1294 354 1376 411 1376 507 V 862 Z"
            fill="url(#archWash)"
            filter="url(#watercolor)"
            opacity=".9"
          />
          <path
            d="M1016 862 V 507 C 1016 411 1098 354 1196 354 C 1294 354 1376 411 1376 507 V 862"
            fill="none"
            stroke="#8bc9b2"
            stroke-width="11"
            stroke-linecap="round"
          />
          <path
            d="M1072 862 V 536 C 1072 462 1126 413 1196 413 C 1266 413 1320 462 1320 536 V 862"
            fill="none"
            stroke="#b0dcc9"
            stroke-width="5"
            opacity=".95"
          />
          <path
            d="M1016 862 H 1376"
            fill="none"
            stroke="#85c0a8"
            stroke-width="10"
            stroke-linecap="round"
            opacity=".85"
          />
          <path
            d="M980 884 H 1412 M 944 907 H 1448"
            fill="none"
            stroke="#a8d4c2"
            stroke-width="4.5"
            opacity=".68"
          />
          <!-- 顶部小亭 -->
          <g fill="none" stroke="#96cab5" stroke-width="4.5" stroke-linejoin="round">
            <path d="M1185 354 V 318 H 1207 V 354" />
            <path d="M1173 318 H 1219" />
            <path d="M1183 318 C 1183 302 1196 292 1196 276 C 1196 292 1209 302 1209 318" />
            <path d="M1196 276 V 266" />
            <circle cx="1196" cy="262" r="3" fill="#96cab5" />
          </g>
          <!-- 水面淡影 -->
          <g filter="url(#blurSoft)" opacity=".26">
            <rect x="1056" y="886" width="280" height="60" fill="#a9d7c3" />
          </g>
        </g>

        <!-- 小狗：原创线稿，在庭院中慢慢走过 -->
        <g class="dog-float">
          <ellipse cx="590" cy="881" rx="92" ry="10" fill="#b7d9c9" opacity=".38" />
          <g
            class="dog"
            transform="translate(512 790) scale(1.1)"
            fill="#eadbc2"
            stroke="#557567"
            stroke-width="2.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M35 43 C 16 46 4 34 10 19 C 16 6 34 10 31 25 C 29 34 19 35 15 29"
              fill="#eadbc2"
            />
            <rect class="dog-leg dog-leg--rear-far" x="45" y="54" width="12" height="24" rx="6" fill="#eadbc2" />
            <rect class="dog-leg dog-leg--rear-near" x="58" y="54" width="12" height="24" rx="6" fill="#eadbc2" />
            <rect class="dog-leg dog-leg--front-far" x="100" y="54" width="12" height="24" rx="6" fill="#eadbc2" />
            <rect class="dog-leg dog-leg--front-near" x="114" y="52" width="12" height="26" rx="6" fill="#eadbc2" />
            <path
              d="M34 51 C 38 32 82 28 110 38 C 124 43 130 54 122 63 C 105 69 65 69 41 62 C 34 60 32 56 34 51 Z"
              fill="#eadbc2"
            />
            <path
              d="M112 45 C 108 31 117 19 132 17 C 144 15 153 22 157 31 L 165 35 C 168 42 163 48 155 49 L 143 50 C 136 55 121 53 115 47 Z"
              fill="#eadbc2"
            />
            <path d="M123 20 L 129 5 L 139 18 Z" fill="#d7c4a6" />
            <path d="M141 18 L 151 6 L 153 23 Z" fill="#d7c4a6" />
            <path
              d="M143 34 C 150 29 160 31 165 37 C 165 44 159 48 151 47 C 145 46 141 42 143 34 Z"
              fill="#fbf7ed"
              stroke="none"
            />
            <circle cx="145" cy="31" r="2.1" fill="#3f5e52" stroke="none" />
            <ellipse cx="163" cy="37" rx="3.6" ry="2.9" fill="#3f5e52" stroke="none" />
            <path d="M116 45 C 122 50 130 53 138 52" fill="none" stroke="#cf8b6f" stroke-width="4" />
            <path
              d="M155 43 C 158 45 161 44 163 41"
              fill="none"
              stroke="#557567"
              stroke-width="1.8"
              opacity=".7"
            />
            <path d="M48 76 H 55 M 109 76 H 116" fill="none" stroke-width="2" opacity=".65" />
          </g>
        </g>

        <!-- 星点与光粒：star-anchor 供鼠标邻近点亮 / 闪烁，halo 提供柔光 -->
        <g class="sparkles" fill="#7ebda4">
          <g class="star-anchor" transform="translate(812 264) scale(1.15)">
            <circle class="star-halo" r="26" fill="url(#starHalo)" />
            <path class="twinkle" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(922 190) scale(.75)">
            <circle class="star-halo" r="26" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1278 202) scale(.62)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1620 248) scale(1.05)">
            <circle class="star-halo" r="26" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1690 642) scale(.9)">
            <circle class="star-halo" r="25" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(840 600) scale(.8)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1036 264) scale(.56)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1780 492) scale(.68)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1510 176) scale(.72)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" style="animation-delay: -0.9s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1812 310) scale(.58)">
            <circle class="star-halo" r="22" fill="url(#starHalo)" />
            <path class="twinkle" style="animation-delay: -2.1s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(760 386) scale(.54)">
            <circle class="star-halo" r="22" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" style="animation-delay: -1.6s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1598 752) scale(.76)">
            <circle class="star-halo" r="24" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" style="animation-delay: -2.8s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(944 748) scale(.64)">
            <circle class="star-halo" r="23" fill="url(#starHalo)" />
            <path class="twinkle" style="animation-delay: -0.4s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1120 162) scale(.56)">
            <circle class="star-halo" r="22" fill="url(#starHalo)" />
            <path class="twinkle" style="animation-delay: -3.2s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(1846 676) scale(.55)">
            <circle class="star-halo" r="22" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" style="animation-delay: -1.1s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="star-anchor" transform="translate(716 184) scale(.52)">
            <circle class="star-halo" r="22" fill="url(#starHalo)" />
            <path class="twinkle twinkle-gold" style="animation-delay: -2.5s" d="M0 -13 C 2 -5 5 -2 13 0 C 5 2 2 5 0 13 C -2 5 -5 2 -13 0 C -5 -2 -2 -5 0 -13 Z" />
          </g>
          <g class="twinkle-dots" fill="#77b89e">
            <circle cx="902" cy="494" r="2.6" />
            <circle cx="1060" cy="654" r="2.2" />
            <circle cx="1344" cy="300" r="2.4" />
            <circle cx="1660" cy="352" r="2.8" />
            <circle cx="1710" cy="520" r="2.2" />
            <circle cx="980" cy="220" r="2" />
          </g>
          <g class="twinkle-dots twinkle-gold">
            <circle cx="864" cy="242" r="2.5" />
            <circle cx="1422" cy="680" r="2.6" />
            <circle cx="1744" cy="406" r="2.1" />
            <circle cx="980" cy="712" r="2" />
          </g>
        </g>

        <!-- 地面细微波纹 -->
        <g fill="none" stroke="url(#waterLine)" stroke-width="2" opacity=".7">
          <path d="M0 944 C 280 930 520 950 800 942 C 1080 934 1320 952 1920 932" />
          <path d="M0 986 C 300 976 560 992 860 982 C 1140 974 1440 990 1920 974" opacity=".6" />
          <path d="M1120 918 C 1280 910 1420 918 1590 908" opacity=".5" />
        </g>
      </svg>

      <!-- 摄影师：右下角举相机对着左边小狗拍摄的原创线稿人物 -->
      <svg class="photographer" viewBox="0 0 320 380" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="photographerCoat" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#f8ebcb" />
            <stop offset="1" stop-color="#ecd7ae" />
          </linearGradient>
          <linearGradient id="photographerVest" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#9cc5b0" />
            <stop offset="1" stop-color="#76a38e" />
          </linearGradient>
          <radialGradient id="photographerLens" cx=".35" cy=".28" r=".8">
            <stop offset="0" stop-color="#d7f5e7" />
            <stop offset=".42" stop-color="#7fbea8" />
            <stop offset="1" stop-color="#2f5548" />
          </radialGradient>
        </defs>

        <ellipse cx="192" cy="357" rx="128" ry="14" fill="#a9d4c2" opacity=".36" />
        <ellipse cx="190" cy="357" rx="74" ry="7" fill="#7fb49f" opacity=".16" />

        <g class="photographer-figure">
          <!-- 后腿与鞋 -->
          <path
            d="M 215 251 C 216 279 223 310 234 340 L 265 335 C 255 307 250 278 249 245 Z"
            fill="#36584b"
            stroke="#557567"
            stroke-width="2.6"
            stroke-linejoin="round"
          />
          <path
            d="M 232 336 C 232 345 238 351 248 353 L 278 355 C 286 353 286 344 279 340 L 263 331 Z"
            fill="#d5b182"
            stroke="#557567"
            stroke-width="2.6"
            stroke-linejoin="round"
          />
          <path d="M 239 349 L 275 351" stroke="#f4e5c9" stroke-width="2" opacity=".65" stroke-linecap="round" />

          <!-- 前腿与鞋 -->
          <path
            d="M 164 252 C 157 281 155 310 161 339 L 194 340 C 192 312 197 282 207 254 Z"
            fill="#3f6355"
            stroke="#557567"
            stroke-width="2.6"
            stroke-linejoin="round"
          />
          <path
            d="M 148 335 C 145 344 148 352 159 354 L 196 355 C 203 353 203 345 195 342 L 190 332 Z"
            fill="#dfc08f"
            stroke="#557567"
            stroke-width="2.6"
            stroke-linejoin="round"
          />
          <path d="M 157 350 L 192 351" stroke="#f4e5c9" stroke-width="2" opacity=".65" stroke-linecap="round" />
          <path d="M 178 276 C 174 296 173 313 176 331" stroke="#628572" stroke-width="1.8" opacity=".55" stroke-linecap="round" />
          <path d="M 229 274 C 233 292 239 307 246 323" stroke="#5f8170" stroke-width="1.8" opacity=".5" stroke-linecap="round" />

          <!-- 米色外套 -->
          <path
            d="M 199 136 C 226 127 258 138 276 161 C 289 180 290 211 280 243 C 273 266 261 282 242 289 L 178 288 C 157 284 144 270 141 247 C 140 232 145 215 151 197 C 160 169 175 148 199 136 Z"
            fill="url(#photographerCoat)"
            stroke="#557567"
            stroke-width="3"
            stroke-linejoin="round"
          />
          <path d="M 237 278 C 237 266 240 257 246 248" fill="none" stroke="#c3a878" stroke-width="1.8" opacity=".75" stroke-linecap="round" />

          <!-- 薄荷色摄影马甲 -->
          <path
            d="M 192 147 C 214 139 245 144 263 160 C 272 169 277 184 277 202 L 275 231 C 267 256 238 272 192 274 C 170 271 157 260 153 246 L 158 206 C 163 180 175 158 192 147 Z"
            fill="url(#photographerVest)"
            stroke="#557567"
            stroke-width="2.4"
            stroke-linejoin="round"
          />
          <path
            d="M 188 148 L 218 172 L 241 146 C 225 151 204 151 188 148 Z"
            fill="#f4e5c3"
            stroke="#557567"
            stroke-width="2"
            stroke-linejoin="round"
          />
          <path
            d="M 222 202 L 262 201 L 263 232 C 251 238 234 238 223 232 Z"
            fill="#89b19e"
            stroke="#557567"
            stroke-width="2"
            stroke-linejoin="round"
          />
          <path d="M 223 209 L 262 208" stroke="#e3d1aa" stroke-width="1.6" opacity=".7" />
          <circle cx="212" cy="184" r="2.6" fill="#ecd7aa" stroke="#557567" stroke-width="1.3" />
          <circle cx="209" cy="210" r="2.6" fill="#ecd7aa" stroke="#557567" stroke-width="1.3" />
          <circle cx="207" cy="236" r="2.6" fill="#ecd7aa" stroke="#557567" stroke-width="1.3" />

          <!-- 袖子：两臂抬起举相机 -->
          <path
            d="M 244 160 C 229 175 211 188 196 185 C 181 182 171 163 166 149"
            fill="none"
            stroke="#557567"
            stroke-width="31"
            stroke-linecap="round"
          />
          <path
            d="M 244 160 C 229 175 211 188 196 185 C 181 182 171 163 166 149"
            fill="none"
            stroke="#f3e1bb"
            stroke-width="25.5"
            stroke-linecap="round"
          />
          <path
            d="M 189 160 C 174 178 158 197 145 199 C 131 201 120 176 113 153"
            fill="none"
            stroke="#557567"
            stroke-width="32"
            stroke-linecap="round"
          />
          <path
            d="M 189 160 C 174 178 158 197 145 199 C 131 201 120 176 113 153"
            fill="none"
            stroke="#f3e1bb"
            stroke-width="26"
            stroke-linecap="round"
          />
          <path d="M 113 142 L 126 150" stroke="#c6a773" stroke-width="2.8" stroke-linecap="round" />

          <!-- 相机背带 -->
          <path
            d="M 186 84 C 201 99 216 117 231 133"
            fill="none"
            stroke="#c29a5f"
            stroke-width="4.2"
            stroke-linecap="round"
          />
          <path
            d="M 188 85 C 202 100 216 116 230 131"
            fill="none"
            stroke="#ecd6a4"
            stroke-width="1.2"
            stroke-linecap="round"
            opacity=".8"
          />

          <!-- 脖颈与头部 -->
          <path
            d="M 213 111 L 240 110 L 243 140 C 233 148 221 147 210 140 Z"
            fill="#f1d4b8"
            stroke="#557567"
            stroke-width="2.5"
            stroke-linejoin="round"
          />
          <path
            d="M 194 84 C 194 60 212 44 235 45 C 258 46 272 63 269 88 C 266 108 251 124 231 124 C 212 124 197 107 194 84 Z"
            fill="#f3d7bc"
            stroke="#557567"
            stroke-width="2.8"
            stroke-linejoin="round"
          />
          <path
            d="M 200 87 C 198 64 212 48 233 47 C 255 47 269 63 268 84 C 268 96 262 107 252 114 L 242 102 C 250 94 253 78 244 68 C 230 55 209 64 205 86 Z"
            fill="#6f5a46"
            stroke="#557567"
            stroke-width="2.3"
            stroke-linejoin="round"
          />
          <ellipse cx="253" cy="96" rx="7" ry="9" fill="#f1d2b5" stroke="#557567" stroke-width="2" />
          <path d="M 251 92 C 255 94 255 98 252 101" fill="none" stroke="#557567" stroke-width="1.5" stroke-linecap="round" opacity=".7" />
          <ellipse cx="247" cy="101" rx="8" ry="4.5" fill="#e5a58d" opacity=".35" />
          <path d="M 230 83 Q 238 79 246 83" fill="none" stroke="#557567" stroke-width="2" stroke-linecap="round" />
          <circle cx="238" cy="91" r="2.4" fill="#3f5e52" />
          <path d="M 219 108 Q 225 113 232 109" fill="none" stroke="#557567" stroke-width="2.2" stroke-linecap="round" />
          <path
            d="M 187 78 C 188 55 207 38 233 38 C 255 38 271 52 276 74 C 257 64 232 64 214 70 C 202 74 193 79 187 83 Z"
            fill="#dcb982"
            stroke="#557567"
            stroke-width="2.5"
            stroke-linejoin="round"
          />
          <path d="M 230 39 C 231 34 235 30 240 30" fill="none" stroke="#557567" stroke-width="2.2" stroke-linecap="round" />
          <path d="M 190 76 C 209 67 244 63 272 72" fill="none" stroke="#a98755" stroke-width="2" opacity=".7" />

          <!-- 相机机身与镜头（镜头朝左对准小狗） -->
          <rect x="94" y="82" width="106" height="56" rx="13" fill="#335045" stroke="#557567" stroke-width="2.8" />
          <path
            d="M 136 82 L 142 68 C 144 64 147 62 151 62 L 172 62 C 176 62 179 64 181 68 L 188 82 Z"
            fill="#3d5e51"
            stroke="#557567"
            stroke-width="2.4"
            stroke-linejoin="round"
          />
          <rect x="102" y="91" width="28" height="5" rx="2.5" fill="#e8d19f" opacity=".6" />
          <circle cx="186" cy="91" r="5" fill="#d8b37a" stroke="#557567" stroke-width="1.6" />
          <path d="M 104 124 H 138" stroke="#8ba698" stroke-width="2" opacity=".55" stroke-linecap="round" />
          <rect x="74" y="92" width="34" height="38" rx="9" fill="#2c483e" stroke="#557567" stroke-width="2.4" />
          <circle cx="71" cy="111" r="25" fill="#29463c" stroke="#557567" stroke-width="2.8" />
          <circle cx="71" cy="111" r="19" fill="url(#photographerLens)" stroke="#c6a26c" stroke-width="1.8" />
          <circle cx="65" cy="104" r="5" fill="#f3fff8" opacity=".58" />
          <path d="M 83 104 C 88 110 88 116 82 121" fill="none" stroke="#e2c995" stroke-width="1.8" stroke-linecap="round" opacity=".75" />

          <!-- 握着相机的手 -->
          <ellipse cx="121" cy="141" rx="12" ry="14" transform="rotate(-20 121 141)" fill="#f3d7ba" stroke="#557567" stroke-width="2.3" />
          <path d="M 113 136 Q 118 132 124 133" fill="none" stroke="#557567" stroke-width="1.8" stroke-linecap="round" opacity=".8" />
          <ellipse cx="174" cy="139" rx="11" ry="13" transform="rotate(22 174 139)" fill="#f3d7ba" stroke="#557567" stroke-width="2.3" />
          <path d="M 170 134 Q 176 133 179 138" fill="none" stroke="#557567" stroke-width="1.8" stroke-linecap="round" opacity=".8" />
        </g>

        <!-- 拍摄中的轻闪光点（暂停动效时同步暂停） -->
        <g class="camera-flash" fill="#f2d38a">
          <path d="M 34 49 C 36 60 43 67 54 69 C 43 71 36 78 34 89 C 32 78 25 71 14 69 C 25 67 32 60 34 49 Z" />
          <path d="M 59 43 L 64 50 M 81 54 L 73 59 M 13 100 L 22 95" stroke="#f2d38a" stroke-width="2.6" stroke-linecap="round" />
        </g>
      </svg>
      <canvas ref="particleCanvas" class="particle-field"></canvas>
      <div class="pointer-glow" />
    </div>

    <header class="site-header">
      <RouterLink to="/" class="brand" aria-label="宠派智能科技 首页">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 44 44" fill="none">
            <rect x="1" y="1" width="42" height="42" rx="13" fill="#eaf7f0" stroke="#a9d6c2" />
            <path
              d="M14 20.5 C14 17.5 16.2 15.6 19 16.2 L22 11.5 L25 16.2 C27.8 15.6 30 17.5 30 20.5 C30 24 27.2 26.5 22 26.5 C16.8 26.5 14 24 14 20.5 Z"
              fill="#f2dfbd"
              stroke="#46685b"
              stroke-width="2"
              stroke-linejoin="round"
            />
            <path
              d="M14.4 19 L12.2 14.2 L17.4 14.8 M29.6 19 L31.8 14.2 L26.6 14.8"
              fill="#d6b88d"
              stroke="#46685b"
              stroke-width="2"
              stroke-linejoin="round"
            />
            <circle cx="19.4" cy="20.2" r="1.2" fill="#46685b" />
            <circle cx="24.6" cy="20.2" r="1.2" fill="#46685b" />
            <path
              d="M20.7 22.4 Q22 23.8 23.3 22.4"
              stroke="#46685b"
              stroke-width="1.7"
              stroke-linecap="round"
            />
            <circle cx="22" cy="21.8" r="1.25" fill="#46685b" />
            <path
              d="M17 29.5 C19.8 31.6 24.2 31.6 27 29.5"
              stroke="#8dbda7"
              stroke-width="2"
              stroke-linecap="round"
            />
            <circle cx="33" cy="29" r="1.2" fill="#bf9a68" />
          </svg>
        </span>
        <span class="brand-text">宠派智能科技</span>
      </RouterLink>

      <nav class="site-nav" aria-label="主导航">
        <RouterLink class="nav-link is-active" to="/" aria-current="page">首页</RouterLink>
      </nav>

      <div class="header-actions">
        <RouterLink to="/login" class="login-entry">登录</RouterLink>
        <button class="icon-button" type="button" aria-label="主题切换" @click="demoOnly('主题切换')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3.7" />
            <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
          </svg>
        </button>
        <button class="user-chip" type="button" @click="demoOnly('账号菜单')">
          <span class="avatar" aria-hidden="true">宠</span>
          <span class="user-name">宠派</span>
          <svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
      </div>
    </header>

    <main class="hero">
      <div class="hero-copy">
        <div class="eyebrow">
          <span class="eyebrow-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="M6.2 11.2c0-2.5 1.8-4.1 4.1-3.7L12 4.4l1.7 3.1c2.3-.4 4.1 1.2 4.1 3.7 0 3.1-2.4 5.2-5.8 5.2s-5.8-2.1-5.8-5.2Z"
                fill="#f2dfbd"
                stroke="#557567"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
              <circle cx="9.9" cy="11" r=".95" fill="#557567" />
              <circle cx="14.1" cy="11" r=".95" fill="#557567" />
              <path d="M11 13.2c.6.7 1.4.7 2 0" stroke="#557567" stroke-width="1.4" stroke-linecap="round" />
              <circle cx="18.6" cy="7.3" r="1" fill="#bfa36d" />
            </svg>
          </span>
          <span>Ready?</span>
        </div>

        <h1 class="hero-title">
          <span>让每一帧，</span>
          <span>都读懂它的行为。</span>
        </h1>

        <p class="hero-sub">
          <span class="sub-brand">宠派智能科技</span>
          <span class="sub-sep">·</span>
          <span>犬类行为视频标注与训练数据平台</span>
          <span class="sub-line">企业级稳定、可追溯。</span>
        </p>
      </div>
    </main>

    <div class="explore">
      <span>滑动探索 · 触屏生花</span>
      <button
        class="pause-button"
        type="button"
        :aria-label="paused ? '继续动效' : '暂停动效'"
        :aria-pressed="paused"
        @click="toggleMotion"
      >
        <svg v-if="!paused" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <rect x="6" y="4.5" width="2.5" height="11" rx="1" />
          <rect x="11.5" y="4.5" width="2.5" height="11" rx="1" />
        </svg>
        <svg v-else viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d="M7 4.6c0-.8.9-1.3 1.5-.8l7 5.4c.6.5.6 1.3 0 1.8l-7 5.4c-.6.5-1.5.1-1.5-.8V4.6Z" />
        </svg>
      </button>
    </div>

    <Transition name="toast">
      <div v-if="toast" class="toast" role="status" aria-live="polite">{{ toast }}</div>
    </Transition>

    <LandingIntroOverlay v-if="introActive" @skip="finishIntro" />
  </div>
</template>

<style scoped>
.landing {
  --ink: #20322b;
  --ink-soft: #586c62;
  --mint: #7ebda4;
  --gold: #c59a5b;
  --blue: #2e6bdc;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  --px: 0;
  --py: 0;
  --mx: 72%;
  --my: 40%;
  position: relative;
  min-height: 100svh;
  overflow: hidden;
  isolation: isolate;
  background:
    radial-gradient(ellipse 75% 58% at 80% 28%, rgba(206, 238, 224, 0.92), transparent 66%),
    radial-gradient(ellipse 46% 48% at 92% 78%, rgba(193, 232, 217, 0.7), transparent 70%),
    radial-gradient(ellipse 46% 50% at 4% 90%, rgba(255, 245, 229, 0.95), transparent 70%),
    linear-gradient(126deg, #fbfdf8 0%, #f4faf4 38%, #eaf6ef 68%, #e5f3ec 100%);
  color: var(--ink);
  font-family: var(--sans);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.landing::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.5'/%3E%3C/svg%3E");
  mix-blend-mode: multiply;
  opacity: 0.09;
}

.scene {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
}

.scene-art {
  position: absolute;
  inset: -1.2%;
  width: 102.4%;
  height: 102.4%;
  transform: translate3d(calc(var(--px) * -15px), calc(var(--py) * -10px), 0);
  transition: transform 0.9s cubic-bezier(0.2, 0.7, 0.2, 1);
  will-change: transform;
}

.particle-field {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.pointer-glow {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    420px circle at var(--mx) var(--my),
    rgba(255, 240, 200, 0.34),
    rgba(255, 247, 225, 0.12) 34%,
    transparent 68%
  );
  mix-blend-mode: screen;
  transition: background 0.15s ease-out;
}

.sun-group {
  animation: sun-breathe 9s ease-in-out infinite alternate;
  transform-origin: 1492px 396px;
  transform-box: view-box;
}

.orbit-ring {
  animation: orbit-glow 12s ease-in-out infinite alternate;
}

.dog-float {
  animation: dog-walk 5.8s ease-in-out infinite alternate;
  animation-delay: -2.3s;
}

/* ---------- 开场三幕：同一场景连续 8.2×→4.7×→1×，黑边取景框与首页文字升起 ---------- */
.landing.is-intro .scene-art {
  transform: translate3d(var(--intro-scene-x, 0px), var(--intro-scene-y, 0px), 0)
    scale(var(--intro-scene-scale, 1));
  transition: none;
  /* 大倍率缩放后若保留常驻合成层，滤波 SVG（水彩拱门/拱廊）回落后会残留不完整栅格；开场期交给浏览器按帧重绘。 */
  will-change: auto;
}

.landing.is-intro .dog-float {
  animation: none;
  transform: translate3d(var(--intro-dog-x, 0px), var(--intro-dog-y, 0px), 0);
}

.landing.is-intro .dog-leg {
  transform-box: fill-box;
  transform-origin: 50% 8%;
}

.landing.is-intro .dog-leg--front-near {
  transform: rotate(var(--intro-gait-front-near, 0deg));
}

.landing.is-intro .dog-leg--front-far {
  transform: rotate(var(--intro-gait-front-far, 0deg));
}

.landing.is-intro .dog-leg--rear-near {
  transform: rotate(var(--intro-gait-rear-near, 0deg));
}

.landing.is-intro .dog-leg--rear-far {
  transform: rotate(var(--intro-gait-rear-far, 0deg));
}

.landing.is-intro .site-header {
  opacity: var(--intro-header-opacity, 0);
  transform: translate3d(0, var(--intro-header-y, 18px), 0);
  pointer-events: none;
}

.landing.is-intro .hero-copy {
  opacity: var(--intro-hero-opacity, 0);
  transform: translate3d(0, var(--intro-hero-y, 60px), 0);
}

.landing.is-intro .explore {
  opacity: var(--intro-explore-opacity, 0);
  transform: translate3d(0, var(--intro-explore-y, 14px), 0);
  pointer-events: none;
}

.landing.is-intro .photographer {
  opacity: var(--intro-photo-opacity, 0);
  transform: translate3d(0, var(--intro-photo-y, 24px), 0);
  transition: none;
}

.landing.is-intro .particle-field,
.landing.is-intro .pointer-glow,
.landing.is-intro .sparkles {
  opacity: var(--intro-ambient-opacity, 0);
}

.photographer {
  position: absolute;
  z-index: 1;
  right: clamp(44px, 8vw, 150px);
  bottom: clamp(84px, 10vh, 108px);
  width: clamp(170px, 19vw, 300px);
  height: auto;
  overflow: visible;
  pointer-events: none;
  transform: translate3d(calc(var(--px) * -9px), calc(var(--py) * -6px), 0);
  transition: transform 0.9s cubic-bezier(0.2, 0.7, 0.2, 1);
  will-change: transform;
  filter: drop-shadow(0 14px 18px rgba(55, 93, 77, 0.12));
}

.photographer-figure {
  animation: photographer-sway 6.8s ease-in-out infinite alternate;
  transform-box: fill-box;
  transform-origin: 55% 95%;
}

.camera-flash {
  opacity: 0;
  animation: camera-flash 4.8s ease-in-out infinite;
  transform-box: fill-box;
  transform-origin: center;
}

.star-anchor .twinkle {
  filter: drop-shadow(0 0 3px rgba(245, 226, 166, 0.28));
  transition: filter 0.25s ease;
}

.star-anchor .star-halo {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
  transition: opacity 0.3s ease;
  mix-blend-mode: screen;
}

.star-anchor.is-lit .star-halo {
  opacity: 0.95;
}

.star-anchor.is-lit .twinkle {
  filter: drop-shadow(0 0 8px rgba(255, 228, 158, 0.92));
}

.star-anchor.is-flashing .twinkle {
  animation: star-flash 940ms cubic-bezier(0.2, 0.7, 0.2, 1) 1;
}

.star-anchor.is-flashing .star-halo {
  animation: halo-pulse 940ms ease-out 1;
}

.twinkle {
  animation: twinkle 3.6s ease-in-out infinite alternate;
  transform-box: fill-box;
  transform-origin: center;
}

.star-anchor:nth-child(2n) .twinkle {
  animation-duration: 3.1s;
  animation-delay: -1.35s;
}

.star-anchor:nth-child(3n) .twinkle {
  animation-duration: 4.7s;
  animation-delay: -2.4s;
}

.star-anchor:nth-child(5n) .twinkle {
  animation-duration: 2.6s;
  animation-delay: -0.7s;
}

.twinkle-gold {
  fill: #d2a763;
}

.twinkle-dots {
  animation: twinkle 5.2s ease-in-out infinite alternate;
}

.twinkle-dots.twinkle-gold {
  animation-delay: -2.4s;
}

.landing.is-paused .scene-art * {
  animation-play-state: paused !important;
}

.landing.is-paused .photographer-figure,
.landing.is-paused .camera-flash {
  animation-play-state: paused !important;
}

@keyframes sun-breathe {
  from {
    transform: translateY(0) scale(1);
    opacity: 0.9;
  }
  to {
    transform: translateY(-8px) scale(1.025);
    opacity: 1;
  }
}

@keyframes orbit-glow {
  from {
    opacity: 0.62;
  }
  to {
    opacity: 0.96;
  }
}

@keyframes dog-walk {
  from {
    transform: translate3d(-10px, 2px, 0);
  }
  to {
    transform: translate3d(18px, -2px, 0);
  }
}

@keyframes photographer-sway {
  from {
    transform: rotate(-0.6deg) translateY(0);
  }
  to {
    transform: rotate(0.5deg) translateY(-2px);
  }
}

@keyframes camera-flash {
  0%,
  68%,
  100% {
    opacity: 0;
    transform: scale(0.72);
  }
  73% {
    opacity: 0.95;
    transform: scale(1.08);
  }
  82% {
    opacity: 0.28;
    transform: scale(0.9);
  }
  90% {
    opacity: 0;
    transform: scale(0.82);
  }
}

@keyframes twinkle {
  from {
    opacity: 0.2;
    transform: scale(0.78);
  }
  to {
    opacity: 1;
    transform: scale(1.08);
  }
}

@keyframes star-flash {
  0% {
    opacity: 0.5;
    transform: scale(0.9);
  }
  22% {
    opacity: 1;
    transform: scale(1.55);
  }
  45% {
    opacity: 0.62;
    transform: scale(1.05);
  }
  68% {
    opacity: 1;
    transform: scale(1.42);
  }
  100% {
    opacity: 0.92;
    transform: scale(1.06);
  }
}

@keyframes halo-pulse {
  0% {
    opacity: 0.15;
    transform: scale(0.45);
  }
  28% {
    opacity: 1;
    transform: scale(1.35);
  }
  55% {
    opacity: 0.35;
    transform: scale(0.88);
  }
  78% {
    opacity: 0.92;
    transform: scale(1.17);
  }
  100% {
    opacity: 0.9;
    transform: scale(1);
  }
}

/* ---------- 顶部导航 ---------- */
.site-header {
  position: absolute;
  z-index: 30;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  padding: 24px clamp(24px, 3.5vw, 68px);
  background: linear-gradient(180deg, rgba(252, 255, 251, 0.92) 0%, rgba(251, 254, 249, 0.6) 58%, transparent 100%);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  color: var(--ink);
  text-decoration: none;
  flex-shrink: 0;
}

.brand-mark {
  width: 44px;
  height: 44px;
  display: block;
  filter: drop-shadow(0 7px 13px rgba(87, 132, 108, 0.16));
}

.brand-mark svg {
  width: 100%;
  height: 100%;
  display: block;
}

.brand-text {
  font-size: clamp(18px, 1.25vw, 22px);
  font-weight: 650;
  letter-spacing: 0.055em;
  white-space: nowrap;
}

.site-nav {
  display: flex;
  align-items: center;
  gap: clamp(24px, 3vw, 52px);
  margin-left: clamp(34px, 7vw, 116px);
}

.nav-link {
  position: relative;
  padding: 9px 0;
  border: 0;
  background: transparent;
  color: #243a31;
  font: inherit;
  font-size: clamp(14px, 1.02vw, 17px);
  line-height: 1;
  letter-spacing: 0.075em;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.2s ease;
}

.nav-link:hover {
  color: var(--blue);
}

.nav-link.is-active {
  font-weight: 650;
  color: #1c2c25;
}

.nav-link.is-active::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -8px;
  width: 22px;
  height: 3px;
  border-radius: 99px;
  transform: translateX(-50%);
  background: var(--blue);
  box-shadow: 0 2px 5px rgba(46, 107, 220, 0.28);
}

.header-actions {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.login-entry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 42px;
  padding: 0 18px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: linear-gradient(135deg, #1f3f33, #2f5b49);
  color: #f8fcf8;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-decoration: none;
  white-space: nowrap;
  box-shadow: 0 8px 22px rgba(31, 63, 51, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.14);
  transition: transform 0.2s ease, box-shadow 0.2s ease, filter 0.2s ease;
}

.login-entry:hover {
  filter: brightness(1.06);
  box-shadow: 0 12px 26px rgba(31, 63, 51, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.16);
  transform: translateY(-1px);
}

.login-entry:focus-visible {
  outline: 2px solid #4e8b76;
  outline-offset: 3px;
}

.icon-button,
.user-chip {
  border: 1px solid rgba(109, 146, 128, 0.22);
  background: rgba(255, 255, 255, 0.48);
  box-shadow: 0 8px 22px rgba(80, 115, 97, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  backdrop-filter: blur(12px);
  color: #2c443a;
  cursor: pointer;
  transition: background 0.2s ease, border-color 0.2s ease, transform 0.2s ease;
}

.icon-button:hover,
.user-chip:hover {
  background: rgba(255, 255, 255, 0.86);
  border-color: rgba(109, 146, 128, 0.4);
  transform: translateY(-1px);
}

.icon-button {
  position: relative;
  width: 42px;
  height: 42px;
  padding: 0;
  border-radius: 50%;
  display: grid;
  place-items: center;
}

.icon-button svg {
  width: 20px;
  height: 20px;
}

.user-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 42px;
  padding: 4px 11px 4px 5px;
  border-radius: 999px;
}

.avatar {
  width: 33px;
  height: 33px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: linear-gradient(140deg, #e6ce9a, #b7d6a1 58%, #8ebfb0);
  color: #314c3f;
  font-family: var(--serif);
  font-size: 17px;
  font-weight: 700;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
}

.user-name {
  font-size: 13px;
  letter-spacing: 0.04em;
}

.chevron {
  width: 14px;
  height: 14px;
  opacity: 0.6;
}

/* ---------- 主视觉 ---------- */
.hero {
  position: relative;
  z-index: 10;
  padding: clamp(160px, 21vh, 238px) clamp(24px, 5vw, 96px) 130px clamp(24px, 18.3vw, 360px);
}

.hero-copy {
  width: min(900px, 70vw);
}

.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 13px 4px 5px;
  border: 1px solid rgba(126, 164, 144, 0.24);
  border-radius: 999px;
  background: rgba(255, 255, 253, 0.56);
  color: #4a6659;
  font-family: Georgia, 'Times New Roman', serif;
  font-size: 14px;
  letter-spacing: 0.025em;
  box-shadow: 0 6px 18px rgba(88, 129, 107, 0.06);
  backdrop-filter: blur(8px);
}

.eyebrow-mark {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(237, 248, 241, 0.9);
  border: 1px solid rgba(143, 184, 162, 0.22);
}

.eyebrow-mark svg {
  width: 19px;
  height: 19px;
  display: block;
}

.hero-title {
  margin: 22px 0 24px;
  color: #1f2c27;
  font-family: var(--serif);
  font-size: clamp(3rem, 4.15vw, 5.2rem);
  font-weight: 400;
  line-height: 1.22;
  letter-spacing: 0.04em;
  text-shadow: 0 2px 0 rgba(255, 255, 255, 0.38);
}

.hero-title span {
  display: block;
  white-space: nowrap;
}

.hero-sub {
  max-width: 640px;
  margin: 0 0 22px;
  color: #4e6258;
  font-size: clamp(14px, 1.05vw, 17px);
  line-height: 1.85;
  letter-spacing: 0.035em;
}

.sub-brand {
  font-weight: 650;
  color: #314b3f;
  letter-spacing: 0.06em;
}

.sub-sep {
  margin: 0 7px;
  color: #a1b3a8;
}

.sub-line {
  display: block;
  margin-top: 8px;
  color: #687d71;
  font-size: 0.92em;
}

/* ---------- 底部探索提示 ---------- */
.explore {
  position: absolute;
  z-index: 20;
  right: clamp(24px, 5vw, 108px);
  bottom: clamp(26px, 5vh, 56px);
  display: flex;
  align-items: center;
  gap: 16px;
  color: #40574c;
  font-size: 12.5px;
  letter-spacing: 0.13em;
  opacity: 0.82;
}

.pause-button {
  width: 38px;
  height: 38px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid rgba(82, 113, 97, 0.45);
  border-radius: 50%;
  background: rgba(255, 255, 252, 0.5);
  color: #2c4d3e;
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition: background 0.2s ease, transform 0.2s ease;
}

.pause-button:hover {
  background: rgba(255, 255, 252, 0.92);
  transform: scale(1.05);
}

.pause-button svg {
  width: 17px;
  height: 17px;
}

/* ---------- Toast ---------- */
.toast {
  position: fixed;
  z-index: 90;
  left: 50%;
  bottom: 36px;
  padding: 10px 18px;
  border: 1px solid rgba(162, 199, 178, 0.24);
  border-radius: 999px;
  background: rgba(26, 46, 37, 0.92);
  color: #f5fbf6;
  font-size: 13px;
  letter-spacing: 0.04em;
  box-shadow: 0 12px 30px rgba(22, 44, 34, 0.24);
  transform: translateX(-50%);
  backdrop-filter: blur(12px);
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}

/* ---------- 响应式 ---------- */
@media (max-width: 1120px) {
  .site-nav {
    display: none;
  }

  .hero {
    padding-top: clamp(150px, 20vh, 220px);
    padding-left: clamp(28px, 8vw, 110px);
  }

  .hero-copy {
    width: min(760px, 84vw);
  }
}

@media (max-width: 720px) {
  .landing {
    min-height: 100svh;
  }

  .site-header {
    padding: 18px 18px;
    gap: 10px;
  }

  .brand-mark {
    width: 38px;
    height: 38px;
  }

  .brand-text {
    font-size: 16px;
    letter-spacing: 0.03em;
  }

  .header-actions {
    gap: 7px;
  }

  .login-entry {
    height: 36px;
    padding: 0 14px;
    font-size: 12.5px;
    letter-spacing: 0.06em;
  }

  .header-actions .user-chip {
    display: none;
  }

  .icon-button {
    width: 36px;
    height: 36px;
  }

  .user-chip {
    height: 36px;
    padding: 3px 4px;
  }

  .avatar {
    width: 29px;
    height: 29px;
    font-size: 15px;
  }

  .hero {
    padding: 132px 22px 120px;
  }

  .hero-copy {
    width: 100%;
  }

  .eyebrow {
    font-size: 12.5px;
  }

  .hero-title {
    margin-top: 17px;
    font-size: clamp(2.1rem, 9.2vw, 3.4rem);
    letter-spacing: 0.015em;
  }

  .hero-sub {
    margin-bottom: 18px;
    font-size: 13.5px;
    line-height: 1.75;
  }

  .sub-line {
    margin-top: 5px;
    font-size: 0.9em;
  }

  .explore {
    right: 16px;
    bottom: 18px;
    max-width: calc(100% - 32px);
    gap: 9px;
    font-size: 10px;
    letter-spacing: 0.07em;
  }

  .explore > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pause-button {
    width: 34px;
    height: 34px;
  }

  .scene-art {
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .dog-float {
    display: none;
  }

  .photographer {
    display: none;
  }

}

@media (max-height: 760px) and (min-width: 721px) {
  .hero {
    padding-top: clamp(120px, 18vh, 170px);
    padding-bottom: 80px;
  }

  .hero-title {
    font-size: clamp(2.9rem, 5vw, 5.6rem);
    margin: 17px 0 18px;
  }

}

@media (prefers-reduced-motion: reduce) {
  .scene-art,
  .sun-group,
  .orbit-ring,
  .dog-float,
  .photographer-figure,
  .camera-flash,
  .star-halo,
  .twinkle,
  .twinkle-dots,
  .eyebrow,
  .hero-title,
  .hero-sub {
    animation: none !important;
    transition: none !important;
  }
}
</style>
