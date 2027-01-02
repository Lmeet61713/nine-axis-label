<!--
  模块：超管账号管理页（/app/accounts · 账号管理 2027-01-02）
  职责：仅 canManageUsers 账号加载 GET /api/auth/users，展示 username/displayName/角色/status/createdAt；提供创建账号（POST /api/auth/users，可随机生成初始密码并默认掩码）、停用/启用与弹窗重置密码（PATCH /api/auth/users/:userId）；处理加载/空/错误/提交中状态并显示后端 message；成功后清空敏感输入并给出提示。
  边界：非 canManageUsers 显示拒绝态且不请求账号接口；本页不删除账号、不改角色、不强制首次改密；密码只提交不显示不留存，随机密码仅写入密码框且不写入日志、审计或成功提示；重置密码不会吊销现有无状态 Cookie，停用后旧 Cookie 立即被接口拒绝、启用后未过期旧 Cookie 可能恢复有效（本轮限制，见页面说明）；路由与导航入口由 lead 在 router/index.ts、components/AppShell.vue 集成，本文件不改它们。
  关联：apps/api/src/routes/auth.ts（GET/POST/PATCH /api/auth/users）、stores/auth.ts、api/http.ts、views/AppProfileView.vue、views/AppAuditView.vue、views/AppPermissionsView.vue；ADR-0026、ADR-0027；README/开发过程记录由 lead 同步。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'

type RoleCode = 'annotator' | 'admin' | 'super_admin'
type UserStatus = 'active' | 'disabled'

interface AccountUser {
  userId: string
  username: string
  displayName: string
  roleCode: RoleCode
  roleName: string
  permissions: Record<string, boolean>
}

interface ManagedUser extends AccountUser {
  status: UserStatus
  createdAt: string
}

interface UsersResponse {
  users: ManagedUser[]
}

interface PatchResponse {
  user: ManagedUser
  sessionsRevoked: boolean
}

interface CreateResponse {
  user: AccountUser
}

const ROLE_OPTIONS: ReadonlyArray<{ value: RoleCode; label: string }> = [
  { value: 'annotator', label: '标注员' },
  { value: 'admin', label: '管理员' },
  { value: 'super_admin', label: '超级管理员' },
]
const RANDOM_PASSWORD_LENGTH = 16
// 去掉易混淆字符（0/O、1/l/I），避免管理员交付初始密码时抄错。
const RANDOM_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'

const auth = useAuthStore()
const canManageUsers = computed(() => auth.user?.permissions.canManageUsers === true)

const users = ref<ManagedUser[]>([])
const loading = ref(false)
const loadError = ref('')

const createForm = reactive<{ username: string; displayName: string; roleCode: RoleCode; password: string }>({
  username: '',
  displayName: '',
  roleCode: 'annotator',
  password: '',
})
const creating = ref(false)
const createError = ref('')
const createSuccess = ref('')
const showCreatePassword = ref(false)

const busyUserId = ref<string | null>(null)
const actionNotice = ref('')
const actionError = ref('')

const resetTarget = ref<ManagedUser | null>(null)
const resetPassword = ref('')
const resetError = ref('')
const resetting = ref(false)
const resetPasswordInput = ref<HTMLInputElement | null>(null)

const activeCount = computed(() => users.value.filter((item) => item.status === 'active').length)
const disabledCount = computed(() => users.value.filter((item) => item.status === 'disabled').length)
const actionsLocked = computed(() => busyUserId.value !== null || resetting.value || resetTarget.value !== null)

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const payload = error.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动。'
  }
  return fallback
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

function roleLabel(user: ManagedUser): string {
  return user.roleName || ROLE_OPTIONS.find((option) => option.value === user.roleCode)?.label || user.roleCode
}

function isSelf(user: ManagedUser): boolean {
  return auth.user?.userId === user.userId
}

function replaceUser(updated: ManagedUser): void {
  const index = users.value.findIndex((item) => item.userId === updated.userId)
  if (index >= 0) users.value[index] = updated
  else users.value.push(updated)
}

async function loadUsers(): Promise<void> {
  if (!canManageUsers.value) return
  loading.value = true
  loadError.value = ''
  actionError.value = ''
  actionNotice.value = ''
  try {
    const response = await http.get<UsersResponse>('/auth/users')
    users.value = response.data.users
  } catch (error: unknown) {
    users.value = []
    loadError.value = errorMessage(error, '账号列表加载失败，请稍后重试。')
  } finally {
    loading.value = false
  }
}

