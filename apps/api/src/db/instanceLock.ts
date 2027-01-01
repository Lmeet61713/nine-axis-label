/**
 * 模块：API 单实例会话锁（CSV 切分可靠性 · 2027-01-02）
 * 职责：用独立 pg 会话连接获取 PostgreSQL session advisory lock，保证同一数据库同时只有一个 API 进程；拿不到时明确失败，连接丢失通知调用方退出，优雅关闭可释放。
 * 边界：只负责单实例协调，不用内存锁冒充多实例支持；不读写业务表；仅 server.ts 启动入口调用。
 * 关联：apps/api/src/server.ts、ADR-0021、docs/架构评审-2027-01-01.md §3.3。
 */
import { Client } from 'pg'
import { loadEnv } from '../config/env.ts'

const INSTANCE_LOCK_NAME = 'nine-axis-label:api-instance'
const ACQUIRE_SQL = 'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired'
const RELEASE_SQL = 'SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released'

export interface ApiInstanceLock {
  /** 释放会话锁并关闭专用连接；重复调用安全。 */
  release(): Promise<void>
  /** 当前是否仍持有锁（连接丢失后为 false）。 */
  isHeld(): boolean
}

export interface AcquireInstanceLockOptions {
  /** 连接丢失时回调；调用方应让进程退出，避免无锁继续运行。 */
  onLost?: (error: Error) => void
  /** tsx watch 重启时旧进程释放锁需要一点时间，因此短暂重试。 */
  timeoutMs?: number
  retryMs?: number
  /** 仅供测试隔离使用；生产入口不传，固定用 API 实例锁名。 */
  lockName?: string
}

function connectionStringForPg(databaseUrl: string): string {
  // Prisma URL 带 ?schema=public 等参数；node-postgres 不识别 schema，去掉 Prisma 专用项。
  const url = new URL(databaseUrl)
  for (const key of ['schema', 'connection_limit', 'pool_timeout']) url.searchParams.delete(key)
  return url.toString()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 获取进程级 API 单实例锁；8 秒内拿不到则抛 API_INSTANCE_LOCKED。 */
export async function acquireApiInstanceLock(options: AcquireInstanceLockOptions = {}): Promise<ApiInstanceLock> {
  const env = loadEnv()
  const timeoutMs = options.timeoutMs ?? 8_000
  const retryMs = options.retryMs ?? 250
  const lockName = options.lockName ?? INSTANCE_LOCK_NAME
  const client = new Client({
    connectionString: connectionStringForPg(env.DATABASE_URL),
    connectionTimeoutMillis: 5_000,
  })
  let acquired = false
  let released = false
  let lostNotified = false
  const markLost = (error: Error) => {
    if (acquired && !released && !lostNotified) {
      lostNotified = true
      acquired = false
      options.onLost?.(error)
    }
  }
  const errorHandler = (error: Error) => markLost(error)
  const endHandler = () => markLost(new Error('API_INSTANCE_LOCK_CONNECTION_ENDED: 单实例锁连接已关闭'))
  client.on('error', errorHandler)
  client.on('end', endHandler)

  try {
    await client.connect()
    const deadline = Date.now() + timeoutMs
    while (true) {
      const result = await client.query<{ acquired: boolean }>(ACQUIRE_SQL, [lockName])
      if (result.rows[0]?.acquired === true) {
        acquired = true
        break
      }
      if (Date.now() >= deadline) {
        const error = new Error('API_INSTANCE_LOCKED: 已有另一个 API 实例在运行，当前实例拒绝启动') as Error & { code?: string }
        error.code = 'API_INSTANCE_LOCKED'
        throw error
      }
      await sleep(retryMs)
    }
  } catch (error) {
    client.removeListener('error', errorHandler)
    client.removeListener('end', endHandler)
    await client.end().catch(() => undefined)
    throw error
  }

  return {
    async release(): Promise<void> {
      if (released) return
      released = true
      const wasHeld = acquired
      acquired = false
      try {
        if (wasHeld) await client.query(RELEASE_SQL, [lockName])
      } catch {
        // 退出或连接已断时锁会随会话释放；不要因释放失败阻塞进程退出。
      } finally {
        client.removeListener('error', errorHandler)
        client.removeListener('end', endHandler)
        await client.end().catch(() => undefined)
      }
    },
    isHeld(): boolean {
      return acquired && !released
    },
  }
}
