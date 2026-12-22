<!--
  模块：登录界面（/login，开发登录）
  职责：宠派智能科技品牌登录页——品牌欢迎区、账号/密码表单、前端校验、密码显示切换、记住账号；调用后端真实登录，并在已登录时显示当前身份与退出按钮。
  边界：不保存密码、不做自助注册/短信/路由守卫；已登录后暂留在本页显示身份，标注员/管理员/超管工作台与超管建号界面后续接入；「返回首页」回品牌首屏 `/`。
  关联：用户 2026-12-22「宠派品牌首屏→按钮进登录页」需求与开发登录方案；apps/web/src/stores/auth.ts；apps/api/src/routes/auth.ts。
-->
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useAuthStore } from '../stores/auth'

const LAST_ACCOUNT_KEY = 'nine-axis-label:last-account'
const roleLabels: Record<string, string> = {
  annotator: '标注员',
  admin: '管理员',
  super_admin: '超级管理员',
}

const auth = useAuthStore()
const account = ref('')
const password = ref('')
const showPassword = ref(false)
const remember = ref(true)
const notice = ref('')
const noticeKind = ref<'info' | 'error'>('info')
const errors = reactive({ account: '', password: '' })
const roleLabel = computed(() => {
  if (!auth.user) return ''
  return roleLabels[auth.user.roleCode] ?? auth.user.roleName
})

function clearError(field: 'account' | 'password') {
  errors[field] = ''
  if (noticeKind.value === 'error') notice.value = ''
}

function rememberAccount() {
  try {
    if (remember.value) localStorage.setItem(LAST_ACCOUNT_KEY, account.value.trim())
    else localStorage.removeItem(LAST_ACCOUNT_KEY)
  } catch {}
}

async function submit() {
  if (auth.loading) return
  errors.account = account.value.trim() ? '' : '请输入账号'
  errors.password = password.value ? '' : '请输入密码'
  if (errors.account || errors.password) {
    noticeKind.value = 'error'
    notice.value = '请先补全账号和密码。'
    return
  }
  notice.value = ''
  const result = await auth.login(account.value.trim(), password.value)
  if (!result.ok) {
    noticeKind.value = 'error'
    notice.value = result.message
    return
  }
  password.value = ''
  rememberAccount()
  noticeKind.value = 'info'
}

function forgotPassword() {
  noticeKind.value = 'info'
  notice.value = '请联系系统管理员重置密码。'
}

async function signOut() {
  await auth.logout()
  password.value = ''
  notice.value = ''
  noticeKind.value = 'info'
}

onMounted(async () => {
  try {
    const saved = localStorage.getItem(LAST_ACCOUNT_KEY)
    if (saved) {
      account.value = saved
      remember.value = true
    }
  } catch {}
  if (!auth.initialized) await auth.loadSession()
})
</script>