function resetCreateForm(): void {
  if (creating.value) return
  createForm.username = ''
  createForm.displayName = ''
  createForm.roleCode = 'annotator'
  createForm.password = ''
  showCreatePassword.value = false
  createError.value = ''
  createSuccess.value = ''
}

function generatePassword(): void {
  if (creating.value) return
  const randomValues = new Uint32Array(RANDOM_PASSWORD_LENGTH)
  crypto.getRandomValues(randomValues)
  // 随机密码只写入密码框，生成后默认掩码；不 console.log、不写入提示文案或任何持久状态。
  createForm.password = Array.from(randomValues, (value) => RANDOM_PASSWORD_ALPHABET[value % RANDOM_PASSWORD_ALPHABET.length]).join('')
  showCreatePassword.value = false
  createError.value = ''
  createSuccess.value = ''
}

function validateCreateForm(): string {
  const username = createForm.username.trim()
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) return '用户名需为 3–32 位字母、数字或下划线。'
  const displayName = createForm.displayName.trim()
  if (displayName.length < 1) return '请输入显示名。'
  if (displayName.length > 50) return '显示名最多 50 个字符。'
  if (!ROLE_OPTIONS.some((option) => option.value === createForm.roleCode)) return '请选择合法角色。'
  if (createForm.password.length < 6) return '初始密码至少 6 位。'
  if (createForm.password.length > 100) return '初始密码最多 100 位。'
  return ''
}

async function submitCreate(): Promise<void> {
  if (creating.value || !canManageUsers.value) return
  createError.value = ''
  createSuccess.value = ''
  const validation = validateCreateForm()
  if (validation) {
    createError.value = validation
    return
  }
  creating.value = true
  try {
    const response = await http.post<CreateResponse>('/auth/users', {
      username: createForm.username.trim(),
      displayName: createForm.displayName.trim(),
      roleCode: createForm.roleCode,
      password: createForm.password,
    })
    const created = response.data.user
    // 成功后立即清空表单与密码显示状态；提示文案不回显初始密码。
    createForm.username = ''
    createForm.displayName = ''
    createForm.roleCode = 'annotator'
    createForm.password = ''
    showCreatePassword.value = false
    createSuccess.value = '已创建账号「' + created.username + '」（' + created.roleName + '，' + created.roleCode + '）。初始密码不会显示在页面、日志或审计中，请使用你刚才设置的密码交付给对方。'
    await loadUsers()
  } catch (error: unknown) {
    createError.value = errorMessage(error, '创建账号失败，请稍后重试。')
  } finally {
    creating.value = false
  }
}

async function toggleStatus(user: ManagedUser): Promise<void> {
  if (!canManageUsers.value || actionsLocked.value) return
  const nextStatus: UserStatus = user.status === 'active' ? 'disabled' : 'active'
  busyUserId.value = user.userId
  actionError.value = ''
  actionNotice.value = ''
  try {
    const response = await http.patch<PatchResponse>('/auth/users/' + user.userId, { status: nextStatus })
    replaceUser(response.data.user)
    actionNotice.value =
      nextStatus === 'disabled'
        ? '已停用账号「' + user.username + '」；停用期间该账号无法登录，现有登录访问接口也会被拒绝。'
        : '已启用账号「' + user.username + '」；该账号可以重新登录。'
  } catch (error: unknown) {
    actionError.value = errorMessage(error, nextStatus === 'disabled' ? '停用账号失败，请稍后重试。' : '启用账号失败，请稍后重试。')
  } finally {
    busyUserId.value = null
  }
}

function openResetDialog(user: ManagedUser): void {
  if (!canManageUsers.value || actionsLocked.value) return
  resetTarget.value = user
  resetPassword.value = ''
  resetError.value = ''
  actionNotice.value = ''
  actionError.value = ''
  void nextTick(() => resetPasswordInput.value?.focus())
}

function closeResetDialog(): void {
  if (resetting.value) return
  resetTarget.value = null
  resetPassword.value = ''
  resetError.value = ''
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && resetTarget.value) closeResetDialog()
}

