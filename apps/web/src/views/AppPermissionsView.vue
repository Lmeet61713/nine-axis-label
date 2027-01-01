<!--
  模块：权限总览与权限管理页（/app/profile/permissions，权限分级 · 2026-12-31）
  职责：按通用/一级/二级权限分组展示当前账号权限；超管视角可加载三角色权限矩阵，并用左右开关分别控制普通管理员/标注员的一级权限（标注数据、可视化前端元数据、处理抄送标注、查看他人结果），二级权限仅展示锁定卡片（含预留的数据导出、账号创建管理，无开关）；非超管只读展示自己的权限状态。
  边界：不直接修改本地权限位，所有开关调用 PATCH /api/roles/:roleCode/permissions 由后端校验并写 role 表；不改用户、不执行切分；canImportSplit 超管视角仍保留进入导入页链接。
  关联：profilePermissions.ts、stores/auth.ts、routes/roles.ts、routes/auth.ts、router/index.ts、docs/adr/ADR-0016、ADR-0025、ADR-0027。
-->
<script setup lang="ts">
import axios from 'axios'
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { http } from '../api/http'
import {
  LEVEL2_EXTRA_CARDS,
  PERMISSION_GROUPS,
  PROFILE_PERMISSIONS,
  type PermissionKey,
} from '../profilePermissions'
import { useAuthStore } from '../stores/auth'

type ToggleRoleCode = 'admin' | 'annotator'

interface RolePermissionRow {
  roleCode: string
  roleName: string
  permissions: Record<PermissionKey, boolean>
}

const auth = useAuthStore()
const user = computed(() => auth.user)
const isSuperAdmin = computed(() => user.value?.roleCode === 'super_admin')
const allowedCount = computed(() =>
  PROFILE_PERMISSIONS.filter((item) => user.value?.permissions[item.key]).length,
)

const level1Items = PROFILE_PERMISSIONS.filter((item) => item.group === 'level1')
const level2Items = PROFILE_PERMISSIONS.filter((item) => item.group === 'level2')
const level1Hint = PERMISSION_GROUPS.find((group) => group.key === 'level1')?.hint ?? ''
const level2Hint = PERMISSION_GROUPS.find((group) => group.key === 'level2')?.hint ?? ''

const roleRows = ref<RolePermissionRow[]>([])
const rolesLoading = ref(false)
const rolesError = ref('')
const savingKey = ref<string | null>(null)
const switchError = ref('')

const level2Cards = computed(() => [
  ...level2Items.map((item) => ({
    key: item.key as string,
    title: item.title,
    description: item.description,
    link: item.key === 'canImportSplit' && isSuperAdmin.value,
    showMutedEnter: item.key === 'canImportSplit',
  })),
  ...LEVEL2_EXTRA_CARDS.map((card) => ({
    key: card.key as string,
    title: card.title,
    description: card.description,
    link: false,
    showMutedEnter: false,
  })),
])

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const payload = error.response?.data as { message?: unknown } | undefined
    if (typeof payload?.message === 'string' && payload.message.length > 0) return payload.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动'
  }
  return fallback
}

async function loadRolePermissions(): Promise<void> {
  rolesLoading.value = true
  rolesError.value = ''
  try {
    const response = await http.get<{ roles: RolePermissionRow[] }>('/roles/permissions')
    roleRows.value = response.data.roles
  } catch (error) {
    rolesError.value = errorMessage(error, '权限矩阵加载失败，请稍后重试。')
  } finally {
    rolesLoading.value = false
  }
}

function roleRow(roleCode: ToggleRoleCode): RolePermissionRow | undefined {
  return roleRows.value.find((row) => row.roleCode === roleCode)
}

function isPermissionOn(roleCode: ToggleRoleCode, key: PermissionKey): boolean {
  return roleRow(roleCode)?.permissions[key] === true
}

async function togglePermission(roleCode: ToggleRoleCode, key: PermissionKey): Promise<void> {
  if (!isSuperAdmin.value || savingKey.value !== null) return
  const row = roleRow(roleCode)
  if (!row) return
  const next = !row.permissions[key]
  savingKey.value = `${roleCode}:${key}`
  switchError.value = ''
  try {
    const response = await http.patch<{ role: RolePermissionRow }>(`/roles/${roleCode}/permissions`, {
      [key]: next,
    })
    const updated = response.data.role
    const index = roleRows.value.findIndex((item) => item.roleCode === roleCode)
    if (index >= 0) roleRows.value[index] = updated
  } catch (error) {
    switchError.value = errorMessage(error, '权限保存失败，请稍后重试。')
  } finally {
    savingKey.value = null
  }
}

