/**
 * 模块：登录状态 Store（T04 开发登录 + 个人主页第一版）
 * 职责：调用登录/退出/me，维护当前登录用户与 loading；提供修改密码、注销账号动作并解释后端错误消息。
 * 边界：不保存密码、不做路由跳转/守卫；由 router/index.ts 调用 loadSession 并在登录后跳转 /app；会话由 HttpOnly Cookie 保存，页面刷新靠 /auth/me 恢复。
 * 关联：apps/api/src/routes/auth.ts；router/index.ts；LoginView；AppShell；AppProfileView；开发登录（2026-12-22）、个人主页第一版（2026-12-23）。
 */
import axios from 'axios'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { http } from '../api/http'

export type RoleCode = 'annotator' | 'admin' | 'super_admin'

export interface AuthUser {
  userId: string
  username: string
  displayName: string
  roleCode: RoleCode
  roleName: string
  permissions: {
    canLabel: boolean
    canViewProgress: boolean
    canViewOthersResults: boolean
    canImportSplit: boolean
    visionData: boolean
    canHandleConfuse: boolean
    canExportData: boolean
    canManageUsers: boolean
  }
}

export type LoginResult = { ok: true } | { ok: false; message: string }
export type AccountActionResult = { ok: true } | { ok: false; message: string }

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { message?: unknown } | undefined
    if (typeof data?.message === 'string' && data.message.length > 0) return data.message
    if (!error.response) return '无法连接后端，请确认 API 服务已启动'
  }
  return fallback
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null)
  const initialized = ref(false)
  const loading = ref(false)

  async function loadSession(): Promise<void> {
    try {
      const response = await http.get<{ user: AuthUser }>('/auth/me')
      user.value = response.data.user
    } catch {
      user.value = null
    } finally {
      initialized.value = true
    }
  }

  async function login(username: string, password: string): Promise<LoginResult> {
    loading.value = true
    try {
      const response = await http.post<{ user: AuthUser }>('/auth/login', { username, password })
      user.value = response.data.user
      initialized.value = true
      return { ok: true }
    } catch (error: unknown) {
      return { ok: false, message: errorMessage(error, '登录失败，请稍后重试') }
    } finally {
      loading.value = false
    }
  }

  async function logout(): Promise<void> {
    try {
      await http.post('/auth/logout')
    } catch {
      // 即使网络失败也清除本地视图登录态；Cookie 过期/清理仍由服务端负责。
    } finally {
      user.value = null
    }
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<AccountActionResult> {
    try {
      await http.post('/auth/change-password', { currentPassword, newPassword })
      user.value = null
      return { ok: true }
    } catch (error: unknown) {
      return { ok: false, message: errorMessage(error, '修改密码失败，请稍后重试') }
    }
  }

  async function deleteAccount(): Promise<AccountActionResult> {
    try {
      await http.delete('/auth/me')
      user.value = null
      return { ok: true }
    } catch (error: unknown) {
      return { ok: false, message: errorMessage(error, '注销账号失败，请稍后重试') }
    }
  }

  return { user, initialized, loading, loadSession, login, logout, changePassword, deleteAccount }
})