<template>
  <div class="login-page">
    <div class="ambient" aria-hidden="true">
      <span class="orb orb-a" />
      <span class="orb orb-b" />
    </div>

    <header class="login-header">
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
            <path d="M20.7 22.4 Q22 23.8 23.3 22.4" stroke="#46685b" stroke-width="1.7" stroke-linecap="round" />
            <circle cx="22" cy="21.8" r="1.25" fill="#46685b" />
            <path d="M17 29.5 C19.8 31.6 24.2 31.6 27 29.5" stroke="#8dbda7" stroke-width="2" stroke-linecap="round" />
            <circle cx="33" cy="29" r="1.2" fill="#bf9a68" />
          </svg>
        </span>
        <span class="brand-wordmark">
          <span class="brand-name">宠派智能科技</span>
          <span class="brand-en">PETPAL INTELLIGENCE</span>
        </span>
      </RouterLink>

      <RouterLink to="/" class="back-home">
        <span aria-hidden="true">←</span>
        返回首页
      </RouterLink>
    </header>

    <main class="login-shell">
      <section class="welcome-panel" aria-label="宠派智能科技欢迎区">
        <div class="welcome-top">
          <p class="welcome-kicker"><span class="kicker-dot" aria-hidden="true" />PETPAL · NINE AXIS LABEL</p>
          <h1>让每一帧，<br /><em>都读懂它的行为。</em></h1>
          <p>宠派智能科技 · 犬类行为视频标注与训练数据平台</p>
        </div>

        <div class="welcome-art" aria-hidden="true">
          <span class="art-orbit art-orbit-a" />
          <span class="art-orbit art-orbit-b" />
          <span class="brand-seal">
            <svg viewBox="0 0 44 44" fill="none">
              <path
                d="M14 20.5 C14 17.5 16.2 15.6 19 16.2 L22 11.5 L25 16.2 C27.8 15.6 30 17.5 30 20.5 C30 24 27.2 26.5 22 26.5 C16.8 26.5 14 24 14 20.5 Z"
                fill="#fff7e3"
                stroke="#46685b"
                stroke-width="1.8"
                stroke-linejoin="round"
              />
              <path
                d="M14.4 19 L12.2 14.2 L17.4 14.8 M29.6 19 L31.8 14.2 L26.6 14.8"
                fill="#ddc197"
                stroke="#46685b"
                stroke-width="1.8"
                stroke-linejoin="round"
              />
              <circle cx="19.4" cy="20.2" r="1.2" fill="#46685b" />
              <circle cx="24.6" cy="20.2" r="1.2" fill="#46685b" />
              <path d="M20.7 22.4 Q22 23.8 23.3 22.4" stroke="#46685b" stroke-width="1.6" stroke-linecap="round" />
              <circle cx="22" cy="21.8" r="1.25" fill="#46685b" />
              <path d="M17 29.5 C19.8 31.6 24.2 31.6 27 29.5" stroke="#7cae96" stroke-width="1.9" stroke-linecap="round" />
            </svg>
            <span>PETPAL</span>
          </span>
          <svg class="art-star art-star-a" viewBox="0 0 24 24" fill="none">
            <path d="M12 1.5c.7 6.6 3.9 9.8 10.5 10.5-6.6.7-9.8 3.9-10.5 10.5C11.3 15.9 8.1 12.7 1.5 12 8.1 11.3 11.3 8.1 12 1.5Z" fill="currentColor" />
          </svg>
          <svg class="art-star art-star-b" viewBox="0 0 24 24" fill="none">
            <path d="M12 1.5c.7 6.6 3.9 9.8 10.5 10.5-6.6.7-9.8 3.9-10.5 10.5C11.3 15.9 8.1 12.7 1.5 12 8.1 11.3 11.3 8.1 12 1.5Z" fill="currentColor" />
          </svg>
          <span class="art-dot art-dot-a" />
          <span class="art-dot art-dot-b" />
        </div>

        <div class="welcome-foot">
          <span class="foot-rule" aria-hidden="true" />
          <p>以认真对待每一帧的方式，<br />积累值得信任的行为数据。</p>
        </div>
      </section>

      <section class="form-panel" aria-labelledby="login-title">
        <template v-if="!auth.user">
        <p class="form-kicker">WELCOME BACK</p>
        <h2 id="login-title">欢迎回来</h2>
        <p class="form-sub">请使用工作账号登录 <strong>Nine Axis Label</strong> 标注系统。</p>

        <form class="login-form" novalidate @submit.prevent="submit">
          <div class="field-group">
            <label for="login-account">账号</label>
            <div class="field" :class="{ 'is-invalid': errors.account }">
              <svg class="field-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="8.2" r="3.6" />
                <path d="M5 20c.7-3.5 3.4-5.7 7-5.7s6.3 2.2 7 5.7" />
              </svg>
              <input
                id="login-account"
                v-model="account"
                name="username"
                type="text"
                autocomplete="username"
                placeholder="请输入账号"
                :aria-invalid="!!errors.account"
                :aria-describedby="errors.account ? 'login-account-error' : undefined"
                @input="clearError('account')"
              />
            </div>
            <p v-if="errors.account" id="login-account-error" class="field-error">{{ errors.account }}</p>
          </div>

          <div class="field-group">
            <label for="login-password">密码</label>
            <div class="field" :class="{ 'is-invalid': errors.password }">
              <svg class="field-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="5" y="10.2" width="14" height="9.8" rx="2.6" />
                <path d="M8.5 10.2V7.6a3.5 3.5 0 0 1 7 0v2.6" />
                <circle cx="12" cy="15" r="1.15" fill="currentColor" stroke="none" />
              </svg>
              <input
                id="login-password"
                v-model="password"
                name="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                placeholder="请输入密码"
                :aria-invalid="!!errors.password"
                :aria-describedby="errors.password ? 'login-password-error' : undefined"
                @input="clearError('password')"
              />
              <button
                type="button"
                class="field-action"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                :aria-pressed="showPassword"
                @click="showPassword = !showPassword"
              >
                <svg v-if="showPassword" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3.5 12s3.1-5.4 8.5-5.4 8.5 5.4 8.5 5.4-3.1 5.4-8.5 5.4S3.5 12 3.5 12Z" />
                  <circle cx="12" cy="12" r="2.4" />
                  <path d="m4.6 4.6 14.8 14.8" />
                </svg>
                <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3.5 12s3.1-5.4 8.5-5.4 8.5 5.4 8.5 5.4-3.1 5.4-8.5 5.4S3.5 12 3.5 12Z" />
                  <circle cx="12" cy="12" r="2.4" />
                </svg>
              </button>
            </div>
            <p v-if="errors.password" id="login-password-error" class="field-error">{{ errors.password }}</p>
          </div>

          <div class="form-row">
            <label class="remember">
              <input v-model="remember" type="checkbox" />
              <span class="checkmark" aria-hidden="true">
                <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m2.2 6.2 2.4 2.4 5.2-5.2" />
                </svg>
              </span>
              <span>记住账号</span>
            </label>
            <button class="text-button" type="button" @click="forgotPassword">忘记密码？</button>
          </div>

          <button class="submit-button" type="submit" :disabled="auth.loading">
            <span>{{ auth.loading ? '登录中…' : '登录' }}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 12h13M13 6.5l5.5 5.5L13 17.5" />
            </svg>
          </button>

          <div v-if="notice" class="notice" :class="{ 'is-error': noticeKind === 'error' }" role="status" aria-live="polite">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 11v5" />
              <circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none" />
            </svg>
            <span>{{ notice }}</span>
          </div>
        </form>

        <p class="form-foot">登录后按账号角色进入对应界面 <span>·</span> 开发阶段</p>
        </template>

        <template v-else>
          <p class="form-kicker">SIGNED IN</p>
          <h2 id="login-title">登录成功</h2>
          <p class="form-sub">欢迎回来，<strong>{{ auth.user.displayName }}</strong>。</p>

          <div class="signed-card" role="status">
            <span class="signed-avatar" aria-hidden="true">{{ auth.user.displayName.slice(0, 1) }}</span>
            <div>
              <div class="signed-name">{{ auth.user.displayName }}</div>
              <div class="signed-meta">{{ auth.user.username }} <span>·</span> {{ roleLabel }}</div>
            </div>
          </div>

          <p class="signed-note">当前为开发阶段登录验证；{{ roleLabel }}对应的页面与超管建号界面将在后续接入。</p>

          <button class="submit-button signed-out" type="button" @click="signOut">退出登录</button>
          <p class="form-foot">登录状态由 HttpOnly Cookie 保持 <span>·</span> 7 天内有效</p>
        </template>
      </section>
    </main>

    <footer class="login-footer">© 2026 宠派智能科技 · Nine Axis Label</footer>
  </div>
