<!--
  模块：个人主页（/app/profile，个人主页第一版 + 数据资产面板 2026-12-31）
  职责：展示当前用户账号信息；默认面板用月度标注折线图展示本月每天标注标签数；左侧设置栏按需打开修改密码、数据资产（超管可见双圆盘，非超管显示暂无权限）、隐私说明与注销账号，并链接权限总览；退出登录与注销均需二级确认。
  边界：只读取当前登录用户的 user/role 数据；数据资产接口仅超管调用 /data-assets，非超管只显示锁定提示不发请求；密码只提交不显示；权限位只读（管理入口在权限总览）；注销按开发期规则删除本人账号、结果与计数；不含头像上传；活动数据来自只读接口 /api/auth/me/activity。
  关联：stores/auth.ts、profilePermissions.ts、profileActivity.ts、dataAssets.ts、components/ProfileActivityChart.vue、components/DataAssetDonut.vue、components/AppShell.vue、views/AppPermissionsView.vue、apps/api/src/routes/auth.ts、apps/api/src/routes/data-assets.ts。
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { http } from '../api/http'
import ProfileActivityChart from '../components/ProfileActivityChart.vue'
import DataAssetDonut from '../components/DataAssetDonut.vue'
import { PROFILE_PERMISSIONS } from '../profilePermissions'
import type { ProfileActivity } from '../profileActivity'
import type { DataAssetsResponse } from '../dataAssets'
import { useAuthStore } from '../stores/auth'

type SettingsPanel = 'overview' | 'assets' | 'password' | 'privacy' | 'danger'

const router = useRouter()
const auth = useAuthStore()
const user = computed(() => auth.user)
const avatarText = computed(() => (user.value?.displayName || user.value?.username || '宠').trim().slice(0, 1) || '宠')
const allowedCount = computed(() => PROFILE_PERMISSIONS.filter((item) => user.value?.permissions[item.key]).length)
const isSuperAdmin = computed(() => user.value?.roleCode === 'super_admin')

const activePanel = ref<SettingsPanel>('overview')
const passwordForm = reactive({ current: '', next: '', confirm: '' })
const passwordError = ref('')
const changingPassword = ref(false)
const loggingOut = ref(false)
const logoutConfirmOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')
const activity = ref<ProfileActivity | null>(null)
const activityLoading = ref(true)
const activityError = ref('')
const assets = ref<DataAssetsResponse | null>(null)
const assetsLoading = ref(false)
const assetsError = ref('')
const assetsLoaded = ref(false)

const poseAssetSegments = computed(() =>
  (assets.value?.pose.segments ?? []).map((segment) => ({
    label: `${segment.segmentSeconds} 秒段`,
    value: segment.count,
    percent: segment.percent,
  })),
)
const audioAssetSegments = computed(() =>
  (assets.value?.audio.segments ?? []).map((segment) => ({
    label: `${segment.segmentSeconds} 秒段`,
    value: segment.count,
    percent: segment.percent,
  })),
)

async function loadAssets(): Promise<void> {
  if (!isSuperAdmin.value) return
  assetsLoading.value = true
  assetsError.value = ''
  try {
    const response = await http.get<DataAssetsResponse>('/data-assets')
    assets.value = response.data
    assetsLoaded.value = true
  } catch {
    assetsError.value = '数据资产暂时没有加载出来，请稍后重试。'
  } finally {
    assetsLoading.value = false
  }
}

function openPanel(panel: SettingsPanel): void {
  activePanel.value = panel
  passwordError.value = ''
  deleteError.value = ''
  if (panel === 'assets' && isSuperAdmin.value && !assetsLoaded.value && !assetsLoading.value) {
    void loadAssets()
  }
}

async function loadActivity(): Promise<void> {
  activityLoading.value = true
  activityError.value = ''
  try {
    const response = await http.get<ProfileActivity>('/auth/me/activity')
    activity.value = response.data
  } catch {
    activityError.value = '本月标注数据暂时没有加载出来，请稍后重试。'
  } finally {
    activityLoading.value = false
  }
}

