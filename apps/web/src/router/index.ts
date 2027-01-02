/**
 * 模块：前端路由与登录态守卫（T02 + T04 + T05 内部首页 + 个人主页第一版）
 * 职责：定义公开 `/`、`/login`、`/scaffold` 与登录后 `/app` 内部壳、三栏目（姿态标注为真实视频预览页、音频标注为超管音频候选工作台）、抄送处理页、超管审计记录页、超管账号管理页、个人主页、权限总览与离线导入页子路由；首次需要时恢复会话、拦截未登录内部访问、已登录访问登录页时按安全 redirect 跳转。
 * 边界：守卫只做前端页面访问控制和站内 redirect 过滤；不替代后端鉴权，不按角色拆分页面；账号管理页仅 canManageUsers 可用、越权由页面与 API 双重拒绝；业务数据仍由 API 校验。
 * 关联：stores/auth.ts、authRedirect.ts、appSections.ts、components/AppShell.vue、views/AppAuditView.vue、views/AppAccountsView.vue；开发登录（2026-12-22）、个人主页第一版（2026-12-23）、审计记录页（2027-01-02 ADR-0026）、账号管理（2027-01-02 ADR-0033）。
 */
import { createRouter, createWebHistory } from 'vue-router'
import { resolveAuthRedirect } from '../authRedirect'
import AppShell from '../components/AppShell.vue'
import { useAuthStore } from '../stores/auth'
import AppAboutView from '../views/AppAboutView.vue'
import AppAccountsView from '../views/AppAccountsView.vue'
import AppAudioView from '../views/AppAudioView.vue'
import AppAuditView from '../views/AppAuditView.vue'
import AppDataImportView from '../views/AppDataImportView.vue'
import AppHomeView from '../views/AppHomeView.vue'
import AppPoseView from '../views/AppPoseView.vue'
import AppPermissionsView from '../views/AppPermissionsView.vue'
import AppProfileView from '../views/AppProfileView.vue'
import AppReviewView from '../views/AppReviewView.vue'
import HomeView from '../views/HomeView.vue'
import LandingView from '../views/LandingView.vue'
import LoginView from '../views/LoginView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'landing',
      component: LandingView,
      meta: { title: '宠派智能科技 · 犬类行为智能标注平台' },
    },
    {
      path: '/landing',
      redirect: '/',
    },
    {
      path: '/login',
      name: 'login',
      component: LoginView,
      meta: { title: '登录 · 宠派智能科技' },
    },
    {
      path: '/scaffold',
      name: 'scaffold',
      component: HomeView,
      meta: { title: 'Nine Axis Label · 视频标注管理系统' },
    },
    {
      path: '/app',
      component: AppShell,
      meta: { requiresAuth: true },
      children: [
        {
          path: '',
          name: 'app-home',
          component: AppHomeView,
          meta: { title: '内部首页 · 宠派智能科技' },
        },
        {
          path: 'about',
          name: 'app-about',
          component: AppAboutView,
          meta: { title: '了解项目 · 宠派智能科技' },
        },
        {
          path: 'pose',
          name: 'app-pose',
          component: AppPoseView,
          meta: { title: '姿态标注 · 宠派智能科技' },
        },
        {
          path: 'audio',
          name: 'app-audio',
          component: AppAudioView,
          meta: { title: '音频候选工作台 · 宠派智能科技' },
        },
        {
          path: 'profile',
          name: 'app-profile',
          component: AppProfileView,
          meta: { title: '个人主页 · 宠派智能科技' },
        },
        {
          path: 'review',
          name: 'app-review',
          component: AppReviewView,
          meta: { title: '抄送处理 · 宠派智能科技' },
        },
        {
          path: 'audit',
          name: 'app-audit',
          component: AppAuditView,
          meta: { title: '审计记录 · 宠派智能科技' },
        },
        {
          path: 'accounts',
          name: 'app-accounts',
          component: AppAccountsView,
          meta: { title: '账号管理 · 宠派智能科技' },
        },
        {
          path: 'profile/permissions',
          name: 'app-profile-permissions',
          component: AppPermissionsView,
          meta: { title: '权限总览 · 宠派智能科技' },
        },
        {
          path: 'data/import',
          name: 'app-data-import',
          component: AppDataImportView,
          meta: { title: 'CSV 切分计划 · 宠派智能科技' },
        },
      ],
    },
  ],
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()
  const requiresAuth = to.matched.some((record) => record.meta.requiresAuth === true)

  // 只有需要登录态判断的页面才首次请求 /auth/me；公开品牌首屏不因守卫产生额外鉴权请求。
  if ((requiresAuth || to.name === 'login') && !auth.initialized) {
    await auth.loadSession()
  }

  if (requiresAuth && !auth.user) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (to.name === 'login' && auth.user) {
    return resolveAuthRedirect(to.query.redirect)
  }

  return true
})

router.afterEach((to) => {
  if (typeof to.meta.title === 'string') document.title = to.meta.title
})

export default router