</template>

<style scoped>
.login-page {
  --ink: #20322b;
  --ink-soft: #586c62;
  --mint: #7ebda4;
  --gold: #c59a5b;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  position: relative;
  min-height: 100svh;
  overflow: hidden;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  padding: 102px clamp(18px, 4vw, 48px) 22px;
  color: var(--ink);
  font-family: var(--sans);
  background:
    radial-gradient(ellipse 65% 55% at 86% 10%, rgba(197, 232, 215, 0.86), transparent 62%),
    radial-gradient(ellipse 50% 46% at 6% 96%, rgba(255, 243, 219, 0.96), transparent 70%),
    linear-gradient(135deg, #fbfdf8 0%, #f4faf4 46%, #e8f4ed 100%);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.login-page::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.5'/%3E%3C/svg%3E");
  mix-blend-mode: multiply;
  opacity: 0.075;
}

.ambient {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}

.orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(8px);
}

.orb-a {
  width: 480px;
  height: 480px;
  right: -130px;
  top: -180px;
  background: radial-gradient(circle, rgba(155, 213, 190, 0.56), transparent 70%);
}

.orb-b {
  width: 420px;
  height: 420px;
  left: -160px;
  bottom: -190px;
  background: radial-gradient(circle, rgba(246, 222, 180, 0.66), transparent 70%);
}

