/**
 * 模块：开发期登录与会话路由（T04）
 * 职责：POST /api/auth/login、POST /api/auth/logout、GET /api/auth/me；GET/POST /api/auth/users（仅 super_admin 管理账号）。
 * 边界：只做账号密码校验、签名 Cookie 会话与超管建号；暂不做短信、自助注册、限流、改密、会话表/服务端吊销；不返回 passwordHash。
 * 关联：user / role；apps/api/src/auth/*；开发登录方案（2026-12-22）。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { hashPassword, verifyPassword } from '../auth/password.ts'
import {
  clearSessionCookie,
  createSessionCookie,
  createSessionToken,
  readSessionCookie,
  verifySessionToken,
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

type RoleSummary = {
  roleCode: string
  roleName: string
  canLabel: boolean
  canViewProgress: boolean
  canViewOthersResults: boolean
  canImportSplit: boolean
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
    },
  }
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const env = loadEnv()

  async function sessionUser(request: FastifyRequest) {
    const token = readSessionCookie(request.headers.cookie)
    if (!token) return null
    const payload = verifySessionToken(token, env.AUTH_SECRET)
    if (!payload) return null
    const user = await prisma.user.findUnique({ where: { userId: payload.sub }, include: { role: true } })
    if (!user || user.status !== 'active') return null
    return user
  }

  async function superAdmin(request: FastifyRequest, reply: FastifyReply) {
    const user = await sessionUser(request)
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
    const user = await sessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    return { user: publicUser(user) }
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