onMounted(() => {
  void loadActivity()
  window.addEventListener('keydown', handleDialogKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleDialogKeydown)
})

async function submitPassword(): Promise<void> {
  if (changingPassword.value) return
  passwordError.value = ''
  if (!passwordForm.current) {
    passwordError.value = '请输入当前密码。'
    return
  }
  if (passwordForm.next.length < 6) {
    passwordError.value = '新密码至少需要 6 位。'
    return
  }
  if (passwordForm.next !== passwordForm.confirm) {
    passwordError.value = '两次输入的新密码不一致。'
    return
  }
  if (passwordForm.next === passwordForm.current) {
    passwordError.value = '新密码不能与当前密码相同。'
    return
  }
  changingPassword.value = true
  const result = await auth.changePassword(passwordForm.current, passwordForm.next)
  changingPassword.value = false
  if (!result.ok) {
    passwordError.value = result.message
    return
  }
  passwordForm.current = ''
  passwordForm.next = ''
  passwordForm.confirm = ''
  await router.replace({ name: 'login', query: { reason: 'password-changed' } })
}

function requestLogout(): void {
  if (loggingOut.value) return
  logoutConfirmOpen.value = true
}

function cancelLogout(): void {
  if (loggingOut.value) return
  logoutConfirmOpen.value = false
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && logoutConfirmOpen.value) cancelLogout()
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    await auth.logout()
    logoutConfirmOpen.value = false
    await router.replace({ name: 'login' })
  } finally {
    loggingOut.value = false
  }
}

async function confirmDelete(): Promise<void> {
  if (deleting.value) return
  deleting.value = true
  deleteError.value = ''
  const result = await auth.deleteAccount()
  deleting.value = false
  if (!result.ok) {
    deleteError.value = result.message
    return
  }
  await router.replace({ name: 'login', query: { reason: 'account-deleted' } })
}

function closePanel(): void {
  if (deleting.value) return
  activePanel.value = 'overview'
  deleteError.value = ''
}
</script>