.login-header {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 22px clamp(20px, 4.4vw, 64px);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  color: var(--ink);
  text-decoration: none;
  border-radius: 12px;
}

.brand:focus-visible {
  outline: 2px solid #4e8b76;
  outline-offset: 4px;
}

.brand-mark {
  display: block;
  flex: none;
  width: 45px;
  height: 45px;
  border-radius: 14px;
  box-shadow: 0 6px 18px rgba(47, 91, 77, 0.13);
}

.brand-mark svg {
  display: block;
  width: 100%;
  height: 100%;
}

.brand-wordmark {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-name {
  font-size: 17px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: 0.06em;
  color: var(--ink);
}

.brand-en {
  font-family: var(--mono);
  font-size: 8.5px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.18em;
  color: #7b9186;
}

.back-home {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 9px 15px;
  border: 1px solid rgba(84, 121, 105, 0.22);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.52);
  color: #405a4f;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  transition: background 0.16s ease, transform 0.16s ease, border-color 0.16s ease;
}

.back-home:hover {
  border-color: rgba(84, 121, 105, 0.36);
  background: rgba(255, 255, 255, 0.86);
  transform: translateX(-2px);
}

.back-home:focus-visible {
  outline: 2px solid #4e8b76;
  outline-offset: 3px;
}

.login-shell {
  position: relative;
  z-index: 5;
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 0.96fr);
  width: min(1080px, 100%);
  margin: auto;
  overflow: hidden;
  border: 1px solid rgba(106, 146, 128, 0.2);
  border-radius: 32px;
  background: rgba(255, 255, 255, 0.54);
  box-shadow: 0 38px 84px rgba(45, 80, 66, 0.18), 0 5px 16px rgba(45, 80, 66, 0.06);
  backdrop-filter: blur(8px);
  animation: login-rise 0.64s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

.welcome-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 602px;
  padding: clamp(34px, 4.4vw, 58px);
  overflow: hidden;
  color: #f4efe2;
  background:
    radial-gradient(ellipse 82% 70% at 96% 3%, rgba(145, 199, 176, 0.42), transparent 60%),
    linear-gradient(152deg, #1e4236 0%, #275143 52%, #356655 100%);
}

.welcome-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.5'/%3E%3C/svg%3E");
  mix-blend-mode: soft-light;
  opacity: 0.18;
  pointer-events: none;
}

.welcome-panel::after {
  content: '';
  position: absolute;
  right: -168px;
  bottom: -196px;
  width: 420px;
  height: 420px;
  border: 1px solid rgba(245, 238, 219, 0.16);
  border-radius: 50%;
  box-shadow: 0 0 0 38px rgba(245, 238, 219, 0.035), 0 0 0 88px rgba(245, 238, 219, 0.022);
  pointer-events: none;
}

