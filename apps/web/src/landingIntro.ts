/**
 * 模块：外部首页开场三幕时间轴（2026-12-23 首页开场动效）
 * 职责：集中定义 靠近（1s 两步）→ 镜头里（斜向后拉 + 取景框）→ 回到首页（文字升起）的时长、缩放、黑边/文字/摄影师进度与纯缓动函数。
 * 边界：只做纯数值计算与文档级“已播放”标记，不访问 DOM、不启动 rAF、不修改页面；实际渲染由 LandingView.vue / LandingIntroOverlay.vue 负责。
 * 关联：LandingView.vue；components/LandingIntroOverlay.vue；三幕样图 D:\nine-axis-label-data\frontend-opening-storyboard-20261223。
 */

export const INTRO_TIMING = {
  walkEnd: 1000,
  enterEnd: 2600,
  holdEnd: 3100,
  total: 5100,
  step1End: 460,
  step2Start: 500,
  step2End: 960,
} as const

export const INTRO_MOTION = {
  closeScale: 8.2,
  viewfinderScale: 4.7,
  cameraArcX: 0.03,
  cameraArcY: -0.02,
  // 第三幕各层入场窗口（相对 3.1–5.1s 的归一化进度）
  header: [0.18, 0.66],
  hero: [0.30, 0.86],
  photographer: [0.12, 0.68],
  explore: [0.58, 0.96],
  ambient: [0.35, 0.90],
  bezelOut: [0.08, 0.62],
  hudOut: [0.0, 0.28],
  hudIn: [0.32, 0.86],
  focusLock: [0.42, 0.92],
} as const

export type IntroPhase = 'walk' | 'enter' | 'hold' | 'reveal' | 'done'

export interface IntroFrame {
  phase: IntroPhase
  done: boolean
  /** 第一幕：0→1 走完两步；1.0s 后恒为 1。 */
  walkProgress: number
  /** 第一幕：当前步的摆动强度，−1..1；停步/落地时为 0。 */
  gaitSwing: number
  /** 第一幕：当前步的抬身强度，0..1；停步/落地时为 0。 */
  gaitBob: number
  /** 以最终页面为基准的场景缩放：8.2 → 4.7 → 1。 */
  sceneScale: number
  /** 第二幕镜头斜向后拉的屏幕偏移系数（乘以视口宽/高），先偏后回中。 */
  arcX: number
  arcY: number
  /** 取景框黑边增厚进度 0→1，第三幕初段退回 0。 */
  bezel: number
  /** 取景器 HUD 透明度进度。 */
  hud: number
  /** 对焦锁定（用于对焦环/角标轻微收拢）。 */
  focusLock: number
  /** 第三幕已缓动的进度（0→1），用于场景从取景框中心回到最终位置。 */
  revealEase: number
  /** 各文字/界面层的入场进度 0→1。 */
  header: number
  hero: number
  explore: number
  photographer: number
  ambient: number
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

export function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress
}

