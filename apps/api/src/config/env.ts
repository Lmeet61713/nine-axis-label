/**
 * 模块：API 环境变量校验（T03 数据库连接）
 * 职责：加载 .env，用 Zod 解析 PORT / WEB_ORIGIN / DATABASE_URL / AUTH_SECRET / GPU_SPLIT_URL 及可选 AI 问答服务端配置并提供默认值。
 * 边界：不读取数据库口令或短信密钥；AUTH_SECRET 用于签名登录会话；非法/缺失配置直接抛错，不带病启动。
 * 关联：ADR-0002、ADR-0006；tasks T02/T03；开发登录（2026-12-22）。
 */
import 'dotenv/config'
import { z } from 'zod'

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().url(),
  AUTH_SECRET: z.string().min(32, 'AUTH_SECRET 至少 32 个字符'),
  /** 本机/内网 FastAPI GPU 切片服务地址（默认本机 8001；不含末尾斜杠）。 */
  GPU_SPLIT_URL: z.string().url().default('http://127.0.0.1:8001'),
  /** AI 问答浮窗的可选外部 OpenAI 兼容配置；缺 API key 时只显示未配置，不启动失败。 */
  ASSISTANT_LLM_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().url().optional(),
  ),
  ASSISTANT_LLM_API_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  ASSISTANT_LLM_MODEL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
  ASSISTANT_LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
})

export type AppEnv = z.infer<typeof envSchema>

/** 读取并校验 API 环境变量；无效配置直接抛出，不带病启动。 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = envSchema.safeParse(source)
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ')
    throw new Error(`Invalid environment configuration: ${details}`)
  }
  return result.data
}
