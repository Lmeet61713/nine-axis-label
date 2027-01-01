<!--
  模块：了解项目页（/app/about，T05 内部首页三栏目）
  职责：在内部壳内用简洁内容介绍宠派智能科技、Nine Axis Label 定位、三个栏目与当前建设阶段。
  边界：仅描述已落地功能，不编造未验证数据；姿态/音频仍是一个身份两个业务路由；音频未实现；鉴权由路由守卫负责。
  关联：appSections.ts、components/AppShell.vue、components/PetMascot.vue、views/AppPoseView.vue；项目定位见根 README/当前五表口径。
-->
<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { APP_SECTIONS } from '../appSections'
import PetMascot from '../components/PetMascot.vue'
</script>

<template>
  <section class="about-page" aria-labelledby="about-title">
    <div class="about-hero">
      <div class="about-copy">
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />ABOUT · 了解项目</p>
        <h1 id="about-title">让每一帧，<br /><em>都读懂它的行为。</em></h1>
        <p class="about-lead">
          Nine Axis Label 是宠派智能科技面向犬类行为的视频标注与训练数据平台。我们希望用认真、清晰的方式，记录每一只毛孩子的行为片段。
        </p>
      </div>
      <div class="about-art" aria-hidden="true">
        <span class="about-ring" />
        <PetMascot variant="paw" class="about-pet" />
      </div>
    </div>

    <div class="about-grid">
      <article class="about-card">
        <p class="card-index">01</p>
        <h2>我们在做什么</h2>
        <p>围绕犬只行为视频的标注与训练数据场景，把视频里发生的行为，整理成清楚、可信的记录。</p>
      </article>

      <article class="about-card">
        <p class="card-index">02</p>
        <h2>三个栏目</h2>
        <ul class="section-list">
          <li v-for="section in APP_SECTIONS" :key="section.id">
            <strong>{{ section.title }}</strong>
            <span>{{ section.id === 'about' ? '项目介绍' : section.upcoming ? '即将开放' : section.id === 'pose' ? '五人标注' : '已开放' }}</span>
          </li>
        </ul>
      </article>

      <article class="about-card">
          <p class="card-index">03</p>
          <h2>现在进行到哪</h2>
          <p>姿态标注已接入实体窗口播放、五人独立标注、满五票冻结与多数/抄送；管理员可在“抄送处理”查看五票并提交独立终判，所有改动留有只增审计。AI 问答浮窗已上线，但尚未接入知识库；音频标注仍在建设中。</p>
      </article>
    </div>

    <div class="about-foot">
      <RouterLink to="/app" class="back-link">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H6M11 6.5 5.5 12 11 17.5" />
        </svg>
        返回内部首页
      </RouterLink>
      <span class="foot-note">宠派智能科技 · Nine Axis Label</span>
    </div>
  </section>
</template>

<style scoped>
.about-page {
  width: min(1080px, calc(100% - 48px));
  margin: 0 auto;
  padding: 42px 0 64px;
}

.about-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 36px;
  padding: 8px 0 32px;
}

.about-copy {
  min-width: 0;
  max-width: 650px;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 14px;
  color: #72877b;
  font-family: var(--mono, 'Consolas', monospace);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gold, #c59a5b);
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}

h1 {
  margin: 0;
  color: var(--ink, #20322b);
  font-family: var(--serif, 'Songti SC', 'SimSun', serif);
  font-size: clamp(2rem, 4.2vw, 3.1rem);
  font-weight: 700;
  line-height: 1.32;
  letter-spacing: 0.015em;
}

h1 em {
  color: #2e6a54;
  font-style: normal;
}

.about-lead {
  margin: 18px 0 0;
  color: var(--ink-soft, #586c62);
  font-size: 14.5px;
  line-height: 1.9;
}

.about-art {
  position: relative;
  flex: none;
  width: 245px;
  height: 190px;
}

.about-ring {
  position: absolute;
  top: 8px;
  left: 22px;
  width: 174px;
  height: 174px;
  border: 1px solid rgba(126, 189, 164, 0.32);
  border-radius: 50%;
  background:
    radial-gradient(circle at 38% 30%, rgba(255, 255, 255, 0.78), transparent 56%),
    rgba(213, 236, 223, 0.55);
}

.about-pet {
  position: absolute;
  bottom: 0;
  left: 0;
  width: 224px;
  filter: drop-shadow(0 10px 14px rgba(48, 86, 69, 0.08));
}

.about-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.about-card {
  padding: 22px 22px 24px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.68);
  box-shadow: 0 10px 26px rgba(43, 79, 63, 0.045);
}

.about-card:nth-child(1) {
  background: linear-gradient(155deg, #f1faf5 0%, rgba(255, 255, 255, 0.76) 72%);
}

.about-card:nth-child(2) {
  background: linear-gradient(155deg, #fbf5e9 0%, rgba(255, 255, 255, 0.76) 72%);
}

.about-card:nth-child(3) {
  background: linear-gradient(155deg, #eff7f2 0%, rgba(255, 255, 255, 0.76) 72%);
}

.card-index {
  margin: 0 0 16px;
  color: #a0865b;
  font-family: var(--mono, 'Consolas', monospace);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.16em;
}

.about-card h2 {
  margin: 0;
  color: var(--ink, #20322b);
  font-family: var(--serif, 'Songti SC', 'SimSun', serif);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: 0.02em;
}

.about-card > p:last-child {
  margin: 10px 0 0;
  color: #5c7266;
  font-size: 13px;
  line-height: 1.85;
}

.section-list {
  margin: 11px 0 0;
  padding: 0;
  list-style: none;
}

.section-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px dashed rgba(70, 104, 91, 0.16);
  color: #5c7266;
  font-size: 13px;
  line-height: 1.6;
}

.section-list li:last-child {
  border-bottom: 0;
}

.section-list strong {
  color: var(--ink, #20322b);
  font-weight: 600;
}

.section-list span {
  flex: none;
  color: #8b9b91;
  font-size: 11px;
}

.about-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  margin-top: 26px;
  padding: 0 4px;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border: 1px solid rgba(70, 104, 91, 0.24);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.65);
  color: #315345;
  font-size: 12.5px;
  font-weight: 500;
  text-decoration: none;
  transition: background 0.16s ease, border-color 0.16s ease;
}

.back-link svg {
  width: 16px;
  height: 16px;
}

.back-link:hover {
  border-color: #46685b;
  background: #ffffff;
}

.back-link:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.foot-note {
  color: #8b9c92;
  font-size: 11px;
  letter-spacing: 0.04em;
}

@media (max-width: 900px) {
  .about-hero {
    gap: 18px;
  }

  .about-art {
    width: 200px;
    height: 164px;
  }

  .about-ring {
    left: 14px;
    width: 148px;
    height: 148px;
  }

  .about-pet {
    width: 186px;
  }

  .about-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .about-page {
    width: min(100% - 32px, 1080px);
    padding: 26px 0 46px;
  }

  .about-hero {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
    padding: 0 0 22px;
  }

  .about-copy {
    max-width: none;
  }

  .about-lead {
    margin-top: 12px;
    font-size: 13.5px;
    line-height: 1.85;
  }

  .about-art {
    align-self: center;
    width: 230px;
    height: 170px;
    margin-top: 2px;
  }

  .about-ring {
    left: 26px;
    width: 160px;
    height: 160px;
  }

  .about-pet {
    left: 8px;
    width: 210px;
  }

  .about-card {
    padding: 18px 18px 20px;
    border-radius: 18px;
  }

  .about-foot {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
    margin-top: 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .back-link {
    transition: none;
  }
}
</style>
