/**
 * 模块：开发期登录、会话与个人账户路由（T04 + 个人主页第一版）
 * 职责：登录/退出/me；当前用户本月每日标注活动统计；超管列出与创建账号；当前用户修改密码、注销账号（开发期直接删除本人结果、计数与账号）。
 * 边界：只做账号密码校验、签名 Cookie 会话、超管建号与开发期自助账户操作；不做短信、自助注册、限流、会话表/全局吊销；不返回 passwordHash。
 * 关联：user / role / annotation_result / salary_counter；apps/api/src/auth/*；开发登录方案（2026-12-22）、个人主页第一版（2026-12-23）。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { hashPassword, verifyPassword } from '../auth/password.ts'
import { getMonthlyActivity } from '../auth/activity.ts'
import { findSessionUser } from '../auth/require-user.ts'
import {
  clearSessionCookie,
  createSessionCookie,
  createSessionToken,
} from '../auth/session.ts'
import { loadEnv } from '../config/env.ts'
import { prisma } from '../db/prisma.ts'

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(64),
  password: z.string().min(1, '请输入密码').max(200),
})

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{3,32}$/, '用户名需为 3–32 位字母、数字或下划线'),
  displayName: z.string().trim().min(1, '请输入显示名').max(50, '显示名最多 50 个字符'),
  roleCode: z.enum(['annotator', 'admin', 'super_admin'], { message: '请选择合法角色' }),
  password: z.string().min(6, '密码至少 6 位').max(100, '密码最多 100 位'),
})

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(200),
  newPassword: z.string().min(6, '新密码至少 6 位').max(100, '新密码最多 100 位'),
})

type RoleSummary = {
  roleCode: string
  roleName: string
  canLabel: boolean
  canViewProgress: boolean
  canViewOthersResults: boolean
  canImportSplit: boolean
  visionData: boolean
}

type UserWithRole = {
  userId: string
  username: string
  displayName: string
  role: RoleSummary
}

function publicUser(user: UserWithRole) {
  return {
    userId: user.userId,
    username: user.username,
    displayName: user.displayName,
    roleCode: user.role.roleCode,
    roleName: user.role.roleName,
    permissions: {
      canLabel: user.role.canLabel,
      canViewProgress: user.role.canViewProgress,
      canViewOthersResults: user.role.canViewOthersResults,
      canImportSplit: user.role.canImportSplit,
      visionData: user.role.visionData,
    },
  }
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const env = loadEnv()

  async function superAdmin(request: FastifyRequest, reply: FastifyReply) {
    const user = await findSessionUser(request)
    if (!user) {
      await reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
      return null
    }
    if (user.role.roleCode !== 'super_admin') {
      await reply.code(403).send({ error: 'FORBIDDEN', message: '只有超级管理员可以管理账号' })
      return null
    }
    return user
  }

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '请输入账号和密码' })
    }
    const { username, password } = parsed.data
    const user = await prisma.user.findUnique({ where: { username }, include: { role: true } })
    const passwordMatches = user ? await verifyPassword(password, user.passwordHash) : false
    if (!user || !passwordMatches) {
      return reply.code(401).send({ error: 'INVALID_CREDENTIALS', message: '账号或密码不正确' })
    }
    if (user.status !== 'active') {
      return reply.code(403).send({ error: 'ACCOUNT_DISABLED', message: '账号已停用，请联系超级管理员' })
    }
    reply.header('Set-Cookie', createSessionCookie(createSessionToken(user.userId, env.AUTH_SECRET)))
    return reply.send({ user: publicUser(user) })
  })

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.header('Set-Cookie', clearSessionCookie())
    return { ok: true }
  })

  app.get('/api/auth/me', async (request, reply) => {
    const user = await findSessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    return { user: publicUser(user) }
  })

  app.get('/api/auth/me/activity', async (request, reply) => {
    const user = await findSessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    return getMonthlyActivity(user.userId)
  })

  app.post('/api/auth/change-password', async (request, reply) => {
    const user = await findSessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    const parsed = changePasswordSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '输入不合法' })
    }
    const { currentPassword, newPassword } = parsed.data
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return reply.code(400).send({ error: 'INVALID_CURRENT_PASSWORD', message: '当前密码不正确' })
    }
    if (await verifyPassword(newPassword, user.passwordHash)) {
      return reply.code(400).send({ error: 'NEW_PASSWORD_SAME', message: '新密码不能与当前密码相同' })
    }
    const passwordHash = await hashPassword(newPassword)
    await prisma.user.update({ where: { userId: user.userId }, data: { passwordHash } })
    // 当前设备的 Cookie 立即清掉；无状态旧 token 在其他设备上的自然过期限制见 README。
    reply.header('Set-Cookie', clearSessionCookie())
    return { ok: true }
  })

  app.delete('/api/auth/me', async (request, reply) => {
    const user = await findSessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    // 开发期简化：硬删除本人账号及其标注结果、计数；data 是公共待标/已标素材，不随用户行一起删除。
    // 先删引用 user 的两类记录，再删 user，避免 RESTRICT 外键阻止；整个操作同一事务。
    await prisma.$transaction(async (tx) => {
      await tx.annotationResult.deleteMany({ where: { annotatorId: user.userId } })
      await tx.salaryCounter.deleteMany({ where: { userId: user.userId } })
      await tx.user.delete({ where: { userId: user.userId } })
    })
    reply.header('Set-Cookie', clearSessionCookie())
    return { ok: true }
  })

  app.get('/api/auth/users', async (request, reply) => {
    const viewer = await superAdmin(request, reply)
    if (!viewer) return
    const users = await prisma.user.findMany({ include: { role: true }, orderBy: { createdAt: 'asc' } })
    return { users: users.map(publicUser) }
  })

  app.post('/api/auth/users', async (request, reply) => {
    const viewer = await superAdmin(request, reply)
    if (!viewer) return
    const parsed = createUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '输入不合法' })
    }
    const role = await prisma.role.findUnique({ where: { roleCode: parsed.data.roleCode } })
    if (!role) return reply.code(400).send({ error: 'INVALID_ROLE', message: '角色不存在' })
    try {
      const user = await prisma.user.create({
        data: {
          username: parsed.data.username,
          displayName: parsed.data.displayName,
          roleId: role.roleId,
          status: 'active',
          passwordHash: await hashPassword(parsed.data.password),
        },
        include: { role: true },
      })
      return reply.code(201).send({ user: publicUser(user) })
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'P2002') {
        return reply.code(409).send({ error: 'USERNAME_TAKEN', message: '用户名已存在' })
      }
      throw error
    }
  })
}
