/**
 * 模块：健康状态 Store（T02 / Pinia）
 * 职责：并行请求 `/api/health` 与 `/api/meta`，管理 loading / error / 数据。
 * 边界：不持久化数据、不处理业务状态；仅用于脚手架首页连通性展示。
 * 关联：tasks T02。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { http } from '../api/http'
import type { HealthResponse, MetaResponse } from '../api/types'

export const useHealthStore = defineStore('health', () => {
  const loading = ref(false)
  const error = ref<string | null>(null)
  const health = ref<HealthResponse | null>(null)
  const meta = ref<MetaResponse | null>(null)

  async function refresh(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const [healthRes, metaRes] = await Promise.all([
        http.get<HealthResponse>('/health'),
        http.get<MetaResponse>('/meta'),
      ])
      health.value = healthRes.data
      meta.value = metaRes.data
    } catch (err: unknown) {
      health.value = null
      error.value = err instanceof Error ? err.message : '请求失败'
    } finally {
      loading.value = false
    }
  }

  return { loading, error, health, meta, refresh }
})
