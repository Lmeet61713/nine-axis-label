<!--
  模块：外部首页开场取景器遮罩（2026-12-23 首页开场动效）
  职责：呈现第二幕的取景框/重黑边机身、REC 等 HUD、对焦括号与圆形对焦环；点击遮罩发出 skip 让开场直接结束。
  边界：纯展示与跳过事件，不计算时间轴、不改场景或首页文字；所有动态量由 LandingView 通过继承的 CSS 变量传入；生产可访问性由 aria-hidden 与 LandingView 的 inert/Esc 跳过处理。
  关联：landingIntro.ts；LandingView.vue 的 .intro-* CSS 变量与 startIntro/applyFrame。
-->
<script setup lang="ts">
defineEmits<{ skip: [] }>()
</script>

<template>
  <div class="intro-camera" aria-hidden="true" @click="$emit('skip')">
    <div class="intro-viewfinder">
      <div class="intro-wash" />
      <div class="intro-glass" />

      <div class="intro-reticle">
        <div class="intro-focus">
          <span class="intro-corner intro-corner--tl" />
          <span class="intro-corner intro-corner--tr" />
          <span class="intro-corner intro-corner--bl" />
          <span class="intro-corner intro-corner--br" />
        </div>
        <div class="intro-ring">
          <span class="intro-tick intro-tick--top" />
          <span class="intro-tick intro-tick--right" />
          <span class="intro-tick intro-tick--bottom" />
          <span class="intro-tick intro-tick--left" />
          <span class="intro-dot" />
        </div>
      </div>

      <div class="intro-hud intro-hud--top">
        <div class="hud-left">
          <span class="rec-dot" />
          <span class="rec-label">REC</span>
          <span class="timecode">00:00:02:14</span>
        </div>
        <span />
        <div class="hud-right">
          <span class="spec">4K · 24 FPS</span>
          <span class="battery" />
        </div>
      </div>

      <div class="intro-hud intro-hud--bottom">
        <div class="cam-id">
          <span class="cam-key">CAM 01</span>
          <span class="cam-brand">NINE AXIS LABEL</span>
        </div>
        <div class="af-state">AF-C · FOCUS LOCK</div>
        <div class="exif">ISO 200&nbsp;&nbsp;F2.8&nbsp;&nbsp;1/250</div>
      </div>

      <div class="intro-grain" />
      <div class="intro-frame-edge" />
    </div>

    <div class="intro-bezel-mark">
      <span><i class="led" />NINE AXIS LABEL · VIEWFINDER</span>
      <span class="bezel-right">PETPAL INTELLIGENCE · 24MM</span>
    </div>
  </div>
</template>

<style scoped>
.intro-camera {
  position: fixed;
  inset: 0;
  z-index: 70;
  overflow: hidden;
  font-family: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif;
  cursor: default;
}

.intro-viewfinder {
  position: absolute;
  top: var(--intro-vf-top, 0px);
  right: var(--intro-vf-right, 0px);
  bottom: var(--intro-vf-bottom, 0px);
  left: var(--intro-vf-left, 0px);
  overflow: hidden;
  border-radius: var(--intro-vf-radius, 0px);
  background: transparent;
  /* 取景窗口外全部刷成近黑机身；由 LandingView 逐步增大四边，形成更重、更深的镜头黑边。 */
  box-shadow: 0 0 0 2000px #061b15;
}

.intro-frame-edge {
  position: absolute;
  inset: 0;
  z-index: 6;
  border-radius: inherit;
  pointer-events: none;
  box-shadow:
    inset 0 0 74px 12px rgba(3, 17, 12, 0.44),
    inset 0 0 0 1px rgba(240, 234, 214, 0.17),
    inset 0 0 0 9px rgba(3, 16, 11, 0.34);
  opacity: var(--intro-bezel-progress, 0);
}

