<!--
  模块：共享审计记录页（/app/audit · 审计扩展 2027-01-02）
  职责：仅超级管理员读取 GET /api/audit-logs，按实体/动作/操作者/日期过滤并分页展示审计条目与旧/新值 JSON；操作者选项来自现有账号列表接口。
  边界：只读，不提供改删；非超管显示拒绝态且不发请求；不展示密码/哈希/凭据（后端写入已白名单化）；不替代应用日志或数据库备份。
  关联：components/AppShell.vue、router/index.ts、stores/auth.ts、apps/api/src/routes/audit-logs.ts；ADR-0026。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import { useAuthStore } from '../stores/auth'

interface AuditActor {
  userId: string
  username: string
  displayName: string
}

interface AuditUserSummary {
  userId: string
  username: string
  displayName: string
}

interface AuditEntry {
  auditId: string
  entityType: string
  entityId: string
  action: string
  oldRow: unknown
  newRow: unknown
  actorUserId: string | null
  actor: AuditActor | null
  dbUser: string
  changedAt: string
}

interface AuditListResponse {
  page: number
  pageSize: number
  total: number
  items: AuditEntry[]
}

const ENTITY_OPTIONS = [
  { value: 'annotation_result', label: '标注结果' },
  { value: 'admin_annotation_result', label: '管理员终判' },
  { value: 'role', label: '角色权限' },
  { value: 'auth', label: '登录 / 改密' },
  { value: 'user', label: '账号' },
  { value: 'split_plan', label: 'CSV 切分计划' },
] as const

const ACTION_OPTIONS = [
  { value: 'INSERT', label: '新增' },
  { value: 'UPDATE', label: '更新' },
  { value: 'DELETE', label: '删除' },
  { value: 'LOGIN_OK', label: '登录成功' },
  { value: 'LOGIN_FAILED', label: '登录失败' },
  { value: 'PASSWORD_CHANGE', label: '修改密码' },
  { value: 'CREATE', label: '创建' },
  { value: 'CONFIRM', label: '确认执行' },
  { value: 'CANCEL', label: '取消' },
] as const

