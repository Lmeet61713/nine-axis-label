/**
 * 模块：API 进程入口（T03 数据库连接）
 * 职责：读取并校验环境变量，创建 app 并监听 127.0.0.1:PORT；收到退出信号时关闭 app 与数据库连接池。
 * 边界：不写业务逻辑；仅负责启动、优雅退出与失败退出。
 * 关联：ADR-0002、ADR-0006；tasks T02/T03。
 */
import { buildApp } from './app.ts'
import { loadEnv } from './config/env.ts'
import { disconnectDatabase } from './db/prisma.ts'
import { markInterruptedPlansFailed } from './split/planRunner.ts'

const env = loadEnv()
const app = buildApp({ logger: true })

try {
  await markInterruptedPlansFailed()
  await app.listen({ port: env.PORT, host: '127.0.0.1' })
} catch (error) {
  app.log.error(error)
  process.exit(1)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app
      .close()
      .catch((error: unknown) => {
        app.log.error(error)
      })
      .finally(async () => {
        await disconnectDatabase()
        process.exit(0)
      })
  })
}