<template>
  <section class="profile-page" aria-labelledby="profile-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />ACCOUNT CENTER · 个人主页</p>
        <h1 id="profile-title">我的账号</h1>
        <p class="page-lead">在这里查看账号信息、维护登录密码，以及管理当前的登录会话。</p>
      </div>
      <RouterLink to="/app" class="back-link">← 返回内部首页</RouterLink>
    </div>

    <article class="identity-card" aria-label="账号信息">
      <div class="identity-avatar" aria-hidden="true">{{ avatarText }}</div>
      <div class="identity-info">
        <p class="identity-kicker">MY ACCOUNT</p>
        <h2>{{ user?.displayName ?? '已登录用户' }}</h2>
        <p class="identity-role">
          <span class="role-pill">{{ user?.roleName ?? '内部成员' }}</span>
          <code>{{ user?.roleCode ?? '—' }}</code>
        </p>
        <dl class="identity-facts">
          <div>
            <dt>登录账号</dt>
            <dd>{{ user?.username ?? '—' }}</dd>
          </div>
          <div>
            <dt>用户 ID</dt>
            <dd class="mono">{{ user?.userId ?? '—' }}</dd>
          </div>
        </dl>
      </div>
    </article>

    <div class="profile-workspace">
      <aside class="profile-sidebar" aria-label="账号设置">
        <div class="sidebar-heading">
          <p class="panel-index">ACCOUNT SETTINGS</p>
          <h2>账号设置</h2>
        </div>
        <nav class="settings-nav" aria-label="账号设置菜单">
          <button
            class="settings-item"
            :class="{ 'is-active': activePanel === 'overview' }"
            type="button"
            :aria-pressed="activePanel === 'overview'"
            @click="openPanel('overview')"
          >
            <span>账号概览</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>
          <button
            class="settings-item"
            :class="{ 'is-active': activePanel === 'password' }"
            type="button"
            :aria-pressed="activePanel === 'password'"
            @click="openPanel('password')"
          >
            <span>修改密码</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>
          <RouterLink to="/app/profile/permissions" class="settings-item">
            <span>我的权限</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </RouterLink>
          <button
            class="settings-item"
            :class="{ 'is-active': activePanel === 'assets' }"
            type="button"
            :aria-pressed="activePanel === 'assets'"
            @click="openPanel('assets')"
          >
            <span>数据资产</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>
          <button
            class="settings-item"
            :class="{ 'is-active': activePanel === 'privacy' }"
            type="button"
            :aria-pressed="activePanel === 'privacy'"
            @click="openPanel('privacy')"
          >
            <span>隐私政策</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>

          <span class="settings-divider" aria-hidden="true" />

          <button class="settings-item settings-item--action" type="button" :disabled="loggingOut" @click="requestLogout">
            <span>{{ loggingOut ? '退出中…' : '退出登录' }}</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>
          <button
            class="settings-item settings-item--danger"
            :class="{ 'is-active': activePanel === 'danger' }"
            type="button"
            :aria-pressed="activePanel === 'danger'"
            @click="openPanel('danger')"
          >
            <span>注销账号</span>
            <span class="item-arrow" aria-hidden="true">→</span>
          </button>
        </nav>
        <p class="sidebar-note">账号设置按需展开。权限来自当前角色，不能在个人主页修改。</p>
      </aside>

      <div class="profile-content">
        <section v-if="activePanel === 'password'" class="panel password-panel" aria-labelledby="password-title">
          <div class="panel-heading">
            <p class="panel-index">01 · 登录安全</p>
            <h2 id="password-title">修改密码</h2>
          </div>
          <p class="panel-lead">更新当前账号的登录密码；修改成功后需要重新登录。</p>
          <form class="password-form" novalidate @submit.prevent="submitPassword">
            <label class="field-group" for="profile-current-password">
              <span>当前密码</span>
              <input
                id="profile-current-password"
                v-model="passwordForm.current"
                name="current-password"
                type="password"
                autocomplete="current-password"
                placeholder="请输入当前密码"
                :disabled="changingPassword"
                @input="passwordError = ''"
              />
            </label>
            <label class="field-group" for="profile-new-password">
              <span>新密码</span>
              <input
                id="profile-new-password"
                v-model="passwordForm.next"
                name="new-password"
                type="password"
                autocomplete="new-password"
                placeholder="至少 6 位"
                :disabled="changingPassword"
                @input="passwordError = ''"
              />
            </label>
            <label class="field-group" for="profile-confirm-password">
              <span>确认新密码</span>
              <input
                id="profile-confirm-password"
                v-model="passwordForm.confirm"
                name="confirm-password"
                type="password"
                autocomplete="new-password"
                placeholder="再输入一次新密码"
                :disabled="changingPassword"
                @input="passwordError = ''"
              />
            </label>
            <p v-if="passwordError" class="form-message is-error" role="alert">{{ passwordError }}</p>
            <div class="form-actions">
              <button class="button button--primary" type="submit" :disabled="changingPassword">
                {{ changingPassword ? '保存中…' : '修改密码' }}
              </button>
              <span class="hint">修改成功后需用新密码重新登录。</span>
            </div>
          </form>
        </section>

        <section v-else-if="activePanel === 'assets'" class="panel assets-panel" aria-labelledby="assets-title">
          <div class="panel-heading">
            <p class="panel-index">DATA ASSETS · 数据资产</p>
            <h2 id="assets-title">数据资产</h2>
          </div>
          <template v-if="!isSuperAdmin">
            <p class="panel-lead">数据资产用于查看切分出的姿态与音频数据统计（仓库），当前为二级权限，仅超级管理员可查看。</p>
            <div class="assets-locked" role="status">
              <span class="assets-locked-mark" aria-hidden="true">!</span>
              <div>
                <p class="assets-locked-title">暂无权限</p>
                <p>当前账号无法打开数据资产，请联系超级管理员。</p>
              </div>
            </div>
          </template>
          <template v-else>
            <p class="panel-lead">统计已切分入库的数据资产：姿态数据按窗口秒数展示数量与占比，音频数据暂未接入。</p>
            <div v-if="assetsLoading" class="chart-state" role="status">正在统计数据资产…</div>
            <div v-else-if="assetsError" class="chart-state chart-state--error" role="alert">
              <span>{{ assetsError }}</span>
              <button class="button button--secondary" type="button" @click="loadAssets">重新加载</button>
            </div>
            <div v-else-if="assets" class="assets-grid">
              <DataAssetDonut
                title="姿态数据"
                subtitle="按切分窗长统计的窗口数量与占比"
                :total="assets.pose.total"
                :segments="poseAssetSegments"
                empty-text="还没有切分出的姿态数据，请先到数据导入与切分完成一次执行。"
              />
              <DataAssetDonut
                title="音频数据"
                subtitle="音频标注与音频切分尚未接入"
                :total="assets.audio.total"
                :segments="audioAssetSegments"
                empty-text="暂无音频数据，音频圆盘将在后续接入。"
              />
            </div>
          </template>
        </section>

        <section v-else-if="activePanel === 'privacy'" class="panel privacy-panel" aria-labelledby="privacy-title">
          <div class="panel-heading">
            <p class="panel-index">02 · 数据说明</p>
            <h2 id="privacy-title">隐私政策</h2>
            <span class="soft-tag">开发阶段说明</span>
          </div>
          <p class="privacy-text">
            本项目目前是本地开发系统。为了完成登录和标注工作，系统会在本机数据库中保存你的登录账号、显示名、角色与权限、使用 scrypt 哈希后的密码（不保存明文）、浏览器中的签名登录 Cookie，以及你的标注结果和标注计数。
          </p>
          <p class="privacy-text">
            这些数据只用于本地身份识别、权限控制和标注流程，不接入第三方统计、广告或数据共享。开发阶段注销账号会直接删除账号、标注结果和计数；正式上线前会补充完整隐私政策。
          </p>
        </section>

        <section v-else-if="activePanel === 'danger'" class="panel danger-panel" aria-labelledby="delete-title">
          <div class="panel-heading">
            <p class="panel-index">03 · 账号注销</p>
            <h2 id="delete-title">注销账号</h2>
          </div>
          <p class="panel-lead">
            开发阶段将直接删除账号、本人的全部标注结果与计数；data 素材保留，已有标注回到未标注状态。操作不可恢复。
          </p>
          <div class="delete-confirm" role="alertdialog" aria-labelledby="delete-confirm-title">
            <div>
              <h3 id="delete-confirm-title">确认注销当前账号？</h3>
              <p>该操作会删除你的账号、标注结果和计数，无法撤销。开发阶段没有保留历史记录的副本。</p>
            </div>
            <div class="delete-actions">
              <button class="button button--danger" type="button" :disabled="deleting" @click="confirmDelete">
                {{ deleting ? '注销中…' : '确认注销' }}
              </button>
              <button class="button button--secondary" type="button" :disabled="deleting" @click="closePanel">取消</button>
            </div>
            <p v-if="deleteError" class="form-message is-error" role="alert">{{ deleteError }}</p>
          </div>
        </section>

        <section v-else class="panel overview-panel" aria-labelledby="activity-title">
          <div class="panel-heading">
            <p class="panel-index">ACCOUNT ACTIVITY · 账号动态</p>
            <h2 id="activity-title">本月标注活跃度</h2>
          </div>
          <p class="panel-lead">按天统计你本月已经完成的标注标签数量，折线越高的那一天标得越多。</p>
          <div v-if="activityLoading" class="chart-state" role="status">正在生成本月折线…</div>
          <div v-else-if="activityError" class="chart-state chart-state--error" role="alert">
            <span>{{ activityError }}</span>
            <button class="button button--secondary" type="button" @click="loadActivity">重新加载</button>
          </div>
          <ProfileActivityChart v-else-if="activity" :activity="activity" />
        </section>
      </div>
    </div>

    <div v-if="logoutConfirmOpen" class="confirm-backdrop" @click.self="cancelLogout">
      <div class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="logout-confirm-title">
        <p class="panel-index">SIGN OUT</p>
        <h2 id="logout-confirm-title">确认退出登录？</h2>
        <p>退出后需要重新输入账号和密码。</p>
        <div class="delete-actions">
          <button class="button button--primary" type="button" :disabled="loggingOut" @click="handleLogout">
            {{ loggingOut ? '退出中…' : '确认退出' }}
          </button>
          <button class="button button--secondary" type="button" :disabled="loggingOut" @click="cancelLogout">取消</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.profile-page {
  --ink: #20322b;
  --ink-soft: #586c62;
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', '宋体', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  width: min(1040px, calc(100% - 48px));
  margin: 0 auto;
  padding: 38px 0 72px;
  color: var(--ink);
}

