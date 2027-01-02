<!--
  模块：内部首页（/app，T05 内部首页与三栏目）
  职责：登录后的统一落地页——欢迎当前用户、展示宠物插画，并提供“了解项目 / 姿态标注 / 音频标注”三个选择卡片。
  边界：只做入口与展示，不展示统计/假数据、不实现标注；姿态标注进入实体窗口播放与五人标注页，音频标注进入超管音频候选工作台（非超管页面拒绝）；鉴权由路由守卫与 AppShell 负责。
  关联：appSections.ts、components/AppShell.vue、components/PetMascot.vue、views/AppAboutView.vue、views/AppPoseView.vue、views/AppAudioView.vue。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { APP_SECTIONS } from '../appSections'
import PetMascot from '../components/PetMascot.vue'
import { useAuthStore } from '../stores/auth'

const auth = useAuthStore()
const displayName = computed(() => auth.user?.displayName ?? '朋友')
</script>

<template>
  <section class="home-page" aria-labelledby="home-title">
    <div class="home-hero">
      <div class="hero-copy">
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />NINE AXIS LABEL · 内部首页</p>
        <h1 id="home-title">欢迎回来，<span class="hero-name">{{ displayName }}</span></h1>
        <p class="hero-lead">今天想从哪儿开始？先了解项目，或者进入标注栏目。</p>
      </div>
      <div class="hero-art" aria-hidden="true">
        <span class="hero-disc" />
        <span class="hero-dot hero-dot--gold" />
        <span class="hero-dot hero-dot--mint" />
        <PetMascot variant="dog" class="hero-dog" />
        <PetMascot variant="cat" class="hero-cat" />
      </div>
    </div>

    <div class="choices-head">
      <div>
        <p class="choices-kicker">START HERE</p>
        <h2>选择一个栏目</h2>
      </div>
      <p class="choices-note">三个入口都在这里，随时可以从顶栏切换。</p>
    </div>

    <ul class="choice-grid" aria-label="内部栏目选择">
      <li v-for="section in APP_SECTIONS" :key="section.id">
        <RouterLink :to="section.to" class="choice-card" :class="`choice-card--${section.id}`">
          <div class="choice-top">
            <div class="choice-art" aria-hidden="true">
              <PetMascot :variant="section.mascot" class="choice-pet" />
            </div>
            <span class="choice-go" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 12h13M13 6.5l5.5 5.5L13 17.5" />
              </svg>
            </span>
          </div>
          <div class="choice-body">
            <div class="choice-title-row">
              <h3>{{ section.title }}</h3>
              <span v-if="section.upcoming" class="soon-tag">即将开放</span>
            </div>
            <p>{{ section.description }}</p>
          </div>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.home-page {
  width: min(1120px, calc(100% - 48px));
  margin: 0 auto;
  padding: 44px 0 64px;
}

.home-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 32px;
  min-height: 246px;
}

.hero-copy {
  min-width: 0;
  max-width: 660px;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 14px;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gold);
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}

h1 {
  margin: 0;
  color: var(--ink);
  font-family: var(--serif);
  font-size: clamp(2rem, 4.2vw, 3.2rem);
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: 0.015em;
  overflow-wrap: anywhere;
}

.hero-name {
  color: #2e6a54;
}

.hero-lead {
  margin: 16px 0 0;
  color: var(--ink-soft);
  font-size: 15px;
  line-height: 1.85;
}

.hero-art {
  position: relative;
  flex: none;
  width: 365px;
  height: 222px;
}

.hero-disc {
  position: absolute;
  top: 15px;
  right: 16px;
  width: 208px;
  height: 208px;
  border: 1px solid rgba(126, 189, 164, 0.3);
  border-radius: 50%;
  background:
    radial-gradient(circle at 36% 30%, rgba(255, 255, 255, 0.72), transparent 54%),
    rgba(213, 236, 223, 0.58);
}

.hero-dog {
  position: absolute;
  bottom: 5px;
  left: 4px;
  width: 236px;
  filter: drop-shadow(0 10px 14px rgba(48, 86, 69, 0.08));
}

.hero-cat {
  position: absolute;
  right: -4px;
  bottom: 0;
  width: 158px;
  filter: drop-shadow(0 8px 12px rgba(48, 86, 69, 0.08));
}

.hero-dot {
  position: absolute;
  border-radius: 50%;
}

.hero-dot--gold {
  top: 28px;
  left: 32px;
  width: 9px;
  height: 9px;
  background: rgba(197, 154, 91, 0.55);
}

.hero-dot--mint {
  right: 2px;
  bottom: 42px;
  width: 7px;
  height: 7px;
  background: rgba(126, 189, 164, 0.7);
}

.choices-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  margin: 20px 0 18px;
}

.choices-kicker {
  margin: 0 0 5px;
  color: #8a9c92;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
}

.choices-head h2 {
  margin: 0;
  color: var(--ink);
  font-family: var(--serif);
  font-size: 21px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.choices-note {
  margin: 0 0 2px;
  color: #7c9085;
  font-size: 12px;
  line-height: 1.7;
  text-align: right;
}

.choice-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.choice-grid > li {
  display: flex;
  min-width: 0;
}

.choice-card {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 288px;
  padding: 16px 20px 20px;
  overflow: hidden;
  border: 1px solid rgba(70, 104, 91, 0.15);
  border-radius: 22px;
  color: inherit;
  text-decoration: none;
  box-shadow: 0 10px 28px rgba(43, 79, 63, 0.055);
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
}

.choice-card::before {
  position: absolute;
  top: -46px;
  right: -46px;
  width: 150px;
  height: 150px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.58);
  content: '';
  pointer-events: none;
}

