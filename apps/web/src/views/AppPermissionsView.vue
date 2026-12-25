<!--
  模块：权限总览页（/app/profile/permissions，个人主页第一版）
  职责：只读展示当前用户角色、四项权限的允许/不允许状态与解释；can_import_split 为允许时「数据导入与切分」卡片可点击进入 /app/data/import。
  边界：不修改 role/user 权限位；无权限的角色仍只读，不显示切分入口；不直接执行切分，实际权限由后端再次校验。
  关联：profilePermissions.ts、stores/auth.ts、views/AppDataImportView.vue、router/index.ts。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { PROFILE_PERMISSIONS } from '../profilePermissions'
import { useAuthStore } from '../stores/auth'

const auth = useAuthStore()
const user = computed(() => auth.user)
const allowedCount = computed(() => PROFILE_PERMISSIONS.filter((item) => user.value?.permissions[item.key]).length)
</script>

<template>
  <section class="permissions-page" aria-labelledby="permissions-title">
    <div class="page-heading">
      <div>
        <p class="eyebrow"><span class="eyebrow-dot" aria-hidden="true" />PERMISSION OVERVIEW · 权限总览</p>
        <h1 id="permissions-title">我的权限</h1>
        <p class="page-lead">
          当前账号 <strong>{{ user?.displayName ?? '已登录用户' }}</strong> · {{ user?.roleName ?? '内部成员' }}
          <code>{{ user?.roleCode ?? '—' }}</code>，共开启 {{ allowedCount }} / {{ PROFILE_PERMISSIONS.length }} 项权限。
        </p>
      </div>
      <RouterLink to="/app/profile" class="back-link">← 返回个人主页</RouterLink>
    </div>

    <div class="permission-overview" aria-label="当前账号权限列表">
      <component
        v-for="(item, index) in PROFILE_PERMISSIONS"
        :key="item.key"
        :is="item.key === 'canImportSplit' && user?.permissions[item.key] ? RouterLink : 'article'"
        :to="item.key === 'canImportSplit' && user?.permissions[item.key] ? { name: 'app-data-import' } : undefined"
        class="permission-card"
        :class="{
          'is-on': user?.permissions[item.key],
          'permission-card--link': item.key === 'canImportSplit' && user?.permissions[item.key],
        }"
      >
        <div class="permission-card-top">
          <span class="permission-index">{{ String(index + 1).padStart(2, '0') }}</span>
          <span class="permission-state">{{ user?.permissions[item.key] ? '允许' : '不允许' }}</span>
        </div>
        <h2>{{ item.title }}</h2>
        <p>{{ item.description }}</p>
        <p class="permission-code">{{ item.key }}</p>
        <span v-if="item.key === 'canImportSplit' && user?.permissions[item.key]" class="permission-enter">
          进入导入与切分 <span aria-hidden="true">→</span>
        </span>
        <span v-else-if="item.key === 'canImportSplit'" class="permission-enter permission-enter--muted">仅超管可使用</span>
      </component>
    </div>

    <section class="permission-note" aria-label="权限说明">
      <span class="note-mark" aria-hidden="true">i</span>
      <div>
        <p>权限位来自当前账号的 <strong>role</strong> 表角色设定，个人主页只做展示，不能直接修改权限。</p>
        <p>“数据导入与切分”在 <code>can_import_split</code> 为允许时可直接点击，进入离线视频上传与切分页；没有该权限时保持只读。</p>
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
h2 {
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

@media (hover: hover) {
  .permission-card:hover {
    transform: translateY(-4px);
    border-color: rgba(103, 161, 132, 0.55);
    background-color: rgba(255, 255, 251, 0.98);
    box-shadow:
      0 18px 38px rgba(39, 75, 59, 0.14),
      0 0 0 1px rgba(126, 189, 164, 0.08);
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

.permission-card h2 {
  font-size: 21px;
  line-height: 1.4;
}

.permission-card p {
  margin: 7px 0 0;
  color: #63786c;
  font-size: 12px;
  line-height: 1.8;
}

.permission-card .permission-code {
  margin-top: 14px;
  color: #a1ada5;
  font-family: var(--mono);
  font-size: 9px;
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
  margin-top: 20px;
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
  .permission-state {
    transition: none;
  }

  .permission-card:hover,
  .permission-card:hover .permission-state {
    transform: none;
  }
}
</style>