async function submitResetPassword(): Promise<void> {
  const target = resetTarget.value
  if (!target || resetting.value || !canManageUsers.value) return
  resetError.value = ''
  if (resetPassword.value.length < 6) {
    resetError.value = '新密码至少需要 6 位。'
    return
  }
  if (resetPassword.value.length > 100) {
    resetError.value = '新密码最多 100 位。'
    return
  }
  resetting.value = true
  try {
    const response = await http.patch<PatchResponse>('/auth/users/' + target.userId, { newPassword: resetPassword.value })
    replaceUser(response.data.user)
    // 提交成功后立即清空输入并关闭弹窗；页面只提示结果，不回显也不保留新密码。
    resetPassword.value = ''
    resetError.value = ''
    resetTarget.value = null
    actionNotice.value = '已重置账号「' + target.username + '」的登录密码；现有登录会话不会立即失效（无状态 Cookie 限制），请提醒对方使用新密码重新登录。'
  } catch (error: unknown) {
    resetError.value = errorMessage(error, '重置密码失败，请稍后重试。')
  } finally {
    resetting.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleDialogKeydown)
  // 无权限时不发任何账号接口请求（拒绝态仅依据本地登录态）。
  if (canManageUsers.value) void loadUsers()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleDialogKeydown)
})
</script>