export function easeInOutCubic(value: number): number {
  const t = clamp(value, 0, 1)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value >= edge1 ? 1 : 0
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function windowed(value: number, [start, end]: readonly [number, number]): number {
  return smoothstep(start, end, value)
}

/** 第一幕起步点相对屏幕中心的水平偏移（左偏）。 */
export function getIntroWalkDistance(viewportWidth: number): number {
  return clamp(viewportWidth * 0.05, 56, 96)
}

/** 开场只适合横向桌面视口：≤720px 的现有移动端布局会隐藏狗/摄影师；竖屏平板也容不下近景构图。 */
export function isLandingIntroViewport(viewportWidth: number, viewportHeight: number): boolean {
  return viewportWidth > 720 && viewportHeight > 0 && viewportWidth / viewportHeight >= 1.2
}

/** 近景缩放按视口自适应：大屏用 8.2×，小桌面收一点，保证起步时整只狗（含尾巴）仍在画内。 */
export function getIntroCloseScale(viewportWidth: number, dogRestWidth: number): number {
  if (!(dogRestWidth > 0)) return INTRO_MOTION.closeScale
  return Math.min(INTRO_MOTION.closeScale, (viewportWidth * 0.82) / dogRestWidth)
}

/** 第二幕取景框的目标黑边厚度（1600×900 约左右 80、上 52、下 58）。 */
export function getIntroBezelTargets(viewportWidth: number, viewportHeight: number): {
  side: number
  top: number
  bottom: number
  radius: number
} {
  return {
    side: clamp(viewportWidth * 0.05, 56, 96),
    top: clamp(viewportHeight * 0.058, 36, 64),
    bottom: clamp(viewportHeight * 0.064, 42, 72),
    radius: 28,
  }
}

/** 计算给定已历时的三幕状态；时间被钳制在 0..total，总时长之后为 done。 */
export function sampleLandingIntro(elapsedMs: number, closeScale: number = INTRO_MOTION.closeScale): IntroFrame {
  const t = clamp(elapsedMs, 0, INTRO_TIMING.total)
  const phase: IntroPhase = t < INTRO_TIMING.walkEnd
    ? 'walk'
    : t < INTRO_TIMING.enterEnd
      ? 'enter'
      : t < INTRO_TIMING.holdEnd
        ? 'hold'
        : t < INTRO_TIMING.total
          ? 'reveal'
          : 'done'

  // 第一幕：两步走向中心（两段 ease-in-out + 40ms 换步停顿）
  let walkProgress = 1
  let gaitSwing = 0
  let gaitBob = 0
  if (t < INTRO_TIMING.walkEnd) {
    if (t <= INTRO_TIMING.step1End) {
      const s = clamp(t / INTRO_TIMING.step1End, 0, 1)
      walkProgress = 0.5 * easeInOutCubic(s)
      gaitSwing = Math.sin(Math.PI * s)
      gaitBob = Math.sin(Math.PI * s)
    } else if (t < INTRO_TIMING.step2Start) {
      walkProgress = 0.5
    } else if (t <= INTRO_TIMING.step2End) {
      const s = clamp((t - INTRO_TIMING.step2Start) / (INTRO_TIMING.step2End - INTRO_TIMING.step2Start), 0, 1)
      walkProgress = 0.5 + 0.5 * easeInOutCubic(s)
      gaitSwing = -Math.sin(Math.PI * s)
      gaitBob = Math.sin(Math.PI * s)
    } else {
      walkProgress = 1
    }
  }

  const enterProgress = clamp((t - INTRO_TIMING.walkEnd) / (INTRO_TIMING.enterEnd - INTRO_TIMING.walkEnd), 0, 1)
  const holdProgress = clamp((t - INTRO_TIMING.enterEnd) / (INTRO_TIMING.holdEnd - INTRO_TIMING.enterEnd), 0, 1)
  const revealProgress = clamp((t - INTRO_TIMING.holdEnd) / (INTRO_TIMING.total - INTRO_TIMING.holdEnd), 0, 1)
  const revealEase = easeInOutCubic(revealProgress)

  let sceneScale: number = closeScale
  let arcX = 0
  let arcY = 0
  if (t >= INTRO_TIMING.walkEnd && t < INTRO_TIMING.enterEnd) {
    const eased = easeInOutCubic(enterProgress)
    sceneScale = lerp(closeScale, INTRO_MOTION.viewfinderScale, eased)
    const bump = Math.sin(Math.PI * enterProgress)
    arcX = INTRO_MOTION.cameraArcX * bump
    arcY = INTRO_MOTION.cameraArcY * bump
  } else if (t >= INTRO_TIMING.enterEnd && t < INTRO_TIMING.holdEnd) {
    sceneScale = INTRO_MOTION.viewfinderScale
  } else if (t >= INTRO_TIMING.holdEnd) {
    sceneScale = lerp(INTRO_MOTION.viewfinderScale, 1, revealEase)
  }

  let bezel = 0
  let hud = 0
  if (t >= INTRO_TIMING.walkEnd && t < INTRO_TIMING.enterEnd) {
    bezel = easeInOutCubic(enterProgress)
    hud = smoothstep(INTRO_MOTION.hudIn[0], INTRO_MOTION.hudIn[1], enterProgress)
  } else if (t >= INTRO_TIMING.enterEnd && t < INTRO_TIMING.holdEnd) {
    bezel = 1
    hud = 1
  } else if (t >= INTRO_TIMING.holdEnd) {
    bezel = 1 - easeInOutCubic(clamp((revealProgress - INTRO_MOTION.bezelOut[0]) / (INTRO_MOTION.bezelOut[1] - INTRO_MOTION.bezelOut[0]), 0, 1))
    hud = 1 - smoothstep(INTRO_MOTION.hudOut[0], INTRO_MOTION.hudOut[1], revealProgress)
  }

  const focusLock = t >= INTRO_TIMING.enterEnd
    ? 1
    : t >= INTRO_TIMING.walkEnd
      ? smoothstep(INTRO_MOTION.focusLock[0], INTRO_MOTION.focusLock[1], enterProgress)
      : 0

  return {
    phase,
    done: t >= INTRO_TIMING.total,
    walkProgress,
    gaitSwing,
    gaitBob,
    sceneScale,
    arcX,
    arcY,
    bezel,
    hud,
    focusLock,
    revealEase,
    header: windowed(revealProgress, [INTRO_MOTION.header[0], INTRO_MOTION.header[1]]),
    hero: windowed(revealProgress, [INTRO_MOTION.hero[0], INTRO_MOTION.hero[1]]),
    explore: windowed(revealProgress, [INTRO_MOTION.explore[0], INTRO_MOTION.explore[1]]),
    photographer: windowed(revealProgress, [INTRO_MOTION.photographer[0], INTRO_MOTION.photographer[1]]),
    ambient: windowed(revealProgress, [INTRO_MOTION.ambient[0], INTRO_MOTION.ambient[1]]),
  }
}

// 同一页面文档内只播放一次：模块内存标记在完整刷新时自然重置，不用 Cookie/localStorage。
let playedInDocument = false

export function hasPlayedLandingIntro(): boolean {
  return playedInDocument
}

export function markLandingIntroPlayed(): void {
  playedInDocument = true
}