.page-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 22px;
}

.eyebrow,
.panel-index,
.identity-kicker {
  margin: 0;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.13em;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c59a5b;
  box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14);
}

h1,
h2,
h3 {
  margin: 0;
  font-family: var(--serif);
  font-weight: 700;
}

h1 {
  font-size: clamp(2rem, 4vw, 2.9rem);
  line-height: 1.25;
  letter-spacing: 0.015em;
}

.page-lead {
  margin: 9px 0 0;
  color: var(--ink-soft);
  font-size: 13.5px;
  line-height: 1.8;
}

.back-link {
  flex: none;
  color: #3e725e;
  font-size: 12.5px;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  padding-bottom: 2px;
}

.back-link:hover {
  border-color: currentColor;
}

.identity-card {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 28px 30px;
  border: 1px solid rgba(70, 104, 91, 0.15);
  border-radius: 22px;
  background:
    radial-gradient(circle at 96% 5%, rgba(185, 224, 205, 0.64), transparent 31%),
    linear-gradient(135deg, #fffef9 0%, #f8fbf4 100%);
  box-shadow: 0 16px 40px rgba(39, 75, 59, 0.08);
}

.identity-avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 112px;
  height: 112px;
  border-radius: 50%;
  background: linear-gradient(140deg, #1e4738, #3d715c);
  color: #f6e7c4;
  font-family: var(--serif);
  font-size: 50px;
  font-weight: 700;
  box-shadow: inset 0 0 0 4px rgba(255, 255, 255, 0.16), 0 10px 24px rgba(30, 71, 56, 0.18);
}

.identity-info {
  min-width: 0;
}

.identity-kicker {
  margin-bottom: 5px;
}

.identity-info h2 {
  font-size: clamp(1.6rem, 3.1vw, 2.15rem);
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.identity-role {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin: 8px 0 0;
}

.role-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid rgba(61, 113, 92, 0.2);
  border-radius: 999px;
  background: rgba(126, 189, 164, 0.15);
  color: #2d5c49;
  font-size: 11.5px;
  font-weight: 600;
}

.identity-role code {
  color: #8a9990;
  font-family: var(--mono);
  font-size: 10px;
}

.identity-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 11px 34px;
  margin: 17px 0 0;
}