const auth = useAuthStore()
const isSuperAdmin = computed(() => auth.user?.roleCode === 'super_admin')
const loading = ref(false)
const error = ref('')
const rows = ref<AuditEntry[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const selectedAuditId = ref<string | null>(null)
const users = ref<AuditUserSummary[]>([])
const filters = ref({ entityType: '', action: '', actorUserId: '', dateFrom: '', dateTo: '' })
const selected = computed(() => rows.value.find((row) => row.auditId === selectedAuditId.value) ?? null)
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

function errorMessage(cause: unknown, fallback: string): string {
  if (axios.isAxiosError(cause)) {
    const payload = cause.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (!cause.response) return '无法连接后端，请确认 API 服务已启动。'
  }
  return fallback
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

function entityLabel(value: string): string {
  return ENTITY_OPTIONS.find((item) => item.value === value)?.label ?? value
}

function actionLabel(value: string): string {
  return ACTION_OPTIONS.find((item) => item.value === value)?.label ?? value
}

function localDateBoundary(value: string, endOfDay: boolean): string | undefined {
  if (!value) return undefined
  const start = new Date(`${value}T00:00:00`)
  if (Number.isNaN(start.getTime())) return undefined
  if (!endOfDay) return start.toISOString()
  const next = new Date(start)
  next.setDate(next.getDate() + 1)
  return new Date(next.getTime() - 1).toISOString()
}

function buildParams(): Record<string, string | number> {
  const params: Record<string, string | number> = { page: page.value, pageSize }
  const entityType = filters.value.entityType.trim()
  const action = filters.value.action.trim()
  const actorUserId = filters.value.actorUserId.trim()
  if (entityType) params.entityType = entityType
  if (action) params.action = action
  if (actorUserId) params.actorUserId = actorUserId
  const from = localDateBoundary(filters.value.dateFrom, false)
  const to = localDateBoundary(filters.value.dateTo, true)
  if (from) params.from = from
  if (to) params.to = to
  return params
}

async function loadUsers(): Promise<void> {
  try {
    const response = await http.get<{ users: AuditUserSummary[] }>('/auth/users')
    users.value = response.data.users
  } catch {
    // 操作者下拉加载失败不阻断审计列表，仍可查看记录。
    users.value = []
  }
}

async function loadLogs(): Promise<void> {
  if (!isSuperAdmin.value) return
  loading.value = true
  error.value = ''
  try {
    const response = await http.get<AuditListResponse>('/audit-logs', { params: buildParams() })
    rows.value = response.data.items
    total.value = response.data.total
    if (selectedAuditId.value && !rows.value.some((row) => row.auditId === selectedAuditId.value)) {
      selectedAuditId.value = null
    }
  } catch (cause) {
    rows.value = []
    total.value = 0
    error.value = errorMessage(cause, '审计记录加载失败，请稍后重试。')
  } finally {
    loading.value = false
  }
}

function applyFilters(): void {
  page.value = 1
  selectedAuditId.value = null
  void loadLogs()
}

function resetFilters(): void {
  filters.value = { entityType: '', action: '', actorUserId: '', dateFrom: '', dateTo: '' }
  page.value = 1
  selectedAuditId.value = null
  void loadLogs()
}

async function changePage(delta: number): Promise<void> {
  const next = page.value + delta
  if (next < 1 || next > pageCount.value || loading.value) return
  page.value = next
  selectedAuditId.value = null
  await loadLogs()
}

function selectRow(item: AuditEntry): void {
  selectedAuditId.value = item.auditId
}

function prettyJson(value: unknown): string {
  if (value === null || value === undefined) return '—（无此侧快照）'
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

onMounted(() => {
  if (isSuperAdmin.value) {
    void loadUsers()
    void loadLogs()
  }
})
</script>

<template>
  <section class="audit-page" aria-labelledby="audit-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />AUDIT LOG · 审计记录</p>
        <h1 id="audit-title">操作审计</h1>
        <p class="page-lead">只读查看共享 <code>audit_log</code>：标注结果与管理员终判的旧/新值、账号与登录事件、角色权限变更、CSV 切分计划操作。仅超级管理员可见；不记录密码、Cookie 或密钥。</p>
      </div>
      <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
    </div>

    <section v-if="!isSuperAdmin" class="state-card state-card--denied" role="alert">
      <h2>当前账号不能查看审计记录</h2>
      <p>审计记录仅对超级管理员开放；后端接口同样会拒绝未授权访问。</p>
    </section>

    <template v-else>
      <form class="filters" aria-label="审计过滤条件" @submit.prevent="applyFilters">
        <label class="filter-field">
          <span>实体</span>
          <select v-model="filters.entityType">
            <option value="">全部实体</option>
            <option v-for="item in ENTITY_OPTIONS" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </label>
        <label class="filter-field">
          <span>动作</span>
          <select v-model="filters.action">
            <option value="">全部动作</option>
            <option v-for="item in ACTION_OPTIONS" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </label>
        <label class="filter-field">
          <span>操作者</span>
          <select v-model="filters.actorUserId">
            <option value="">全部操作者</option>
            <option v-for="user in users" :key="user.userId" :value="user.userId">{{ user.displayName }}（{{ user.username }}）</option>
          </select>
        </label>
        <label class="filter-field">
          <span>开始日期</span>
          <input v-model="filters.dateFrom" type="date" />
        </label>
        <label class="filter-field">
          <span>结束日期</span>
          <input v-model="filters.dateTo" type="date" />
        </label>
        <div class="filter-actions">
          <button type="submit" class="primary-button" :disabled="loading">{{ loading ? '查询中…' : '查询' }}</button>
          <button type="button" class="ghost-button" :disabled="loading" @click="resetFilters">重置</button>
        </div>
      </form>

      <div class="result-bar">
        <p>共 <strong>{{ total }}</strong> 条审计记录 · 第 {{ page }} / {{ pageCount }} 页</p>
        <button type="button" class="ghost-button" :disabled="loading" @click="loadLogs">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <section class="table-card" aria-label="审计记录列表">
        <div v-if="loading && rows.length === 0" class="state-line" role="status">正在读取审计记录…</div>
        <div v-else-if="!error && rows.length === 0" class="state-line">当前条件下没有审计记录。</div>
        <div v-else-if="rows.length > 0" class="table-scroll">
          <table class="audit-table">
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">操作者</th>
                <th scope="col">实体</th>
                <th scope="col">动作</th>
                <th scope="col">实体 ID</th>
                <th scope="col">数据库用户</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in rows"
                :key="item.auditId"
                :class="{ 'is-selected': item.auditId === selectedAuditId }"
                tabindex="0"
                :aria-label="`查看审计记录 ${item.auditId}`"
                @click="selectRow(item)"
                @keydown.enter.prevent="selectRow(item)"
              >
                <td class="cell-time">{{ formatTime(item.changedAt) }}</td>
                <td>
                  <template v-if="item.actor">{{ item.actor.displayName }}<span class="subline">{{ item.actor.username }}</span></template>
                  <template v-else-if="item.actorUserId">{{ item.actorUserId.slice(0, 8) }}…<span class="subline">已注销账号</span></template>
                  <template v-else>—<span class="subline">无已认证操作者</span></template>
                </td>
                <td>{{ entityLabel(item.entityType) }}<span class="subline mono">{{ item.entityType }}</span></td>
                <td><span class="action-pill">{{ actionLabel(item.action) }}</span><span class="subline mono">{{ item.action }}</span></td>
                <td class="cell-id" :title="item.entityId">{{ item.entityId }}</td>
                <td class="mono">{{ item.dbUser }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <footer class="pager">
          <button type="button" class="ghost-button" :disabled="page <= 1 || loading" @click="changePage(-1)">上一页</button>
          <button type="button" class="ghost-button" :disabled="page >= pageCount || loading" @click="changePage(1)">下一页</button>
        </footer>
      </section>

      <section class="detail-card" aria-label="审计详情">
        <div v-if="!selected" class="state-line">选择一条审计记录查看变更前后内容；登录失败等 auth 事件没有已认证操作者。</div>
        <template v-else>
          <header class="detail-head">
            <div>
              <p class="detail-kicker">AUDIT #{{ selected.auditId }}</p>
              <h2>{{ entityLabel(selected.entityType) }} · {{ actionLabel(selected.action) }}</h2>
            </div>
            <span class="status-pill">只读</span>
          </header>
          <dl class="detail-meta">
            <div><dt>时间</dt><dd>{{ formatTime(selected.changedAt) }}</dd></div>
            <div><dt>实体 ID</dt><dd class="mono">{{ selected.entityId }}</dd></div>
            <div><dt>操作者</dt><dd>{{ selected.actor ? `${selected.actor.displayName}（${selected.actor.username}）` : selected.actorUserId ? `${selected.actorUserId}（已注销）` : '未认证操作者' }}</dd></div>
            <div><dt>数据库用户</dt><dd class="mono">{{ selected.dbUser }}</dd></div>
          </dl>
          <div class="json-grid">
            <div>
              <h3>变更前 old_row</h3>
              <pre>{{ prettyJson(selected.oldRow) }}</pre>
            </div>
            <div>
              <h3>变更后 new_row</h3>
              <pre>{{ prettyJson(selected.newRow) }}</pre>
            </div>
          </div>
        </template>
      </section>
    </template>
  </section>
</template>

<style scoped>
.audit-page {
  --ink: #20322b;
  --ink-soft: #5b7165;
  --line: rgba(70, 104, 91, 0.14);
  --serif: 'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', serif;
  --sans: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif;
  --mono: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  width: min(1180px, calc(100% - 48px));
  margin: 0 auto;
  padding: 34px 0 80px;
  color: var(--ink);
  font-family: var(--sans);
}
.page-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 22px; }
.eyebrow { display: flex; align-items: center; gap: 8px; margin: 0 0 9px; color: #72877b; font-family: var(--mono); font-size: 10px; font-weight: 600; letter-spacing: 0.13em; }
.eyebrow-dot { width: 6px; height: 6px; border-radius: 50%; background: #c59a5b; }
h1, h2, h3 { margin: 0; font-family: var(--serif); font-weight: 700; }
h1 { font-size: clamp(2rem, 4vw, 2.8rem); letter-spacing: 0.015em; }
.page-lead { max-width: 820px; margin: 9px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
.page-lead code { padding: 1px 5px; border-radius: 5px; background: rgba(126, 189, 164, 0.13); font-family: var(--mono); font-size: 11px; color: #365f4c; }
.back-link { flex: none; color: #527364; font-size: 12px; text-decoration: none; border-bottom: 1px solid transparent; }
.back-link:hover { border-color: currentColor; }
.state-card { padding: 26px 28px; border: 1px solid var(--line); border-radius: 18px; background: rgba(255, 254, 249, 0.82); }
.state-card--denied { border-color: rgba(197, 154, 91, 0.35); background: #fffaf0; }
.state-card h2 { font-size: 22px; }
.state-card p { margin: 9px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.8; }
.filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 16px; background: rgba(255, 254, 249, 0.76); margin-bottom: 14px; }
.filter-field { display: flex; flex-direction: column; gap: 5px; min-width: 128px; color: #60766a; font-size: 11px; }
.filter-field select, .filter-field input { min-height: 34px; padding: 6px 9px; border: 1px solid rgba(70, 104, 91, 0.2); border-radius: 9px; background: #fffef9; color: #263c31; font: inherit; font-size: 12px; }
.filter-actions { display: flex; gap: 8px; margin-left: auto; }
.primary-button, .ghost-button { min-height: 34px; padding: 7px 14px; border-radius: 9px; font: inherit; font-size: 12px; cursor: pointer; }
.primary-button { border: 1px solid #3e7560; background: #3e7560; color: #fffef9; }
.ghost-button { border: 1px solid var(--line); background: transparent; color: #486c5c; }
.primary-button:disabled, .ghost-button:disabled { opacity: 0.5; cursor: default; }
.result-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 10px; color: #667b6f; font-size: 12px; }
.result-bar p { margin: 0; }
.error { margin: 0 0 10px; padding: 10px 13px; border: 1px solid rgba(190, 92, 74, 0.3); border-radius: 11px; background: #fff7f4; color: #a04b3c; font-size: 12px; line-height: 1.7; }
.table-card, .detail-card { border: 1px solid var(--line); border-radius: 18px; background: rgba(255, 254, 249, 0.82); overflow: hidden; }
.table-card { margin-bottom: 16px; }
.table-scroll { overflow-x: auto; }
.audit-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.audit-table th { padding: 11px 14px; color: #71867b; font-weight: 500; text-align: left; white-space: nowrap; border-bottom: 1px solid var(--line); }
.audit-table td { padding: 11px 14px; border-bottom: 1px solid rgba(70, 104, 91, 0.09); vertical-align: top; line-height: 1.5; }
.audit-table tbody tr { cursor: pointer; }
.audit-table tbody tr:hover { background: rgba(126, 189, 164, 0.08); }
.audit-table tbody tr.is-selected { background: rgba(126, 189, 164, 0.14); }
.audit-table tbody tr:focus-visible { outline: 2px solid #4f9378; outline-offset: -2px; }
.cell-time { white-space: nowrap; }
.cell-id { max-width: 260px; overflow-wrap: anywhere; font-family: var(--mono); font-size: 11px; }
.subline { display: block; margin-top: 2px; color: #8b9b91; font-size: 10.5px; font-weight: 400; }
.mono { font-family: var(--mono); }
.action-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; background: rgba(197, 154, 91, 0.13); color: #876637; font-size: 11px; }
.state-line { padding: 26px 20px; color: #72877b; font-size: 13px; text-align: center; }
.pager { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 14px; }
.detail-card { padding: 18px 20px 22px; }
.detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
.detail-kicker { margin: 0 0 6px; color: #8c9d93; font-family: var(--mono); font-size: 10px; letter-spacing: 0.08em; }
.detail-head h2 { font-size: 22px; }
.status-pill { flex: none; padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; color: #6d8276; font-size: 11px; }
.detail-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px 20px; margin: 16px 0 18px; padding: 14px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.detail-meta dt { color: #8a9b91; font-size: 10.5px; }
.detail-meta dd { margin: 3px 0 0; color: #314b3f; font-size: 12px; overflow-wrap: anywhere; }
.json-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.json-grid h3 { margin-bottom: 8px; color: #516d5e; font-family: var(--sans); font-size: 12px; font-weight: 600; }
.json-grid pre { margin: 0; padding: 12px; max-height: 360px; overflow: auto; border-radius: 11px; background: #f4f8f4; color: #314a3f; font-family: var(--mono); font-size: 11px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 820px) {
  .audit-page { width: min(100% - 28px, 1180px); padding-top: 24px; }
  .page-heading { align-items: flex-start; flex-direction: column; gap: 8px; }
  .filter-actions { margin-left: 0; width: 100%; }
  .json-grid { grid-template-columns: 1fr; }
}
</style>
