<!--
  模块：内部页公共外壳（T05 内部首页与登录跳转 + 个人主页第一版）
  职责：为 /app 提供顶栏（品牌、三个栏目导航、有权限时的抄送处理入口、超管的审计与账号管理入口、账号入口）、RouterView 内容区和全局 AI 问答浮窗。
  边界：只负责内部页布局与入口；抄送处理页本身再校验权限与后端校验；公开首页/登录页不挂载问答浮窗；业务内容由子路由视图实现。
  关联：appSections.ts、router/index.ts、stores/auth.ts、components/AssistantWidget.vue、views/AppReviewView.vue；ADR-0022、ADR-0024。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { APP_SECTIONS } from '../appSections'
import { useAuthStore } from '../stores/auth'
import AssistantWidget from './AssistantWidget.vue'

const route = useRoute()
const auth = useAuthStore()

const avatarText = computed(() => auth.user?.displayName.trim().slice(0, 1) || '宠')
const canHandleConfuse = computed(() => auth.user?.permissions.canHandleConfuse === true)
const canManageUsers = computed(() => auth.user?.permissions.canManageUsers === true)
const isSuperAdmin = computed(() => auth.user?.roleCode === 'super_admin')

function isSectionActive(path: string): boolean {
  return route.path === path || route.path.startsWith(`${path}/`)
}

</script>

<template>
  <div class="app-frame">
    <header class="app-topbar">
      <div class="topbar-inner">
        <RouterLink to="/app" class="brand" aria-label="宠派智能科技 · 内部首页">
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
              <path d="M20.7 22.4 Q22 23.8 23.3 22.4" stroke="#46685b" stroke-width="1.7" stroke-linecap="round" />
              <circle cx="22" cy="21.8" r="1.25" fill="#46685b" />
              <path d="M17 29.5 C19.8 31.6 24.2 31.6 27 29.5" stroke="#8dbda7" stroke-width="2" stroke-linecap="round" />
              <circle cx="33" cy="29" r="1.2" fill="#bf9a68" />
            </svg>
          </span>
          <span class="brand-copy">
            <span class="brand-name">宠派智能科技</span>
            <span class="brand-en">PETPAL INTELLIGENCE</span>
          </span>
        </RouterLink>

        <nav class="app-nav" aria-label="内部栏目">
          <RouterLink
            v-for="section in APP_SECTIONS"
            :key="section.id"
            :to="section.to"
            class="app-nav-link"
            :class="{ 'is-active': isSectionActive(section.to) }"
            :aria-current="isSectionActive(section.to) ? 'page' : undefined"
          >
            {{ section.title }}
          </RouterLink>
          <RouterLink
            v-if="canHandleConfuse"
            to="/app/review"
            class="app-nav-link"
            :class="{ 'is-active': isSectionActive('/app/review') }"
            :aria-current="isSectionActive('/app/review') ? 'page' : undefined"
          >
            抄送处理
          </RouterLink>
          <RouterLink
            v-if="isSuperAdmin"
            to="/app/audit"
            class="app-nav-link"
            :class="{ 'is-active': isSectionActive('/app/audit') }"
            :aria-current="isSectionActive('/app/audit') ? 'page' : undefined"
          >
            审计记录
          </RouterLink>
          <RouterLink
            v-if="canManageUsers"
            to="/app/accounts"
            class="app-nav-link"
            :class="{ 'is-active': isSectionActive('/app/accounts') }"
            :aria-current="isSectionActive('/app/accounts') ? 'page' : undefined"
          >
            账号管理
          </RouterLink>
        </nav>

        <RouterLink to="/app/profile" class="account-chip" aria-label="进入个人主页">
            <span class="account-avatar" aria-hidden="true">{{ avatarText }}</span>
            <span class="account-copy">
              <span class="account-name">{{ auth.user?.displayName ?? '已登录用户' }}</span>
              <span class="account-role">{{ auth.user?.roleName ?? '内部成员' }}</span>
            </span>
        </RouterLink>
      </div>
    </header>

    <main class="app-main">
      <RouterView />
    </main>

    <AssistantWidget />
  </div>