onMounted(() => {
  if (isSuperAdmin.value) void loadRolePermissions()
})
</script>

<template>
  <section class="permissions-page" aria-labelledby="permissions-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />PERMISSION OVERVIEW · 权限总览</p>
        <h1 id="permissions-title">我的权限</h1>
        <p class="page-lead">
          当前账号 <strong>{{ user?.displayName ?? '已登录用户' }}</strong> · {{ user?.roleName ?? '内部成员' }}
          <code>{{ user?.roleCode ?? '—' }}</code>
          <template v-if="isSuperAdmin">，可管理一级权限开关；二级权限固定仅超管可用。</template>
          <template v-else>，共开启 {{ allowedCount }} / {{ PROFILE_PERMISSIONS.length }} 项权限。</template>
        </p>
      </div>
      <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
    </div>

    <template v-if="isSuperAdmin">
      <section v-if="rolesLoading" class="permission-state" role="status">正在读取角色权限矩阵…</section>
      <section v-else-if="rolesError" class="permission-state permission-state--error" role="alert">
        <span>{{ rolesError }}</span>
        <button type="button" class="retry-button" @click="loadRolePermissions">重新加载</button>
      </section>
      <p v-else-if="switchError" class="switches-error" role="alert">{{ switchError }}</p>
    </template>

    <template v-if="!rolesLoading && !rolesError">
      <section class="permission-group" aria-labelledby="level1-heading">
        <div class="group-heading">
          <h2 id="level1-heading">一级权限</h2>
          <p>{{ level1Hint }}</p>
        </div>
        <div class="permission-overview">
          <article
            v-for="(item, index) in level1Items"
            :key="item.key"
            class="permission-card"
            :class="{ 'is-on': isSuperAdmin || user?.permissions[item.key], 'permission-card--manage': isSuperAdmin }"
          >
            <div class="permission-card-top">
              <span class="permission-index">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="permission-state">{{ isSuperAdmin ? '超管默认开启' : user?.permissions[item.key] ? '允许' : '不允许' }}</span>
            </div>
            <h2>{{ item.title }}</h2>
            <p class="permission-description">{{ item.description }}</p>

            <template v-if="isSuperAdmin">
              <div class="switch-row" role="group" :aria-label="`${item.title} · 角色开关`">
                <div class="switch-field">
                  <span class="switch-label">普通管理员</span>
                  <button
                    type="button"
                    class="switch"
                    :class="{ 'is-on': isPermissionOn('admin', item.key) }"
                    role="switch"
                    :aria-checked="isPermissionOn('admin', item.key)"
                    :aria-label="`${item.title} · 普通管理员`"
                    :disabled="savingKey !== null"
                    @click="togglePermission('admin', item.key)"
                  >
                    <span class="switch-thumb" aria-hidden="true" />
                  </button>
                </div>
                <div class="switch-field">
                  <span class="switch-label">标注员</span>
                  <button
                    type="button"
                    class="switch"
                    :class="{ 'is-on': isPermissionOn('annotator', item.key) }"
                    role="switch"
                    :aria-checked="isPermissionOn('annotator', item.key)"
                    :aria-label="`${item.title} · 标注员`"
                    :disabled="savingKey !== null"
                    @click="togglePermission('annotator', item.key)"
                  >
                    <span class="switch-thumb" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p class="manage-note">开关分别对应普通管理员（左）与标注员（右）；超级管理员自身始终开启。</p>
            </template>
          </article>
        </div>
      </section>

      <section class="permission-group" aria-labelledby="level2-heading">
        <div class="group-heading">
          <h2 id="level2-heading">二级权限</h2>
          <p>{{ level2Hint }}</p>
        </div>
        <div class="permission-overview">
          <component
            :is="card.link ? RouterLink : 'article'"
            v-for="(card, index) in level2Cards"
            :key="card.key"
            :to="card.link ? { name: 'app-data-import' } : undefined"
            class="permission-card"
            :class="{
              'is-on': isSuperAdmin,
              'permission-card--locked': true,
              'permission-card--link': card.link,
            }"
          >
            <div class="permission-card-top">
              <span class="permission-index">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="permission-state">仅超级管理员</span>
            </div>
            <h2>{{ card.title }}</h2>
            <p class="permission-description">{{ card.description }}</p>
            <span v-if="card.link" class="permission-enter">
              进入导入与切分 <span aria-hidden="true">→</span>
            </span>
            <span v-else-if="card.showMutedEnter && !isSuperAdmin" class="permission-enter permission-enter--muted">
              仅超管可使用
            </span>
            <span v-else class="permission-lock-mark">锁定 · 不可修改</span>
          </component>
        </div>
      </section>
    </template>

    <section class="permission-note" aria-label="权限说明">
      <span class="note-mark" aria-hidden="true">i</span>
      <div>
        <p>权限位来自当前账号的 <strong>role</strong> 表角色设定；一级权限可由超级管理员分别开关给普通管理员与标注员，二级权限固定仅超级管理员可用。</p>
        <p>通用权限本轮暂未启用；权限变更后，对应账号刷新页面或重新登录即可生效。</p>
      </div>
    </section>

    <div class="page-foot">
      <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
      <RouterLink to="/app" class="back-link">返回内部首页</RouterLink>
    </div>
  </section>
