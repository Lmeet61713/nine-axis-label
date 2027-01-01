/**
 * 模块：API 进程入口（T03 数据库连接 + 单实例/切分启动对账 · 2027-01-02）
 * 职责：读取环境变量，创建 app；先获取 PostgreSQL 单实例会话锁，再对账中断的切分计划，最后监听 127.0.0.1:PORT；退出时关闭 app、数据库并释放锁。
 * 边界：只负责启动/退出、进程级单实例和启动对账；不写业务逻辑；多实例并行明确不支持。
 * 关联：ADR-0002、ADR-0006、ADR-0021；src/db/instanceLock.ts、src/split/planRunner.ts。
 */
import { buildApp } from './app.ts'
import { loadEnv } from './config/env.ts'
import { acquireApiInstanceLock, type ApiInstanceLock } from './db/instanceLock.ts'
import { disconnectDatabase } from './db/prisma.ts'
import { reconcileInterruptedPlans } from './split/planRunner.ts'

const env = loadEnv()
const app = buildApp({ logger: true })
let instanceLock: ApiInstanceLock | null = null

try {
  instanceLock = await acquireApiInstanceLock({
    onLost: (error) => {
      app.log.error({ err: error }, 'API 单实例锁连接丢失，进程退出以免无锁继续运行')
      process.exit(1)
    },
  })
  await reconcileInterruptedPlans()
  await app.listen({ port: env.PORT, host: '127.0.0.1' })
} catch (error) {
  app.log.error(error)
  if (instanceLock) await instanceLock.release().catch(() => undefined)
  await disconnectDatabase().catch(() => undefined)
  process.exit(1)
}

let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    void app
      .close()
      .catch((error: unknown) => {
        app.log.error(error)
      })
      .finally(async () => {
        await disconnectDatabase().catch(() => undefined)
        if (instanceLock) await instanceLock.release().catch(() => undefined)
        process.exit(0)
      })
  })
}
