/**
 * 模块：API 环境变量校验（T03 数据库连接）
 * 职责：加载 .env，用 Zod 解析 PORT / WEB_ORIGIN / DATABASE_URL / AUTH_SECRET / GPU_SPLIT_URL、可选 AI 问答服务端配置，以及音频分析的受管根/Python 环境/报告目录/超时并提供默认值。
 * 边界：不读取数据库口令或短信密钥；AUTH_SECRET 用于签名登录会话；非法/缺失配置直接抛错，不带病启动；音频不配置时使用 runtime-data 下的默认独立环境，不自动回退 CPU。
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
  /** 音频工作台额外允许扫描的根（可选，多个用系统路径分隔符 ; 分隔；默认另有 model_data 与 runtime-data/audio-library）。 */
  AUDIO_ALLOWED_ROOTS: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** 受管音频目录根（可选；默认 runtime-data/audio-library，可放待分析源文件）。 */
  AUDIO_LIBRARY_ROOT: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** CUDA 音频分析虚拟环境的 python.exe（可选；默认 runtime-data/audio-gpu/venv/Scripts/python.exe）。 */
  AUDIO_GPU_PYTHON: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** CPU 音频分析虚拟环境的 python.exe（可选；默认 runtime-data/audio-poc/venv/Scripts/python.exe；仅显式选 CPU 时使用）。 */
  AUDIO_CPU_PYTHON: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** 音频参考集清单（可选；默认 model_data/audio_references/temporary-cc0-3-v1.json；正式 10 条到位后替换）。 */
  AUDIO_REFERENCES_MANIFEST: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** 音频逐窗分数缓存目录（可选；默认 runtime-data/audio-analysis/score-cache；不传则不使用缓存）。 */
  AUDIO_SCORE_CACHE_DIR: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** 音频分析运行报告目录（可选；默认 runtime-data/audio-analysis/reports）。 */
  AUDIO_REPORT_DIR: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  /** 单次音频分析子进程超时毫秒（默认 30 分钟；超时终止并报错）。 */
  AUDIO_ANALYSIS_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(1_800_000),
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