</template>

<style scoped>
.permissions-page {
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
  margin-bottom: 24px;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  color: #72877b;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.13em;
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

.page-lead strong {
  color: #2c5b48;
  font-weight: 600;
}

.page-lead code {
  margin-left: 5px;
  color: #8a9990;
  font-family: var(--mono);
  font-size: 10px;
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

.permission-state {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 18px;
  padding: 14px 18px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 13px;
  background: rgba(255, 254, 249, 0.88);
  color: #4f6b5d;
  font-size: 12.5px;
}

.permission-state--error {
  border-color: rgba(190, 92, 74, 0.35);
  color: #a04b3c;
}

.retry-button {
  margin-left: auto;
  padding: 6px 12px;
  border: 1px solid rgba(70, 104, 91, 0.22);
  border-radius: 999px;
  background: #fffef9;
  color: #2f5f4a;
  font: inherit;
  cursor: pointer;
}

.switches-error {
  margin: 0 0 16px;
  padding: 10px 14px;
  border: 1px solid rgba(190, 92, 74, 0.3);
  border-radius: 11px;
  background: rgba(255, 247, 244, 0.9);
  color: #a04b3c;
  font-size: 12px;
}

.permission-group + .permission-group {
  margin-top: 26px;
}

.group-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-bottom: 12px;
}

.group-heading h2 {
  font-size: 19px;
  line-height: 1.4;
}

.group-heading p {
  margin: 0;
  color: #7a8c81;
  font-size: 11.5px;
  line-height: 1.7;
}

.permission-overview {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.permission-card {
  position: relative;
  overflow: hidden;
  padding: 21px 22px 18px;
  border: 1px solid rgba(70, 104, 91, 0.14);
  border-radius: 17px;
  background: rgba(255, 254, 249, 0.88);
  box-shadow: 0 10px 26px rgba(39, 75, 59, 0.05);
  transition:
    transform 0.24s cubic-bezier(0.2, 0.7, 0.2, 1),
    border-color 0.24s ease,
    box-shadow 0.24s ease,
    background-color 0.24s ease;
}

.permission-card::before {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: radial-gradient(circle at 92% 8%, rgba(183, 226, 204, 0.38), transparent 50%);
  opacity: 0;
  pointer-events: none;
  content: '';
  transition: opacity 0.24s ease;
}

.permission-card > * {
  position: relative;
  z-index: 1;
}

.permission-card.is-on {
  border-color: rgba(126, 189, 164, 0.36);
  background:
    radial-gradient(circle at 96% 0%, rgba(190, 227, 208, 0.44), transparent 40%),
    rgba(255, 254, 249, 0.94);
}

.permission-card--locked {
  background: rgba(251, 251, 247, 0.82);
  box-shadow: none;
}

.permission-card--locked.is-on {
  border-color: rgba(126, 189, 164, 0.26);
  background: rgba(248, 251, 246, 0.9);
}

.permission-card--manage {
  padding-bottom: 16px;
}

@media (hover: hover) {
  .permission-card:hover {
    transform: translateY(-4px);
    border-color: rgba(103, 161, 132, 0.55);
    background-color: rgba(255, 255, 251, 0.98);
    box-shadow:
      0 18px 38px rgba(39, 75, 59, 0.14),
      0 0 0 1px rgba(126, 189, 164, 0.08);
  }

  .permission-card--locked:hover {
    transform: translateY(-2px);
    box-shadow: 0 12px 26px rgba(39, 75, 59, 0.08);
  }

  .permission-card:hover::before {
    opacity: 1;
  }

  .permission-card:hover .permission-index {
    color: #5d8a74;
  }

  .permission-card:hover .permission-state {
    transform: translateY(-1px) scale(1.05);
  }
}

.permission-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 13px;
}

.permission-index {
  color: #a1aca4;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  transition: color 0.24s ease;
}

.permission-state {
  display: inline-flex;
  padding: 3px 9px;
  margin-bottom: 0;
  border: 0;
  border-radius: 999px;
  background: rgba(231, 235, 230, 0.9);
  color: #8d9c93;
  font-size: 10px;
  transition: transform 0.24s ease, background-color 0.24s ease, color 0.24s ease;
}

.permission-card.is-on .permission-state {
  background: rgba(213, 239, 222, 0.9);
  color: #34735a;
}

.permission-card--locked .permission-state {
  background: rgba(238, 231, 217, 0.86);
  color: #8b6f45;
}

.permission-card h2 {
  font-size: 21px;
  line-height: 1.4;
}

.permission-description {
  margin: 7px 0 0;
  color: #63786c;
  font-size: 12px;
  line-height: 1.8;
}

.switch-row {
  display: flex;
  flex-wrap: wrap;
  gap: 14px 22px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed rgba(70, 104, 91, 0.18);
}

.switch-field {
  display: flex;
  align-items: center;
  gap: 9px;
}

.switch-label {
  color: #4f6658;
  font-size: 11.5px;
  font-weight: 600;
}

.switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 42px;
  height: 24px;
  padding: 3px;
  border: 1px solid rgba(70, 104, 91, 0.26);
  border-radius: 999px;
  background: rgba(225, 229, 224, 0.9);
  cursor: pointer;
  transition: background-color 0.18s ease, border-color 0.18s ease;
}