</template>

<style scoped>
.app-frame {
  --ink: #20322b;
  --ink-soft: #586c62;
  --mint: #7ebda4;
  --gold: #c59a5b;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  display: flex;
  flex-direction: column;
  min-height: 100svh;
  color: var(--ink);
  font-family: var(--sans);
  background:
    radial-gradient(ellipse 48% 42% at 94% 2%, rgba(187, 224, 207, 0.62), transparent 72%),
    radial-gradient(ellipse 42% 36% at 2% 100%, rgba(252, 236, 205, 0.76), transparent 74%),
    linear-gradient(180deg, #fbfdf8 0%, #f4faf4 56%, #edf6ef 100%);
  -webkit-font-smoothing: antialiased;
}

.app-topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  border-bottom: 1px solid rgba(70, 104, 91, 0.13);
  background: rgba(250, 253, 248, 0.9);
  backdrop-filter: blur(14px);
}

.topbar-inner {
  display: flex;
  align-items: center;
  gap: 24px;
  width: min(1180px, calc(100% - 48px));
  min-height: 74px;
  margin: 0 auto;
}

.brand {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 10px;
  color: var(--ink);
  text-decoration: none;
  border-radius: 12px;
}

.brand:focus-visible,
.app-nav-link:focus-visible,
.account-chip:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.brand-mark {
  display: block;
  width: 38px;
  height: 38px;
}

.brand-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  line-height: 1.1;
}

.brand-name {
  font-family: var(--serif);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.brand-en {
  color: #7c9186;
  font-family: var(--mono);
  font-size: 8px;
  letter-spacing: 0.11em;
  white-space: nowrap;
}

.app-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 14px;
}

.app-nav-link {
  padding: 10px 15px;
  border-radius: 999px;
  color: #52675c;
  font-size: 14px;
  font-weight: 500;
  letter-spacing: 0.03em;
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.16s ease, background 0.16s ease;
}

.app-nav-link:hover {
  color: var(--ink);
  background: rgba(126, 189, 164, 0.12);
}

.app-nav-link.is-active {
  color: #1e4a3a;
  background: rgba(126, 189, 164, 0.22);
  font-weight: 600;
}

.account-chip {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  margin-left: auto;
  padding: 5px 11px 5px 5px;
  border-radius: 999px;
  color: inherit;
  text-decoration: none;
  transition: background 0.16s ease;
}

.account-chip:hover {
  background: rgba(126, 189, 164, 0.13);
}

.account-avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: linear-gradient(140deg, #1e4738, #3d715c);
  color: #f6e7c4;
  font-family: var(--serif);
  font-size: 15px;
  font-weight: 700;
  box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.16);
}

.account-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  line-height: 1.2;
}

.account-name {
  max-width: 120px;
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-role {
  color: #7b9084;
  font-size: 10.5px;
  white-space: nowrap;
}

.app-main {
  flex: 1;
  width: 100%;
}

@media (max-width: 760px) {
  .topbar-inner {
    flex-wrap: wrap;
    gap: 9px 12px;
    width: min(100% - 32px, 1180px);
    min-height: 0;
    padding: 12px 0 10px;
  }

  .brand {
    order: 1;
    gap: 8px;
  }

  .brand-mark {
    width: 34px;
    height: 34px;
  }

  .brand-name {
    font-size: 17px;
  }

  .brand-en {
    display: none;
  }

  .account-chip {
    order: 2;
    gap: 8px;
    padding: 3px 7px 3px 3px;
  }

  .account-avatar {
    width: 30px;
    height: 30px;
    font-size: 13px;
  }

  .app-nav {
    order: 3;
    flex: 1 0 100%;
    gap: 6px;
    margin-left: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .app-nav::-webkit-scrollbar {
    display: none;
  }

  .app-nav-link {
    flex: 1 0 auto;
    padding: 9px 10px;
    text-align: center;
    font-size: 13.5px;
  }
}

@media (max-width: 370px) {
  .brand-copy {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .app-nav-link,
  .account-chip {
    transition: none;
  }
}
</style>
