/**
 * 模块：数据库连接与健康检查（T03 数据库连接）
 * 职责：用 Prisma 7 + @prisma/adapter-pg 连接本机 PostgreSQL；提供 SELECT 1 连通检查与断开，并导出供业务代码/测试复用的 PrismaClient。
 * 边界：模型定义在 prisma/schema.prisma（当前五表最小核心）；本模块只负责客户端生命周期与健康检查，不写业务数据。
 * 关联：ADR-0002、ADR-0008；docs/数据模型对齐.md；tasks T03。
 */
import { PrismaPg } from '@prisma/adapter-pg'
import { loadEnv } from '../config/env.ts'
import { PrismaClient } from '../generated/prisma/client.ts'

const env = loadEnv()
const adapter = new PrismaPg({ connectionString: env.DATABASE_URL })

/** 全进程共用的 Prisma Client（generated client 位于 src/generated/prisma，不入库）。 */
export const prisma = new PrismaClient({ adapter })

export type DatabaseCheck =
  | { ok: true; latencyMs: number }
  | { ok: false; error: unknown }

/** 执行最小的数据库连通检查；错误保留给调用方记录，不直接透传给客户端。 */
export async function checkDatabase(): Promise<DatabaseCheck> {
  const started = performance.now()
  try {
    await prisma.$queryRaw`SELECT 1`
    return { ok: true, latencyMs: Math.round(performance.now() - started) }
  } catch (error: unknown) {
    return { ok: false, error }
  }
}

/** 优雅关闭时释放连接池。 */
export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect()
}
