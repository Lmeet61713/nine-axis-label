/**
 * 模块：开发过渡账号 seed 脚本入口（T04）
 * 职责：调用 seedDevAccounts() 写入 superadmin / admin / annotator 三个开发账号，打印用户名与角色（不打印密码）。
 * 边界：仅开发环境使用；执行后会重置这三个账号的开发初始密码；不改表结构。
 * 关联：apps/api/src/auth/seed-dev-accounts.ts；pnpm --filter @nine-axis-label/api seed:dev。
 */
import { seedDevAccounts } from '../auth/seed-dev-accounts.ts'
import { disconnectDatabase } from '../db/prisma.ts'

try {
  const accounts = await seedDevAccounts()
  for (const account of accounts) {
    console.log(`seeded ${account.username} (${account.roleCode})`)
  }
  console.log(`dev accounts ready: ${accounts.map((account) => account.username).join(', ')}`)
} finally {
  await disconnectDatabase()
}
