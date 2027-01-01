/**
 * 模块：开发期过渡账号初始化（T04 开发登录）
 * 职责：幂等写入开发过渡账号（superadmin / admin / annotator）与 5 个多标注员列账号（labeler_1..labeler_5，角色均为 annotator），按 username upsert，密码来自 DEV_INITIAL_PASSWORD（本地开发环境变量；不在文档中记录默认值）。
 * 边界：仅开发/测试使用；不创建角色、不改表结构、不用于生产；重复执行会把这些账号恢复为开发初始密码；labeler_N 只是开发账号名，不再与结果列固定对应，写入按 user_id 动态占槽（见 auth/labelerSlot.ts）。
 * 关联：user / role 表；开发登录方案（2026-12-22）。
 */
import 'dotenv/config'
import { hashPassword } from './password.ts'
import { prisma } from '../db/prisma.ts'

export const DEV_ACCOUNTS = [
  { username: 'superadmin', displayName: '超级管理员', roleCode: 'super_admin' },
  { username: 'admin', displayName: '管理员', roleCode: 'admin' },
  { username: 'annotator', displayName: '标注员', roleCode: 'annotator' },
  { username: 'labeler_1', displayName: '标注员1', roleCode: 'annotator' },
  { username: 'labeler_2', displayName: '标注员2', roleCode: 'annotator' },
  { username: 'labeler_3', displayName: '标注员3', roleCode: 'annotator' },
  { username: 'labeler_4', displayName: '标注员4', roleCode: 'annotator' },
  { username: 'labeler_5', displayName: '标注员5', roleCode: 'annotator' },
] as const

export interface SeededDevAccount {
  userId: string
  username: string
  displayName: string
  roleCode: string
}

function devInitialPassword(): string {
  return process.env.DEV_INITIAL_PASSWORD || '123456'
}

/** 幂等写入三个过渡账号；返回不含密码/哈希的账号摘要。 */
export async function seedDevAccounts(): Promise<SeededDevAccount[]> {
  const password = devInitialPassword()
  if (password.length < 6) throw new Error('DEV_INITIAL_PASSWORD must contain at least 6 characters')
  const seeded: SeededDevAccount[] = []
  for (const account of DEV_ACCOUNTS) {
    const role = await prisma.role.findUnique({ where: { roleCode: account.roleCode } })
    if (!role) throw new Error(`Role ${account.roleCode} is missing; apply migrations before seeding`)
    const passwordHash = await hashPassword(password)
    const user = await prisma.user.upsert({
      where: { username: account.username },
      update: { displayName: account.displayName, roleId: role.roleId, status: 'active', passwordHash },
      create: { username: account.username, displayName: account.displayName, roleId: role.roleId, status: 'active', passwordHash },
      select: { userId: true, username: true, displayName: true, role: { select: { roleCode: true } } },
    })
    seeded.push({ userId: user.userId, username: user.username, displayName: user.displayName, roleCode: user.role.roleCode })
  }
  return seeded
}
