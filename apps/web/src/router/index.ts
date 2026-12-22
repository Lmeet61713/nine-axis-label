/**
 * 模块：前端路由（T02 + 品牌首屏/登录界面）
 * 职责：定义 history 路由与页面映射：`/` → LandingView（宠派智能科技品牌首屏）、`/login` → LoginView（登录界面预览）、`/scaffold` → HomeView（原脚手架首页）；`/landing` 重定向到 `/`。
 * 边界：不做真实鉴权守卫/角色权限（真实登录接口未接入，T04+ 接入）；登录页只做前端界面与校验。
 * 关联：tasks T02；用户 2026-12-20 视觉需求、2026-12-22 首屏→按钮进登录页需求。
 */
import { createRouter, createWebHistory } from 'vue-router'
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
  ],
})

router.afterEach((to) => {
  if (typeof to.meta.title === 'string') document.title = to.meta.title
})

export default router