.welcome-top,
.welcome-foot,
.welcome-art {
  position: relative;
  z-index: 2;
}

.welcome-kicker {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  color: #d8c398;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: 0.17em;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d8c398;
  box-shadow: 0 0 0 4px rgba(216, 195, 152, 0.15);
}

.welcome-panel h1 {
  max-width: 94%;
  margin: 26px 0 0;
  color: #fbf7ea;
  font-family: var(--serif);
  font-size: clamp(2.05rem, 3.6vw, 3.2rem);
  font-weight: 600;
  line-height: 1.27;
  letter-spacing: 0.012em;
  text-wrap: balance;
  white-space: nowrap;
}

.welcome-panel h1 em {
  color: #f1d9a6;
  font-style: normal;
}

.welcome-top > p:last-child {
  max-width: 27rem;
  margin: 22px 0 0;
  color: rgba(241, 246, 237, 0.76);
  font-size: 14px;
  line-height: 1.85;
  letter-spacing: 0.02em;
}

.welcome-art {
  position: absolute;
  right: -24px;
  bottom: 60px;
  width: 210px;
  height: 210px;
  pointer-events: none;
}

.art-orbit {
  position: absolute;
  border: 1px solid rgba(243, 232, 206, 0.25);
  border-radius: 50%;
}

.art-orbit-a {
  inset: 12px;
  border-color: rgba(243, 232, 206, 0.3);
}

.art-orbit-b {
  inset: 38px;
  border-color: rgba(243, 232, 206, 0.22);
  border-style: dashed;
}

.brand-seal {
  position: absolute;
  inset: 65px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  border-radius: 50%;
  color: #425f52;
  background: radial-gradient(circle at 32% 24%, #fcf5e4, #ecd9b4);
  box-shadow: 0 16px 30px rgba(12, 34, 27, 0.3), inset 0 0 0 1px rgba(255, 255, 255, 0.46);
  animation: seal-float 6.5s ease-in-out infinite;
}

.brand-seal svg {
  display: block;
  width: 54px;
  height: 54px;
}

.brand-seal span {
  margin-top: -2px;
  color: #7c6b4d;
  font-family: var(--mono);
  font-size: 7.5px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.2em;
}

.art-star {
  position: absolute;
  color: #f1d9a6;
  filter: drop-shadow(0 0 8px rgba(241, 217, 166, 0.32));
}

.art-star-a {
  top: 31px;
  right: 8px;
  width: 18px;
  height: 18px;
}

.art-star-b {
  bottom: 52px;
  left: 0;
  width: 11px;
  height: 11px;
  opacity: 0.64;
}

.art-dot {
  position: absolute;
  border-radius: 50%;
  background: #eed6a6;
}

.art-dot-a {
  top: 78px;
  left: 17px;
  width: 5px;
  height: 5px;
  opacity: 0.75;
}

.art-dot-b {
  right: 42px;
  bottom: 22px;
  width: 3px;
  height: 3px;
  opacity: 0.55;
}

.welcome-foot {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  max-width: 68%;
  color: rgba(241, 246, 237, 0.68);
  font-size: 12px;
  line-height: 1.8;
  letter-spacing: 0.02em;
}

.welcome-foot p {
  margin: 0;
}

.foot-rule {
  flex: none;
  width: 28px;
  height: 1px;
  margin-top: 9px;
  background: #d8c398;
}

.form-panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: clamp(32px, 4.4vw, 58px) clamp(26px, 4vw, 52px);
  background: linear-gradient(165deg, rgba(255, 255, 255, 0.96), rgba(251, 254, 250, 0.88));
}

.form-kicker {
  margin: 0 0 11px;
  color: #8a9d92;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: 0.2em;
}

.form-panel h2 {
  margin: 0;
  color: var(--ink);
  font-family: var(--serif);
  font-size: clamp(2rem, 2.9vw, 2.5rem);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.025em;
}

