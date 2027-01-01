<!--
  模块：音频标注占位页（/app/audio，T05 内部首页三栏目）
  职责：按路由 props 的 kind 展示音频标注的即将开放说明、宠物插画、无标注权限提示与返回内部首页入口。
  边界：仅用于 /app/audio 占位（音频尚未实现）；姿态标注（/app/pose）已由 AppPoseView 提供实体窗口播放、五人标注与冻结/抄送状态；本页不实现标注交互、上传/播放、任务或提交，不含可点击的假开始按钮。
  关联：appSections.ts、components/AppShell.vue、components/PetMascot.vue、router/index.ts、views/AppPoseView.vue、stores/auth.ts。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import PetMascot from '../components/PetMascot.vue'
import { useAuthStore } from '../stores/auth'

const props = defineProps<{ kind: 'pose' | 'audio' }>()
const auth = useAuthStore()

const copy = computed(() =>
  props.kind === 'pose'
    ? {
        eyebrow: 'POSE ANNOTATION',
        title: '姿态标注',
        mascot: 'dog' as const,
        lead: '姿态标注工作区正在建设中。开放后，这里会是犬只视频姿态标注的入口。',
      }
    : {
        eyebrow: 'AUDIO ANNOTATION',
        title: '音频标注',
        mascot: 'cat' as const,
        lead: '音频标注工作区正在建设中。开放后，这里会是犬只音频标注的入口。',
      },
)

const canLabel = computed(() => auth.user?.permissions.canLabel ?? false)
</script>

<template>
  <section class="annotation-page" :class="`annotation-page--${kind}`" aria-labelledby="annotation-title">
    <div class="placeholder-card">
      <div class="placeholder-art" aria-hidden="true">
        <span class="art-halo" />
        <span class="art-dot art-dot--gold" />
        <span class="art-dot art-dot--mint" />
        <PetMascot :variant="copy.mascot" class="placeholder-pet" />
      </div>

      <p class="eyebrow">{{ copy.eyebrow }}</p>
      <h1 id="annotation-title">{{ copy.title }}</h1>
      <span class="soon-pill">即将开放</span>
      <p class="placeholder-lead">{{ copy.lead }}</p>

      <p v-if="!canLabel" class="role-note">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 10.8v5.4" />
          <circle cx="12" cy="7.7" r=".9" fill="currentColor" stroke="none" />
        </svg>
        当前账号暂不具备标注权限；正式标注功能上线后，将按角色权限开放。
      </p>

      <RouterLink to="/app" class="back-link">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H6M11 6.5 5.5 12 11 17.5" />
        </svg>
        返回内部首页
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.annotation-page {
  width: min(1120px, calc(100% - 48px));
  margin: 0 auto;
  padding: 42px 0 64px;
}

.placeholder-card {
  position: relative;
  max-width: 720px;
  margin: 6px auto 0;
  padding: 30px 36px 38px;
  overflow: hidden;
  border: 1px solid rgba(70, 104, 91, 0.15);
  border-radius: 26px;
  background:
    radial-gradient(ellipse 44% 50% at 88% 0%, rgba(255, 255, 255, 0.85), transparent 70%),
    linear-gradient(160deg, #f9fcf8 0%, #f1f8f2 100%);
  box-shadow: 0 14px 38px rgba(43, 79, 63, 0.065);
  text-align: center;
}

.annotation-page--pose .placeholder-card {
  background:
    radial-gradient(ellipse 44% 50% at 88% 0%, rgba(255, 255, 255, 0.85), transparent 70%),
    linear-gradient(160deg, #fdfcf7 0%, #fbf4e5 100%);
}

.annotation-page--audio .placeholder-card {
  background:
    radial-gradient(ellipse 44% 50% at 88% 0%, rgba(255, 255, 255, 0.85), transparent 70%),
    linear-gradient(160deg, #f9fcf9 0%, #edf6f0 100%);
}

.placeholder-card::after {
  position: absolute;
  right: -70px;
  bottom: -90px;
  width: 210px;
  height: 210px;
  border: 1px solid rgba(126, 189, 164, 0.16);
  border-radius: 50%;
  content: '';
  pointer-events: none;
}

.placeholder-art {
  position: relative;
  width: 242px;
  height: 188px;
  margin: 0 auto 4px;
}

.art-halo {
  position: absolute;
  top: 10px;
  left: 50%;
  width: 166px;
  height: 166px;
  border: 1px solid rgba(126, 189, 164, 0.3);
  border-radius: 50%;
  background:
    radial-gradient(circle at 38% 30%, rgba(255, 255, 255, 0.82), transparent 58%),
    rgba(222, 240, 229, 0.58);
  transform: translateX(-50%);
}

.annotation-page--pose .art-halo {
  background:
    radial-gradient(circle at 38% 30%, rgba(255, 255, 255, 0.82), transparent 58%),
    rgba(246, 233, 208, 0.7);
}

.placeholder-pet {
  position: absolute;
  bottom: 0;
  left: 50%;
  width: 218px;
  filter: drop-shadow(0 10px 14px rgba(48, 86, 69, 0.09));
  transform: translateX(-50%);
}

.art-dot {
  position: absolute;
  border-radius: 50%;
}

.art-dot--gold {
  top: 35px;
  left: 11px;
  width: 8px;
  height: 8px;
  background: rgba(197, 154, 91, 0.6);
}

.art-dot--mint {
  right: 11px;
  bottom: 56px;
  width: 7px;
  height: 7px;
  background: rgba(126, 189, 164, 0.72);
}

.eyebrow {
  margin: 0 0 8px;
  color: #81958a;
  font-family: var(--mono, 'Consolas', monospace);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.16em;
}

h1 {
  margin: 0;
  color: var(--ink, #20322b);
  font-family: var(--serif, 'Songti SC', 'SimSun', serif);
  font-size: clamp(2rem, 4vw, 2.7rem);
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.025em;
}

.soon-pill {
  display: inline-block;
  margin-top: 12px;
  padding: 4px 12px;
  border: 1px solid rgba(197, 154, 91, 0.32);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.6);
  color: #88622f;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
}

.placeholder-lead {
  max-width: 470px;
  margin: 16px auto 0;
  color: #5c7266;
  font-size: 14px;
  line-height: 1.9;
}

.role-note {
  display: inline-flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 470px;
  margin: 18px auto 0;
  padding: 10px 13px;
  border: 1px solid #e7d7bd;
  border-radius: 12px;
  background: rgba(255, 251, 241, 0.8);
  color: #776348;
  font-size: 12px;
  line-height: 1.7;
  text-align: left;
}

.role-note svg {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 24px;
  padding: 10px 18px;
  border: 1px solid rgba(70, 104, 91, 0.25);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.66);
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

@media (max-width: 760px) {
  .annotation-page {
    width: min(100% - 32px, 1120px);
    padding: 24px 0 46px;
  }

  .placeholder-card {
    padding: 22px 18px 28px;
    border-radius: 22px;
  }

  .placeholder-art {
    width: 214px;
    height: 168px;
  }

  .art-halo {
    top: 8px;
    width: 146px;
    height: 146px;
  }

  .placeholder-pet {
    width: 192px;
  }

  .placeholder-lead {
    margin-top: 13px;
    font-size: 13px;
    line-height: 1.85;
  }

  .role-note {
    display: flex;
    margin-top: 16px;
    font-size: 11.5px;
  }

  .back-link {
    margin-top: 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .back-link {
    transition: none;
  }
}
</style>
