/**
 * 模块：HTTP 客户端（T02）
 * 职责：创建 Axios 实例，baseURL `/api`，超时 5 秒。
 * 边界：不封装认证/重试/业务接口；具体接口由调用方声明。
 * 关联：tasks T02。
 */
import axios from 'axios'

/** 开发期由 Vite 代理 /api 到 Fastify；生产期走同源反向代理。 */
export const http = axios.create({
  baseURL: '/api',
  timeout: 5000,
})