.choice-card--about {
  background: linear-gradient(155deg, #edf8f2 0%, #fbfdf8 74%);
}

.choice-card--pose {
  background: linear-gradient(155deg, #fbf3e3 0%, #fdfcf8 74%);
}

.choice-card--audio {
  background: linear-gradient(155deg, #eef6f1 0%, #fbfdf9 74%);
}

.choice-card:hover {
  border-color: rgba(70, 104, 91, 0.3);
  box-shadow: 0 16px 34px rgba(43, 79, 63, 0.1);
  transform: translateY(-3px);
}

.choice-card:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.choice-top {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.choice-art {
  display: grid;
  flex: 1;
  place-items: center;
  height: 146px;
  padding-top: 2px;
}

.choice-pet {
  width: 154px;
  height: auto;
}

.choice-card--pose .choice-pet {
  width: 158px;
}

.choice-go {
  display: grid;
  flex: none;
  place-items: center;
  width: 34px;
  height: 34px;
  margin-top: 2px;
  border: 1px solid rgba(70, 104, 91, 0.16);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.72);
  color: #315345;
  transition: color 0.18s ease, background 0.18s ease, border-color 0.18s ease;
}

.choice-go svg {
  width: 17px;
  height: 17px;
}

.choice-card:hover .choice-go {
  border-color: #315345;
  background: #315345;
  color: #fbf7ea;
}

.choice-body {
  position: relative;
  z-index: 1;
  margin-top: auto;
}

.choice-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.choice-title-row h3 {
  margin: 0;
  color: var(--ink);
  font-family: var(--serif);
  font-size: 24px;
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: 0.02em;
}

.soon-tag {
  padding: 3px 8px;
  border: 1px solid rgba(197, 154, 91, 0.3);
  border-radius: 999px;
  background: rgba(197, 154, 91, 0.13);
  color: #88622f;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.03em;
  white-space: nowrap;
}

.choice-body p {
  margin: 7px 0 0;
  color: #5c7266;
  font-size: 13px;
  line-height: 1.75;
}

@media (max-width: 980px) {
  .hero-art {
    width: 310px;
    height: 198px;
  }

  .hero-disc {
    top: 10px;
    right: 10px;
    width: 184px;
    height: 184px;
  }

  .hero-dog {
    width: 202px;
  }

  .hero-cat {
    width: 136px;
  }
}

@media (max-width: 800px) {
  .home-page {
    width: min(100% - 32px, 1120px);
    padding: 26px 0 46px;
  }

  .home-hero {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    min-height: 0;
  }

  .hero-copy {
    max-width: none;
  }

  .hero-lead {
    margin-top: 10px;
    font-size: 14px;
  }

  .hero-art {
    align-self: center;
    width: 290px;
    height: 184px;
    margin-top: 6px;
  }

  .hero-disc {
    top: 8px;
    right: 6px;
    width: 170px;
    height: 170px;
  }

  .hero-dog {
    bottom: 3px;
    left: 2px;
    width: 188px;
  }

  .hero-cat {
    right: -2px;
    width: 128px;
  }

  .hero-dot--gold {
    top: 20px;
    left: 22px;
  }

  .choices-head {
    align-items: flex-start;
    flex-direction: column;
    gap: 4px;
    margin: 16px 0 14px;
  }

  .choices-note {
    margin: 0;
    text-align: left;
  }

  .choice-grid {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .choice-card {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    grid-template-rows: auto 1fr;
    column-gap: 12px;
    min-height: 0;
    padding: 14px 16px;
    border-radius: 18px;
  }

  .choice-top {
    display: contents;
  }

  .choice-art {
    grid-column: 1;
    grid-row: 1 / span 2;
    align-self: center;
    width: 120px;
    height: 112px;
    padding: 0;
  }

  .choice-pet,
  .choice-card--pose .choice-pet {
    width: 118px;
  }

  .choice-go {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
    width: 30px;
    height: 30px;
    margin-top: 4px;
  }

  .choice-go svg {
    width: 15px;
    height: 15px;
  }

  .choice-body {
    grid-column: 2;
    grid-row: 1 / span 2;
    align-self: end;
    margin: 0;
    padding-right: 2px;
  }

  .choice-title-row {
    margin-top: 30px;
  }

  .choice-title-row h3 {
    font-size: 21px;
  }

  .choice-body p {
    margin-top: 4px;
    font-size: 12.5px;
    line-height: 1.65;
  }
}

@media (max-width: 370px) {
  .choice-card {
    grid-template-columns: 102px minmax(0, 1fr);
    padding: 12px 14px;
  }

  .choice-art {
    width: 102px;
    height: 98px;
  }

  .choice-pet,
  .choice-card--pose .choice-pet {
    width: 102px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .choice-card,
  .choice-go {
    transition: none;
  }

  .choice-card:hover {
    transform: none;
  }
}
</style>