.switch:disabled {
  cursor: wait;
  opacity: 0.62;
}

.switch.is-on {
  border-color: rgba(61, 132, 101, 0.55);
  background: rgba(103, 172, 139, 0.72);
}

.switch-thumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fffef9;
  box-shadow: 0 1px 3px rgba(31, 62, 47, 0.24);
  transform: translateX(0);
  transition: transform 0.18s ease;
}

.switch.is-on .switch-thumb {
  transform: translateX(18px);
}

.switch:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 2px;
}

.manage-note {
  margin: 10px 0 0;
  color: #8b9b91;
  font-size: 10.5px;
  line-height: 1.7;
}

.permission-lock-mark {
  display: inline-flex;
  margin-top: 10px;
  color: #9da9a1;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.02em;
}

.permission-card--link {
  color: inherit;
  text-decoration: none;
  cursor: pointer;
}

.permission-card--link:focus-visible {
  outline: 2px solid #4f9378;
  outline-offset: 3px;
}

.permission-enter {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 10px;
  color: #33735a;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.permission-enter--muted {
  color: #9da9a1;
  font-weight: 500;
}

.permission-card--link:hover .permission-enter span {
  transform: translateX(3px);
}

.permission-enter span {
  display: inline-block;
  transition: transform 0.2s ease;
}

.permission-note {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  margin-top: 22px;
  padding: 15px 18px;
  border: 1px dashed rgba(70, 104, 91, 0.22);
  border-radius: 13px;
  background: rgba(247, 251, 245, 0.7);
}

.note-mark {
  display: grid;
  flex: none;
  place-items: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: rgba(197, 154, 91, 0.16);
  color: #967344;
  font-family: var(--serif);
  font-size: 12px;
  font-weight: 700;
}

.permission-note p {
  margin: 0;
  color: #667c6e;
  font-size: 12px;
  line-height: 1.8;
}

.permission-note p + p {
  margin-top: 4px;
}

.permission-note strong {
  color: #3f6755;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
}

.page-foot {
  display: flex;
  align-items: center;
  gap: 22px;
  margin-top: 26px;
}

@media (max-width: 760px) {
  .page-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }

  .permission-overview {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 620px) {
  .permissions-page {
    width: min(100% - 32px, 1040px);
    padding-top: 26px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .permission-card,
  .permission-card::before,
  .permission-index,
  .permission-state,
  .switch,
  .switch-thumb,
  .permission-enter span {
    transition: none;
  }

  .permission-card:hover,
  .permission-card:hover .permission-state {
    transform: none;
  }
}
</style>