<template>
  <section class="accounts-page" aria-labelledby="accounts-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />ACCOUNT MANAGEMENT · 账号管理</p>
        <h1 id="accounts-title">账号管理</h1>
        <p class="page-lead">查看全部账号、创建新账号、停用或启用账号，以及为账号重置登录密码。仅具备 <code>canManageUsers</code> 权限的超级管理员可使用；不提供删除账号、修改角色或强制首次改密。</p>
      </div>
      <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
    </div>

    <section v-if="!canManageUsers" class="state-card state-card--denied" role="alert" aria-labelledby="accounts-denied-title">
      <h2 id="accounts-denied-title">当前账号不能管理账号</h2>
      <p>账号管理仅对具备账号创建管理权限（canManageUsers）的超级管理员开放；页面不会请求账号接口，后端接口同样会拒绝未授权访问。</p>
    </section>

    <template v-else>
      <section class="panel create-panel" aria-labelledby="create-account-title">
        <div class="panel-heading">
          <p class="panel-index">CREATE ACCOUNT</p>
          <h2 id="create-account-title">创建账号</h2>
        </div>
        <p class="panel-lead">新账号创建后立即处于启用状态，可把账号和初始密码交给对应成员；角色创建后不在本页修改，用户名不可重复。</p>
        <form class="create-form" novalidate aria-label="创建账号表单" @submit.prevent="submitCreate">
          <div class="form-grid">
            <div class="field-group">
              <label class="field-label" for="account-username">用户名</label>
              <input
                id="account-username"
                aria-describedby="account-username-hint"
                v-model="createForm.username"
                name="username"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="例如：labeler_6"
                maxlength="32"
                :disabled="creating"
                @input="createError = ''; createSuccess = ''"
              />
              <p id="account-username-hint" class="field-hint">3–32 位字母、数字或下划线</p>
            </div>
            <div class="field-group">
              <label class="field-label" for="account-display-name">显示名</label>
              <input
                id="account-display-name"
                aria-describedby="account-display-name-hint"
                v-model="createForm.displayName"
                name="displayName"
                type="text"
                autocomplete="off"
                placeholder="例如：标注员 6"
                maxlength="50"
                :disabled="creating"
                @input="createError = ''; createSuccess = ''"
              />
              <p id="account-display-name-hint" class="field-hint">1–50 个字符</p>
            </div>
            <div class="field-group">
              <label class="field-label" for="account-role">角色</label>
              <select
                id="account-role"
                v-model="createForm.roleCode"
                name="roleCode"
                :disabled="creating"
                @change="createError = ''; createSuccess = ''"
              >
                <option v-for="option in ROLE_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}（{{ option.value }}）</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label" for="account-password">初始密码</label>
              <input
                id="account-password"
                aria-describedby="account-password-hint"
                v-model="createForm.password"
                name="initialPassword"
                :type="showCreatePassword ? 'text' : 'password'"
                autocomplete="new-password"
                placeholder="请输入或随机生成初始密码"
                maxlength="100"
                :disabled="creating"
                @input="createError = ''; createSuccess = ''"
              />
              <p id="account-password-hint" class="field-hint">6–100 位，可点击下方按钮随机生成</p>
            </div>
          </div>
          <div class="password-tools">
            <button type="button" class="ghost-button" :disabled="creating" @click="generatePassword">随机生成密码</button>
            <button
              type="button"
              class="ghost-button"
              :disabled="creating"
              :aria-pressed="showCreatePassword"
              aria-controls="account-password"
              @click="showCreatePassword = !showCreatePassword"
            >
              {{ showCreatePassword ? '隐藏密码' : '显示密码' }}
            </button>
            <span class="hint">随机密码只填入密码框并默认隐藏，不会写入日志、审计或成功提示；提交成功后表单会清空。</span>
          </div>
          <p v-if="createError" class="form-message is-error" role="alert">{{ createError }}</p>
          <p v-if="createSuccess" class="form-message is-success" role="status">{{ createSuccess }}</p>
          <div class="form-actions">
            <button type="submit" class="primary-button" :disabled="creating">{{ creating ? '创建中…' : '创建账号' }}</button>
            <button type="button" class="ghost-button" :disabled="creating" @click="resetCreateForm">清空表单</button>
            <span class="hint">初始密码不会在页面、日志或审计中显示；创建后可在下方列表停用/启用或重置密码。</span>
          </div>
        </form>
      </section>

      <section class="table-card" aria-labelledby="account-list-title" :aria-busy="loading">
        <header class="list-heading">
          <div>
            <p class="panel-index">ACCOUNT LIST</p>
            <h2 id="account-list-title">账号列表</h2>
          </div>
          <div class="list-heading-actions">
            <p class="result-count" role="status">共 {{ users.length }} 个账号 · 启用中 {{ activeCount }} · 已停用 {{ disabledCount }}</p>
            <button type="button" class="ghost-button" :disabled="loading" @click="loadUsers">{{ loading ? '刷新中…' : '刷新' }}</button>
          </div>
        </header>

        <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
        <p v-if="actionNotice" class="success" role="status">{{ actionNotice }}</p>

        <div v-if="loading && users.length === 0" class="state-line" role="status">正在读取账号列表…</div>
        <div v-else-if="loadError" class="list-error" role="alert">
          <span>{{ loadError }}</span>
          <button type="button" class="ghost-button" :disabled="loading" @click="loadUsers">重新加载</button>
        </div>
        <div v-else-if="users.length === 0" class="state-line">还没有账号记录，可以在上方创建第一个账号。</div>
        <div v-else class="table-scroll">
          <table class="accounts-table">
            <caption class="sr-only">账号列表：显示名、登录账号、角色、状态、创建时间与操作</caption>
            <thead>
              <tr>
                <th scope="col">显示名</th>
                <th scope="col">登录账号</th>
                <th scope="col">角色</th>
                <th scope="col">状态</th>
                <th scope="col">创建时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="user in users" :key="user.userId" :class="{ 'is-self': isSelf(user) }">
                <td>
                  <span class="cell-name">{{ user.displayName }}</span>
                  <span v-if="isSelf(user)" class="self-tag">当前登录</span>
                </td>
                <th scope="row" class="cell-username">{{ user.username }}</th>
                <td>
                  {{ roleLabel(user) }}
                  <span class="subline mono">{{ user.roleCode }}</span>
                </td>
                <td>
                  <span class="status-pill" :class="user.status === 'active' ? 'is-active' : 'is-disabled'">
                    {{ user.status === 'active' ? '启用中' : '已停用' }}
                  </span>
                </td>
                <td class="cell-time">{{ formatTime(user.createdAt) }}</td>
                <td class="cell-actions">
                  <button
                    type="button"
                    class="row-button"
                    :class="user.status === 'active' ? 'row-button--warn' : 'row-button--primary'"
                    :disabled="actionsLocked"
                    :title="(user.status === 'active' ? '停用' : '启用') + '账号 ' + user.username"
                    @click="toggleStatus(user)"
                  >
                    {{ busyUserId === user.userId ? '处理中…' : user.status === 'active' ? '停用' : '启用' }}
                  </button>
                  <button
                    type="button"
                    class="row-button"
                    :disabled="actionsLocked"
                    :title="'重置账号 ' + user.username + ' 的密码'"
                    @click="openResetDialog(user)"
                  >
                    重置密码
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="account-note" aria-label="账号管理说明">
        <span class="note-mark" aria-hidden="true">i</span>
        <div>
          <p>停用账号后，对方无法登录，现有登录访问接口也会立即被拒绝；再次启用后，未过期的旧 Cookie 可能会恢复有效。重置密码只更新密码哈希，不会让已登录的会话立即失效，也不强制下次登录改密。</p>
          <p>本页不提供删除账号、修改角色或强制首次改密；删除仅由本人在个人主页执行。所有创建、停用/启用与重置密码操作都会写入共享审计，且不记录密码或哈希。</p>
        </div>
      </section>

      <div class="page-foot">
        <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
        <RouterLink to="/app" class="back-link">返回内部首页</RouterLink>
      </div>

      <div v-if="resetTarget" class="dialog-backdrop" @click.self="closeResetDialog">
        <div class="reset-dialog" role="dialog" aria-modal="true" aria-labelledby="reset-password-title" aria-describedby="reset-password-desc">
          <p class="panel-index">RESET PASSWORD</p>
          <h2 id="reset-password-title">重置登录密码</h2>
          <p id="reset-password-desc" class="dialog-lead">
            为账号 <strong>{{ resetTarget.displayName }}</strong>（<span class="mono">{{ resetTarget.username }}</span>）设置新密码。至少 6 位、最多 100 位；提交成功后输入框会立即清空并关闭弹窗。
          </p>
          <form class="reset-form" novalidate aria-label="重置密码表单" @submit.prevent="submitResetPassword">
            <label class="field-group" for="reset-new-password">
              <span>新密码</span>
              <input
                id="reset-new-password"
                ref="resetPasswordInput"
                v-model="resetPassword"
                name="newPassword"
                type="password"
                autocomplete="new-password"
                placeholder="请输入至少 6 位新密码"
                maxlength="100"
                :disabled="resetting"
                @input="resetError = ''"
              />
            </label>
            <p v-if="resetError" class="form-message is-error" role="alert">{{ resetError }}</p>
            <p class="hint reset-hint">重置密码只更新密码哈希；该账号已登录的会话不会立即失效，也不会被强制要求下次登录改密。</p>
            <div class="dialog-actions">
              <button type="submit" class="primary-button" :disabled="resetting">{{ resetting ? '重置中…' : '确认重置' }}</button>
              <button type="button" class="ghost-button" :disabled="resetting" @click="closeResetDialog">取消</button>
            </div>
          </form>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.accounts-page {
  --ink: #20322b;
  --ink-soft: #586c62;
  --line: rgba(70, 104, 91, 0.14);
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
  padding: 34px 0 80px;
  color: var(--ink);
  font-family: var(--sans);
}
.page-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 22px; }
.eyebrow { display: flex; align-items: center; gap: 8px; margin: 0 0 9px; color: #72877b; font-family: var(--mono); font-size: 10px; font-weight: 600; letter-spacing: 0.13em; }
.eyebrow-dot { width: 6px; height: 6px; border-radius: 50%; background: #c59a5b; box-shadow: 0 0 0 3px rgba(197, 154, 91, 0.14); }
h1, h2, h3 { margin: 0; font-family: var(--serif); font-weight: 700; }
h1 { font-size: clamp(2rem, 4vw, 2.8rem); letter-spacing: 0.015em; line-height: 1.25; }
.page-lead { max-width: 860px; margin: 9px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
.page-lead code { padding: 1px 5px; border-radius: 5px; background: rgba(126, 189, 164, 0.13); font-family: var(--mono); font-size: 11px; color: #365f4c; }
.back-link { flex: none; color: #3e725e; font-size: 12.5px; text-decoration: none; border-bottom: 1px solid transparent; padding-bottom: 2px; }
.back-link:hover { border-color: currentColor; }
.state-card { padding: 26px 28px; border: 1px solid var(--line); border-radius: 18px; background: rgba(255, 254, 249, 0.82); }
.state-card--denied { border-color: rgba(197, 154, 91, 0.35); background: #fffaf0; }
.state-card h2 { font-size: 22px; }
.state-card p { margin: 9px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
.panel, .table-card { border: 1px solid var(--line); border-radius: 18px; background: rgba(255, 254, 249, 0.86); box-shadow: 0 12px 30px rgba(39, 75, 59, 0.05); }
.create-panel { margin-bottom: 18px; padding: 22px 24px 20px; background: radial-gradient(circle at 94% 4%, rgba(190, 227, 208, 0.34), transparent 38%), rgba(255, 254, 249, 0.9); }
.panel-heading { margin-bottom: 10px; }
.panel-index { margin: 0 0 5px; color: #899b90; font-family: var(--mono); font-size: 9px; font-weight: 600; letter-spacing: 0.12em; }
.panel-heading h2 { font-size: 22px; line-height: 1.35; }
.panel-lead { margin: 0 0 14px; color: var(--ink-soft); font-size: 12.5px; line-height: 1.8; }
.create-form { display: grid; gap: 12px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.field-group { display: grid; align-content: start; gap: 6px; color: #4e6659; font-size: 11.5px; }
.field-label { color: #4e6659; font-size: 11.5px; }
.field-hint { margin: 0; color: #8a9b91; font-family: var(--mono); font-size: 10px; font-style: normal; font-weight: 400; line-height: 1.5; }
.field-group input, .field-group select { width: 100%; min-height: 38px; padding: 8px 11px; border: 1px solid rgba(70, 104, 91, 0.23); border-radius: 9px; background: #fffefa; color: var(--ink); font: inherit; font-size: 13px; outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.field-group select { cursor: pointer; }
.field-group input::placeholder { color: #acb8b0; }
.field-group input:focus, .field-group select:focus { border-color: #57937a; box-shadow: 0 0 0 3px rgba(126, 189, 164, 0.17); }
.field-group input:disabled, .field-group select:disabled { opacity: 0.65; }
.password-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.hint { color: #84968b; font-size: 10.5px; line-height: 1.6; }
.primary-button, .ghost-button { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 7px 15px; border: 1px solid transparent; border-radius: 999px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
.primary-button { border-color: #244d3d; background: #244d3d; color: #fff7e6; }
.primary-button:hover:not(:disabled) { background: #1c3f32; }
.ghost-button { border-color: rgba(70, 104, 91, 0.24); background: rgba(255, 255, 255, 0.7); color: #315345; }
.ghost-button:hover:not(:disabled) { border-color: #46685b; background: #ffffff; }
.primary-button:disabled, .ghost-button:disabled { cursor: wait; opacity: 0.6; }
.form-message { margin: 0; padding: 8px 10px; border-radius: 8px; font-size: 11.5px; line-height: 1.6; }
.form-message.is-error { border: 1px solid rgba(177, 85, 65, 0.22); background: rgba(255, 237, 229, 0.72); color: #9a4434; }
.form-message.is-success { border: 1px solid rgba(61, 132, 101, 0.24); background: rgba(231, 244, 235, 0.85); color: #2f6d55; }
.form-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.table-card { overflow: hidden; }
.list-heading { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 18px 20px 14px; }
.list-heading h2 { font-size: 22px; line-height: 1.35; }
.list-heading-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.result-count { margin: 0; color: #667b6f; font-size: 12px; }
.error, .success { margin: 0 20px 12px; padding: 10px 13px; border-radius: 11px; font-size: 12px; line-height: 1.7; }
.error { border: 1px solid rgba(190, 92, 74, 0.3); background: #fff7f4; color: #a04b3c; }
.success { border: 1px solid rgba(61, 132, 101, 0.26); background: rgba(235, 247, 238, 0.9); color: #2f6d55; }
.state-line { padding: 26px 20px; color: #72877b; font-size: 13px; text-align: center; }
.list-error { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 0 20px 16px; padding: 12px 14px; border: 1px solid rgba(190, 92, 74, 0.3); border-radius: 11px; background: #fff7f4; color: #a04b3c; font-size: 12px; line-height: 1.7; }
.list-error .ghost-button { margin-left: auto; min-height: 32px; padding: 5px 12px; font-size: 11.5px; }
.table-scroll { overflow-x: auto; border-top: 1px solid var(--line); }
.accounts-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.accounts-table th { padding: 11px 14px; color: #71867b; font-weight: 500; text-align: left; white-space: nowrap; border-bottom: 1px solid var(--line); background: rgba(247, 251, 245, 0.5); }
.accounts-table td, .accounts-table tbody th { padding: 12px 14px; border-bottom: 1px solid rgba(70, 104, 91, 0.09); vertical-align: middle; line-height: 1.5; }
.accounts-table tbody th { font-weight: 400; text-align: left; }
.accounts-table tbody tr:last-child td, .accounts-table tbody tr:last-child th { border-bottom: 0; }
.accounts-table tbody tr:hover { background: rgba(126, 189, 164, 0.07); }
.accounts-table tbody tr.is-self { background: rgba(197, 154, 91, 0.06); }
.cell-name { font-weight: 600; color: #2a473a; }
.self-tag { display: inline-flex; margin-left: 6px; padding: 2px 7px; border-radius: 999px; background: rgba(197, 154, 91, 0.16); color: #876637; font-size: 10px; white-space: nowrap; }
.cell-username { font-family: var(--mono); font-size: 11.5px; color: #3d5a4c; overflow-wrap: anywhere; }
.subline { display: block; margin-top: 2px; color: #8b9b91; font-size: 10.5px; font-weight: 400; }
.mono { font-family: var(--mono); }
.status-pill { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 600; white-space: nowrap; }
.status-pill.is-active { background: rgba(213, 239, 222, 0.9); color: #2f6d55; }
.status-pill.is-disabled { background: rgba(238, 231, 217, 0.9); color: #8b6f45; }
.cell-time { white-space: nowrap; color: #5c7366; font-variant-numeric: tabular-nums; }
.cell-actions { white-space: nowrap; }
.cell-actions .row-button + .row-button { margin-left: 6px; }
.row-button { padding: 5px 11px; border: 1px solid rgba(70, 104, 91, 0.24); border-radius: 999px; background: rgba(255, 255, 255, 0.7); color: #315345; font: inherit; font-size: 11.5px; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
.row-button:hover:not(:disabled) { border-color: #46685b; background: #ffffff; }
.row-button--warn { border-color: rgba(177, 85, 65, 0.26); color: #9b4938; }
.row-button--warn:hover:not(:disabled) { border-color: #a54b3a; background: rgba(255, 245, 238, 0.9); }
.row-button--primary { border-color: rgba(61, 132, 101, 0.36); background: rgba(126, 189, 164, 0.14); color: #2d5c49; }
.row-button--primary:hover:not(:disabled) { border-color: #3e7560; background: rgba(126, 189, 164, 0.22); }
.row-button:disabled { cursor: wait; opacity: 0.55; }
.primary-button:focus-visible, .ghost-button:focus-visible, .row-button:focus-visible, .field-group input:focus-visible, .field-group select:focus-visible, .back-link:focus-visible { outline: 2px solid #4f9378; outline-offset: 2px; }
.account-note { display: flex; align-items: flex-start; gap: 11px; margin-top: 20px; padding: 15px 18px; border: 1px dashed rgba(70, 104, 91, 0.22); border-radius: 13px; background: rgba(247, 251, 245, 0.7); }
.note-mark { display: grid; flex: none; place-items: center; width: 19px; height: 19px; border-radius: 50%; background: rgba(197, 154, 91, 0.16); color: #967344; font-family: var(--serif); font-size: 12px; font-weight: 700; }
.account-note p { margin: 0; color: #667c6e; font-size: 12px; line-height: 1.8; }
.account-note p + p { margin-top: 4px; }
.page-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 22px; margin-top: 22px; }
.dialog-backdrop { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: 24px; background: rgba(18, 39, 31, 0.46); backdrop-filter: blur(4px); }
.reset-dialog { width: min(460px, 100%); padding: 24px 26px; border: 1px solid rgba(70, 104, 91, 0.16); border-radius: 18px; background: #fffef8; box-shadow: 0 24px 64px rgba(18, 39, 31, 0.25); }
.reset-dialog .panel-index { margin-bottom: 7px; }
.reset-dialog h2 { font-size: 23px; line-height: 1.35; }
.dialog-lead { margin: 9px 0 14px; color: #647b6e; font-size: 12.5px; line-height: 1.8; }
.dialog-lead strong { color: #2c5b48; }
.dialog-lead .mono { font-size: 11px; color: #516d5e; }
.reset-form { display: grid; gap: 11px; }
.reset-hint { margin-top: 1px; }
.dialog-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@media (max-width: 820px) {
  .accounts-page { width: min(100% - 28px, 1180px); padding-top: 24px; }
  .page-heading { align-items: flex-start; flex-direction: column; gap: 8px; }
  .form-grid { grid-template-columns: 1fr; }
  .list-heading { align-items: flex-start; flex-direction: column; }
}
@media (max-width: 620px) {
  .accounts-page { width: min(100% - 32px, 1180px); padding-top: 24px; }
  .create-panel { padding: 18px 16px; }
  .list-heading { padding: 16px 14px 12px; }
  .error, .success, .list-error { margin-left: 14px; margin-right: 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .primary-button, .ghost-button, .row-button, .field-group input, .field-group select { transition: none; }
}
</style>