.identity-facts > div {
  min-width: 0;
}

.identity-facts dt {
  margin-bottom: 3px;
  color: #819288;
  font-size: 10.5px;
}

.identity-facts dd {
  margin: 0;
  color: #304c40;
  font-size: 12.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.identity-facts dd.mono {
  max-width: 320px;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: 0.01em;
}

.profile-workspace {
  display: grid;
  grid-template-columns: 228px minmax(0, 1fr);
  align-items: start;
  gap: 22px;
  margin-top: 22px;
}

.profile-sidebar {
  padding: 21px 16px 16px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.84);
  box-shadow: 0 12px 30px rgba(39, 75, 59, 0.05);
}

.sidebar-heading {
  padding: 0 8px 12px;
}

.sidebar-heading .panel-index {
  margin-bottom: 5px;
}

.sidebar-heading h2 {
  font-size: 20px;
  line-height: 1.35;
}

.settings-nav {
  display: grid;
  gap: 3px;
}

.settings-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 10px 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #466255;
  font-family: var(--sans);
  font-size: 12.5px;
  line-height: 1.4;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.settings-item:hover:not(:disabled) {
  background: rgba(126, 189, 164, 0.14);
  color: #203f32;
}

.settings-item.is-active {
  background: rgba(126, 189, 164, 0.22);
  color: #1f4536;
  font-weight: 600;
}