.form-sub {
  margin: 12px 0 27px;
  color: #63766c;
  font-size: 12.5px;
  line-height: 1.75;
}

.form-sub strong {
  color: #305847;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.field-group > label {
  color: #344f43;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.035em;
}

.field {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 50px;
  padding: 0 13px;
  border: 1px solid #cfdcd4;
  border-radius: 13px;
  background: #fff;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}

.field:hover {
  border-color: #a8c4b7;
}

.field:focus-within {
  border-color: #57917a;
  box-shadow: 0 0 0 4px rgba(102, 163, 137, 0.15);
}

.field.is-invalid {
  border-color: #c56a56;
  box-shadow: 0 0 0 4px rgba(197, 106, 86, 0.11);
}

.field-icon {
  flex: none;
  width: 18px;
  height: 18px;
  color: #8aa095;
}

.field input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink);
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}

.field input::placeholder {
  color: #9aaba1;
}

.field input:-webkit-autofill {
  -webkit-text-fill-color: var(--ink);
  box-shadow: 0 0 0 1000px #fff inset;
}

.field-action {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #7d9388;
  cursor: pointer;
}

.field-action svg {
  width: 18px;
  height: 18px;
}

.field-action:hover {
  background: #f1f7f3;
  color: #315b4a;
}

.field-action:focus-visible {
  outline: 2px solid #57917a;
  outline-offset: 1px;
}

.field-error {
  margin: -1px 0 0;
  color: #b75543;
  font-size: 11.5px;
  line-height: 1.4;
}

.form-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: -1px;
}

.remember {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: #586e62;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  user-select: none;
}

.remember input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.checkmark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border: 1px solid #b8cbc0;
  border-radius: 4px;
  background: #fff;
  color: #fff;
  transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

.checkmark svg {
  width: 10px;
  height: 10px;
  opacity: 0;
  transform: scale(0.6);
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.remember input:checked + .checkmark {
  border-color: #376b56;
  background: #376b56;
}

.remember input:checked + .checkmark svg {
  opacity: 1;
  transform: none;
}

.remember input:focus-visible + .checkmark {
  box-shadow: 0 0 0 3px rgba(102, 163, 137, 0.22);
}

.text-button {
  padding: 2px 0;
  border: 0;
  border-bottom: 1px solid transparent;
  background: transparent;
  color: #3d6c58;
  font-family: var(--sans);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
  cursor: pointer;
}

.text-button:hover {
  border-bottom-color: #9cb9ab;
  color: #214d3c;
}

.text-button:focus-visible {
  outline: 2px solid #57917a;
  outline-offset: 3px;
  border-radius: 3px;
}

.submit-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  height: 50px;
  margin-top: 4px;
  border: 0;
  border-radius: 13px;
  background: linear-gradient(135deg, #275544, #3b6f5b);
  color: #fbf7ea;
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.1em;
  cursor: pointer;
  box-shadow: 0 14px 26px rgba(38, 84, 68, 0.24);
  transition: transform 0.16s ease, box-shadow 0.16s ease, filter 0.16s ease;
}

.submit-button:hover {
  filter: brightness(1.05);
  box-shadow: 0 18px 30px rgba(38, 84, 68, 0.28);
  transform: translateY(-1px);
}

.submit-button:active {
  transform: translateY(0);
}

.submit-button:focus-visible {
  outline: 2px solid #7ebda4;
  outline-offset: 3px;
}

.submit-button svg {
  width: 17px;
  height: 17px;
}

.submit-button:disabled {
  cursor: wait;
  filter: saturate(0.75);
  opacity: 0.72;
  transform: none;
}

.signed-card {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 4px 0 16px;
  padding: 16px;
  border: 1px solid #c9dece;
  border-radius: 16px;
  background: linear-gradient(135deg, #f2faf5, #fbf8ef);
}

.signed-avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: linear-gradient(140deg, #1f4739, #3b6b57);
  color: #f6e7c4;
  font-family: var(--serif);
  font-size: 21px;
  font-weight: 700;
  box-shadow: 0 6px 14px rgba(37, 76, 60, 0.18);
}

.signed-name {
  color: #233c31;
  font-family: var(--serif);
  font-size: 1.3rem;
  font-weight: 600;
  line-height: 1.3;
}

.signed-meta {
  margin-top: 4px;
  color: #6c8276;
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.5;
}

.signed-meta span {
  margin: 0 3px;
  color: #a8bba9;
}

.signed-note {
  margin: 0 0 18px;
  padding: 10px 12px;
  border: 1px solid #d8e5dc;
  border-radius: 11px;
  background: #f7fbf8;
  color: #5a7366;
  font-size: 12px;
  line-height: 1.7;
}

.signed-out {
  margin-top: 0;
}

.notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid #bcdccb;
  border-radius: 11px;
  background: #effaf3;
  color: #365e4e;
  font-size: 12px;
  line-height: 1.65;
}

.notice.is-error {
  border-color: #f0c6b9;
  background: #fdf2ee;
  color: #9b4a39;
}

.notice svg {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
}

.form-foot {
  margin: 20px 0 0;
  color: #8b9f94;
  font-size: 11px;
  line-height: 1.65;
}

.form-foot span {
  margin: 0 5px;
  color: #c0d0c6;
}

.login-footer {
  margin-top: 18px;
  color: #82968b;
  font-size: 11px;
  line-height: 1.5;
  letter-spacing: 0.04em;
  text-align: center;
}

@keyframes login-rise {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes seal-float {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-5px);
  }
}