.intro-wash {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background:
    linear-gradient(180deg, rgba(7, 30, 23, 0.58) 0%, rgba(7, 30, 23, 0.22) 10%, transparent 23%),
    linear-gradient(0deg, rgba(6, 27, 21, 0.62) 0%, rgba(6, 27, 21, 0.22) 10%, transparent 23%),
    radial-gradient(ellipse 78% 74% at 50% 49%, transparent 55%, rgba(5, 27, 19, 0.4) 100%);
  opacity: var(--intro-hud-opacity, 0);
}

.intro-glass {
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
  background:
    linear-gradient(118deg, rgba(255, 255, 255, 0.13) 0%, rgba(255, 255, 255, 0.035) 16%, transparent 30% 80%, rgba(255, 255, 255, 0.045) 93%, rgba(255, 255, 255, 0.08) 100%);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
  opacity: var(--intro-bezel-progress, 0);
}

.intro-reticle {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  opacity: var(--intro-hud-opacity, 0);
  transform: scale(var(--intro-reticle-scale, 1));
  transform-origin: 50% 50%;
}

.intro-focus {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 52%;
  height: 61%;
  transform: translate(-50%, -50%);
}

.intro-corner {
  position: absolute;
  width: clamp(30px, 3.2vw, 48px);
  height: clamp(30px, 3.2vw, 48px);
  border: 0 solid rgba(251, 244, 222, 0.84);
  filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.34));
}

.intro-corner--tl {
  top: 0;
  left: 0;
  border-top-width: 2.3px;
  border-left-width: 2.3px;
  border-top-left-radius: 3px;
}

.intro-corner--tr {
  top: 0;
  right: 0;
  border-top-width: 2.3px;
  border-right-width: 2.3px;
  border-top-right-radius: 3px;
}

.intro-corner--bl {
  bottom: 0;
  left: 0;
  border-bottom-width: 2.3px;
  border-left-width: 2.3px;
  border-bottom-left-radius: 3px;
}

.intro-corner--br {
  right: 0;
  bottom: 0;
  border-right-width: 2.3px;
  border-bottom-width: 2.3px;
  border-bottom-right-radius: 3px;
}

.intro-ring {
  position: absolute;
  top: 50%;
  left: 50%;
  width: min(48vw, 84vh);
  aspect-ratio: 1;
  border: 1.4px dashed rgba(250, 241, 213, 0.42);
  border-radius: 50%;
  transform: translate(-50%, -50%);
}

.intro-tick {
  position: absolute;
  width: 2px;
  height: 14px;
  border-radius: 2px;
  background: rgba(250, 241, 213, 0.8);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
}

.intro-tick--top {
  top: -3px;
  left: 50%;
  transform: translateX(-50%);
}

.intro-tick--bottom {
  bottom: -3px;
  left: 50%;
  transform: translateX(-50%);
}

.intro-tick--left {
  top: 50%;
  left: -3px;
  width: 14px;
  height: 2px;
  transform: translateY(-50%);
}

.intro-tick--right {
  top: 50%;
  right: -3px;
  width: 14px;
  height: 2px;
  transform: translateY(-50%);
}

.intro-dot {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(250, 241, 213, 0.9);
  box-shadow: 0 0 8px 2px rgba(250, 235, 196, 0.25);
  transform: translate(-50%, -50%);
}

.intro-hud {
  position: absolute;
  right: clamp(16px, 2.4vw, 36px);
  left: clamp(16px, 2.4vw, 36px);
  z-index: 3;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  color: #f6f0dd;
  font-family: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: clamp(9.5px, 0.78vw, 12px);
  letter-spacing: 0.14em;
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.56);
  opacity: var(--intro-hud-opacity, 0);
  white-space: nowrap;
}

.intro-hud--top {
  top: clamp(15px, 2.6vh, 27px);
}

.intro-hud--bottom {
  bottom: clamp(13px, 2.3vh, 22px);
  font-size: clamp(8.5px, 0.68vw, 10.5px);
  letter-spacing: 0.12em;
}

.hud-left,
.hud-right {
  display: flex;
  align-items: center;
  gap: clamp(7px, 0.8vw, 13px);
}