.settings-item:focus-visible,
.button:focus-visible,
.field-group input:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

.settings-item:disabled {
  cursor: wait;
  opacity: 0.6;
}

.item-arrow {
  color: #91a59a;
  font-family: var(--mono);
  font-size: 12px;
}

.settings-divider {
  height: 1px;
  margin: 8px 9px;
  background: rgba(70, 104, 91, 0.12);
}

.settings-item--danger {
  color: #9b4938;
}

.settings-item--danger:hover:not(:disabled),
.settings-item--danger.is-active {
  background: rgba(247, 223, 213, 0.55);
  color: #8d3c2d;
}

.sidebar-note {
  margin: 14px 8px 0;
  color: #8a9a90;
  font-size: 10.5px;
  line-height: 1.7;
}

.profile-content {
  min-width: 0;
}

.panel {
  min-height: 264px;
  padding: 24px 26px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 18px;
  background: rgba(255, 254, 249, 0.88);
  box-shadow: 0 12px 30px rgba(39, 75, 59, 0.055);
}

.panel-heading {
  margin-bottom: 15px;
}

.panel-index {
  margin-bottom: 6px;
  color: #899b90;
  font-size: 9px;
}

.panel-heading h2 {
  font-size: 22px;
  line-height: 1.35;
}

.panel-lead {
  margin: 0 0 14px;
  color: var(--ink-soft);
  font-size: 12.5px;
  line-height: 1.8;
}

.password-form {
  display: grid;
  gap: 12px;
}

.field-group {
  display: grid;
  gap: 5px;
  color: #4e6659;
  font-size: 11.5px;
}

.field-group input {
  width: 100%;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid rgba(70, 104, 91, 0.23);
  border-radius: 9px;
  background: #fffefa;
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.field-group input::placeholder {
  color: #acb8b0;
}

.field-group input:focus {
  border-color: #57937a;
  box-shadow: 0 0 0 3px rgba(126, 189, 164, 0.17);
}

.field-group input:disabled {
  opacity: 0.65;
}

.form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 2px;
}

.hint {
  color: #84968b;
  font-size: 10.5px;
  line-height: 1.6;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 7px 16px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-family: var(--sans);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.button:disabled {
  cursor: wait;
  opacity: 0.6;
}

.button--primary {
  background: #244d3d;
  color: #fff7e6;
}

.button--primary:hover:not(:disabled) {
  background: #1c3f32;
}

.button--secondary {
  border-color: rgba(70, 104, 91, 0.24);
  background: rgba(255, 255, 255, 0.7);
  color: #315345;
}

.button--secondary:hover:not(:disabled) {
  border-color: #46685b;
  background: #ffffff;
}

.button--danger {
  background: #a54b3a;
  color: #fff9f1;
}

.button--danger:hover:not(:disabled) {
  background: #8e3e2e;
}

.form-message {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.6;
}

.form-message.is-error {
  border: 1px solid rgba(177, 85, 65, 0.22);
  background: rgba(255, 237, 229, 0.72);
  color: #9a4434;
}

.soft-tag {
  display: inline-flex;
  margin-left: 6px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(197, 154, 91, 0.13);
  color: #977344;
  font-size: 10px;
}

.privacy-text {
  margin: 0 0 7px;
  color: #576e61;
  font-size: 12.5px;
  line-height: 1.9;
}

.privacy-text:last-child {
  margin-bottom: 0;
}

.delete-confirm {
  padding: 16px 18px;
  border: 1px solid rgba(177, 85, 65, 0.22);
  border-radius: 12px;
  background: rgba(255, 245, 238, 0.85);
}

.delete-confirm h3 {
  margin: 0 0 5px;
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  color: #913f30;
}

.delete-confirm p {
  margin: 0;
  color: #8d6258;
  font-size: 11.5px;
  line-height: 1.75;
}

.delete-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 13px;
}

