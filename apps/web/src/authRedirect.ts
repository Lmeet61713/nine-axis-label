/**
 * 模块：登录后站内跳转目标（T05 内部首页与登录跳转）
 * 职责：定义默认登录落地页 `/app`，并校验 `redirect` query 只指向内部路由，避免开放跳转。
 * 边界：只解析前端路径，不请求后端、不保存状态；业务页面均位于 `/app` 下。
 * 关联：router/index.ts 鉴权守卫、LoginView.vue 登录成功跳转；内部首页方案（2026-12-22）。
 */

export const DEFAULT_AUTH_LANDING = '/app'

/** 只接受 `/app` 及其子路径/查询/锚点，其他值（外链、协议相对地址、非内部路径）一律回内部首页。 */
export function resolveAuthRedirect(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || value.length === 0) return DEFAULT_AUTH_LANDING
  if (!/^\/app(?:[/?#]|$)/.test(value)) return DEFAULT_AUTH_LANDING
  if (/[\u0000-\u001f\\]/.test(value)) return DEFAULT_AUTH_LANDING
  return value
}