.hud-right {
  justify-self: end;
}

.rec-dot {
  width: 10px;
  height: 10px;
  flex: none;
  border-radius: 50%;
  background: #ef8a79;
  box-shadow: 0 0 15px 2px rgba(238, 120, 109, 0.55);
}

.rec-label {
  font-size: 1.05em;
  font-weight: 700;
  letter-spacing: 0.2em;
}

.timecode {
  padding-left: 2px;
  color: rgba(246, 240, 221, 0.9);
  font-size: 1.04em;
  letter-spacing: 0.08em;
}

.spec {
  color: rgba(246, 240, 221, 0.86);
  font-size: 0.92em;
  letter-spacing: 0.17em;
}

.battery {
  position: relative;
  width: 27px;
  height: 12px;
  flex: none;
  margin-left: 2px;
  border: 1.5px solid rgba(246, 240, 221, 0.8);
  border-radius: 3px;
}

.battery::before {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 2px;
  width: 17px;
  border-radius: 1px;
  background: #cfe5d6;
  content: '';
  opacity: 0.9;
}

.battery::after {
  position: absolute;
  top: 2.7px;
  right: -4.5px;
  width: 2.5px;
  height: 4.6px;
  border-radius: 0 1px 1px 0;
  background: rgba(246, 240, 221, 0.62);
  content: '';
}

.cam-id {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: rgba(246, 240, 221, 0.82);
  min-width: 0;
}

.cam-key {
  flex: none;
  padding: 3px 6px;
  border: 1px solid rgba(246, 240, 221, 0.42);
  border-radius: 4px;
  font-size: 0.86em;
  letter-spacing: 0.16em;
}

.cam-brand {
  overflow: hidden;
  text-overflow: ellipsis;
}

.af-state {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: rgba(246, 240, 221, 0.88);
  letter-spacing: 0.18em;
}

.af-state::before {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: #b9e3ca;
  box-shadow: 0 0 9px rgba(179, 226, 199, 0.8);
  content: '';
}

.exif {
  justify-self: end;
  color: rgba(246, 240, 221, 0.78);
  font-size: 0.95em;
  letter-spacing: 0.1em;
}

.intro-grain {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
  opacity: var(--intro-grain-opacity, 0);
  mix-blend-mode: multiply;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.52'/%3E%3C/svg%3E");
}

.intro-bezel-mark {
  position: absolute;
  right: max(24px, calc(var(--intro-vf-left, 0px) + 10px));
  bottom: 0;
  left: max(24px, calc(var(--intro-vf-left, 0px) + 10px));
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: clamp(36px, 6.4vh, 72px);
  color: rgba(235, 226, 199, 0.46);
  font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  font-size: clamp(7.5px, 0.55vw, 8.5px);
  letter-spacing: 0.25em;
  opacity: var(--intro-hud-opacity, 0);
  pointer-events: none;
  text-shadow: 0 1px 5px rgba(0, 0, 0, 0.35);
}

.led {
  display: inline-block;
  width: 4px;
  height: 4px;
  margin-right: 10px;
  border-radius: 50%;
  background: rgba(197, 223, 207, 0.68);
  box-shadow: 0 0 8px rgba(197, 223, 207, 0.38);
  vertical-align: middle;
}

@media (max-width: 1100px) {
  .intro-bezel-mark {
    display: none;
  }

  .intro-ring {
    width: min(55vw, 82vh);
  }
}

@media (max-width: 900px) {
  .intro-corner {
    width: 28px;
    height: 28px;
  }

  .intro-hud {
    gap: 6px;
    letter-spacing: 0.08em;
  }

  .intro-hud--bottom {
    letter-spacing: 0.06em;
  }

  .cam-id {
    gap: 6px;
  }

  .af-state {
    gap: 5px;
    letter-spacing: 0.1em;
  }
}

@media (max-width: 760px) {
  .cam-brand,
  .exif {
    display: none;
  }
}

</style>