.delete-confirm .form-message {
  margin-top: 12px;
}

.overview-panel {
  background:
    radial-gradient(circle at 92% 4%, rgba(190, 227, 208, 0.38), transparent 33%),
    rgba(255, 254, 249, 0.9);
}

.chart-state {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  min-height: 190px;
  padding: 18px 20px;
  border-radius: 12px;
  background: rgba(240, 247, 241, 0.72);
  color: #779084;
  font-size: 12px;
  line-height: 1.8;
}

.chart-state--error {
  color: #9a4434;
  background: rgba(255, 240, 232, 0.72);
}

.assets-panel {
  background:
    radial-gradient(circle at 94% 2%, rgba(190, 227, 208, 0.3), transparent 36%),
    rgba(255, 254, 249, 0.9);
}

.assets-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-top: 4px;
}

.assets-locked {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-top: 6px;
  padding: 18px 20px;
  border: 1px dashed rgba(177, 85, 65, 0.28);
  border-radius: 14px;
  background: rgba(255, 246, 240, 0.72);
}

.assets-locked-mark {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: rgba(197, 154, 91, 0.18);
  color: #967344;
  font-family: var(--serif);
  font-size: 13px;
  font-weight: 700;
}

.assets-locked-title {
  margin: 0 0 4px;
  color: #8f4636;
  font-size: 13px;
  font-weight: 600;
}

.assets-locked p {
  margin: 0;
  color: #8d6258;
  font-size: 12px;
  line-height: 1.8;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(18, 39, 31, 0.46);
  backdrop-filter: blur(4px);
}

.confirm-dialog {
  width: min(400px, 100%);
  padding: 24px 26px;
  border: 1px solid rgba(70, 104, 91, 0.16);
  border-radius: 18px;
  background: #fffef8;
  box-shadow: 0 24px 64px rgba(18, 39, 31, 0.25);
}

.confirm-dialog .panel-index {
  margin-bottom: 7px;
}

.confirm-dialog h2 {
  font-size: 23px;
  line-height: 1.35;
}

.confirm-dialog p:not(.panel-index) {
  margin: 9px 0 0;
  color: #647b6e;
  font-size: 12.5px;
  line-height: 1.8;
}

@media (max-width: 820px) {
  .profile-workspace {
    grid-template-columns: 1fr;
    gap: 16px;
  }

  .assets-grid {
    grid-template-columns: 1fr;
  }

  .profile-sidebar {
    padding: 16px;
  }

  .settings-nav {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .settings-divider {
    display: none;
  }

  .sidebar-note {
    margin-top: 12px;
  }

  .panel {
    min-height: 0;
  }
}

@media (max-width: 620px) {
  .profile-page {
    width: min(100% - 32px, 1040px);
    padding-top: 26px;
  }

  .page-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }

  .identity-card {
    align-items: flex-start;
    gap: 16px;
    padding: 22px 18px;
  }

  .identity-avatar {
    width: 70px;
    height: 70px;
    font-size: 32px;
  }

  .identity-info h2 {
    font-size: 1.55rem;
  }

  .identity-facts {
    flex-direction: column;
    gap: 10px;
  }

  .identity-facts dd.mono {
    max-width: 100%;
  }

  .panel {
    padding: 20px 18px;
  }

  .settings-nav {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .button,
  .field-group input,
  .settings-item {
    transition: none;
  }
}
</style>