@media (max-width: 1020px) {
  .login-page {
    padding-top: 94px;
  }

  .login-shell {
    grid-template-columns: 1fr;
    width: min(640px, 100%);
  }

  .welcome-panel {
    min-height: auto;
    gap: 24px;
    padding: 30px 32px 28px;
  }

  .welcome-art {
    display: none;
  }

  .welcome-panel h1 {
    max-width: 100%;
    margin-top: 18px;
    font-size: clamp(2rem, 6vw, 2.75rem);
  }

  .welcome-top > p:last-child {
    margin-top: 12px;
  }

  .welcome-foot {
    display: none;
  }

  .form-panel {
    padding: 30px 32px 34px;
  }
}

@media (max-width: 560px) {
  .login-page {
    padding: 84px 12px 18px;
  }

  .login-header {
    padding: 15px 16px;
  }

  .brand {
    gap: 9px;
  }

  .brand-mark {
    width: 38px;
    height: 38px;
    border-radius: 12px;
  }

  .brand-name {
    font-size: 15px;
  }

  .brand-en {
    font-size: 7.5px;
    letter-spacing: 0.14em;
  }

  .back-home {
    gap: 5px;
    padding: 7px 10px;
    font-size: 11.5px;
  }

  .login-shell {
    border-radius: 24px;
  }

  .welcome-panel {
    gap: 0;
    padding: 24px 22px 23px;
  }

  .welcome-kicker {
    font-size: 9px;
    letter-spacing: 0.13em;
  }

  .welcome-panel h1 {
    margin-top: 14px;
    font-size: 1.9rem;
    line-height: 1.32;
  }

  .welcome-top > p:last-child {
    margin-top: 10px;
    font-size: 12.5px;
    line-height: 1.75;
  }

  .form-panel {
    padding: 26px 22px 28px;
  }

  .form-panel h2 {
    font-size: 1.8rem;
  }

  .form-sub {
    margin-bottom: 22px;
    font-size: 12px;
  }

  .login-form {
    gap: 13px;
  }

  .field {
    height: 48px;
  }

  .login-footer {
    margin-top: 14px;
    font-size: 10.5px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .login-shell {
    animation: none;
  }

  .brand-seal {
    animation: none;
  }

  .back-home,
  .field,
  .checkmark,
  .checkmark svg,
  .submit-button {
    transition: none;
  }
}
</style>
