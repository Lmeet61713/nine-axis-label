/**
 * 模块：开发期登录、会话与个人账户路由（T04 + 个人主页第一版 + 审计事件）
 * 职责：登录/退出/me；当前用户本月每日标注活动统计；canManageUsers 权限下查看/创建账号；当前用户修改密码、注销账号（冻结五人票或处理过管理员终判的账号拒绝注销以防清空证据）；登录成功/失败、改密、建号、注销写入共享 audit_log（白名单字段，不记录凭据）。
 * 边界：只做账号密码校验、签名 Cookie 会话、权限控制的建号与开发期自助账户操作；不做短信、自助注册、限流、会话表/全局吊销；不返回 passwordHash。
 * 关联：user / role / annotation_result / salary_counter；apps/api/src/auth/*；开发登录方案（2026-12-22）、个人主页第一版（2026-12-23）。
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { hashPassword, verifyPassword } from '../auth/password.ts'
import { getMonthlyActivity } from '../auth/activity.ts'
import { FULL_FIVE_LABELS_WHERE } from '../auth/annotationState.ts'
import { slotClearData, slotUserWhere, userSlotsWhere, type LabelerSlot } from '../auth/labelerSlot.ts'
import { findSessionUser, requirePermission } from '../auth/require-user.ts'
import { setAuditActor, writeAuditEvent } from '../db/audit.ts'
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
  canHandleConfuse: boolean
  canExportData: boolean
  canManageUsers: boolean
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
      canHandleConfuse: user.role.canHandleConfuse,
      canExportData: user.role.canExportData,
      canManageUsers: user.role.canManageUsers,
    },
  }
}

class AccountDeleteBlockedError extends Error {
  code: 'ACCOUNT_HAS_FROZEN_VOTES' | 'ACCOUNT_HAS_ADMIN_DECISIONS'

  constructor(code: AccountDeleteBlockedError['code'], message: string) {
    super(message)
    this.name = 'AccountDeleteBlockedError'
    this.code = code
  }
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const env = loadEnv()

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '请输入账号和密码' })
    }
    const { username, password } = parsed.data
    const user = await prisma.user.findUnique({ where: { username }, include: { role: true } })
    const passwordMatches = user ? await verifyPassword(password, user.passwordHash) : false
    if (!user || !passwordMatches) {
      await prisma.$transaction(async (tx) => {
        await writeAuditEvent(tx, {
          entityType: 'auth',
          entityId: username,
          action: 'LOGIN_FAILED',
          newRow: { username, reason: 'invalid_credentials' },
        })
      }).catch((auditError: unknown) => {
        request.log.error({ err: auditError, username }, 'login failure audit write failed')
      })
      return reply.code(401).send({ error: 'INVALID_CREDENTIALS', message: '账号或密码不正确' })
    }
    if (user.status !== 'active') {
      await prisma.$transaction(async (tx) => {
        await writeAuditEvent(tx, {
          entityType: 'auth',
          entityId: user.username,
          action: 'LOGIN_FAILED',
          newRow: { username: user.username, reason: 'account_disabled' },
        })
      }).catch((auditError: unknown) => {
        request.log.error({ err: auditError, userId: user.userId }, 'login failure audit write failed')
      })
      return reply.code(403).send({ error: 'ACCOUNT_DISABLED', message: '账号已停用，请联系超级管理员' })
    }
    try {
      await prisma.$transaction(async (tx) => {
        await writeAuditEvent(tx, {
          entityType: 'auth',
          entityId: user.username,
          action: 'LOGIN_OK',
          newRow: { username: user.username },
          actorUserId: user.userId,
        })
      })
    } catch (auditError: unknown) {
      request.log.error({ err: auditError, userId: user.userId }, 'login audit write failed')
      return reply.code(500).send({ error: 'AUDIT_WRITE_FAILED', message: '登录审计写入失败，请稍后重试' })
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
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { userId: user.userId }, data: { passwordHash } })
      // 只记录改密事件，不读取/保存新旧密码或哈希。
      await writeAuditEvent(tx, {
        entityType: 'auth',
        entityId: user.username,
        action: 'PASSWORD_CHANGE',
        newRow: { username: user.username, changed: true },
        actorUserId: user.userId,
      })
    })
    // 当前设备的 Cookie 立即清掉；无状态旧 token 在其他设备上的自然过期限制见 README。
    reply.header('Set-Cookie', clearSessionCookie())
    return { ok: true }
  })

  app.delete('/api/auth/me', async (request, reply) => {
    const user = await findSessionUser(request)
    if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED', message: '未登录或登录已过期' })
    // 开发期简化：硬删除本人账号及其未冻结标注、计数；data 是公共待标/已标素材，不随用户行一起删除。
    // 已满 5 票的冻结结果、自己处理过的管理员终判是证据，不能因注销被清空/破坏，直接 409。
    // 宽表结果按 user_id 清空本人占用的列（不删整行，保留其他人结果）；纯旧 annotator_id 行沿用删除逻辑。
    try {
      await prisma.$transaction(async (tx) => {
        const frozen = await tx.annotationResult.findFirst({
          where: { AND: [userSlotsWhere(user.userId), FULL_FIVE_LABELS_WHERE] },
          select: { dataId: true },
        })
        if (frozen) {
          throw new AccountDeleteBlockedError(
            'ACCOUNT_HAS_FROZEN_VOTES',
            '该账号存在已满 5 票的冻结标注，不能清空证据；请联系超级管理员处理',
          )
        }
        const handled = await tx.adminAnnotationResult.findFirst({
          where: { handledByUserId: user.userId },
          select: { adminResultId: true },
        })
        if (handled) {
          throw new AccountDeleteBlockedError(
            'ACCOUNT_HAS_ADMIN_DECISIONS',
            '该账号处理过抄送终判，不能删除账号；请联系超级管理员处理',
          )
        }
        await setAuditActor(tx, user.userId)
        await writeAuditEvent(tx, {
          entityType: 'user',
          entityId: user.userId,
          action: 'DELETE',
          oldRow: {
            userId: user.userId,
            username: user.username,
            displayName: user.displayName,
            roleCode: user.role.roleCode,
            status: user.status,
          },
          actorUserId: user.userId,
        })
        for (const slot of [1, 2, 3, 4, 5] as LabelerSlot[]) {
          await tx.annotationResult.updateMany({
            where: slotUserWhere(slot, user.userId),
            data: slotClearData(slot),
          })
        }
        await tx.annotationResult.deleteMany({
          where: {
            annotatorId: user.userId,
            labeler1: null,
            labeler2: null,
            labeler3: null,
            labeler4: null,
            labeler5: null,
          },
        })
        await tx.annotationResult.updateMany({
          where: { annotatorId: user.userId },
          data: { annotatorId: null, label: null },
        })
        await tx.salaryCounter.deleteMany({ where: { userId: user.userId } })
        await tx.user.delete({ where: { userId: user.userId } })
      })
    } catch (error) {
      if (error instanceof AccountDeleteBlockedError) {
        return reply.code(409).send({ error: error.code, message: error.message })
      }
      throw error
    }
    reply.header('Set-Cookie', clearSessionCookie())
    return { ok: true }
  })

  app.get('/api/auth/users', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canManageUsers')
    if (!viewer) return
    const users = await prisma.user.findMany({ include: { role: true }, orderBy: { createdAt: 'asc' } })
    return { users: users.map(publicUser) }
  })

  app.post('/api/auth/users', async (request, reply) => {
    const viewer = await requirePermission(request, reply, 'canManageUsers')
    if (!viewer) return
    const parsed = createUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_INPUT', message: parsed.error.issues[0]?.message ?? '输入不合法' })
    }
    const role = await prisma.role.findUnique({ where: { roleCode: parsed.data.roleCode } })
    if (!role) return reply.code(400).send({ error: 'INVALID_ROLE', message: '角色不存在' })
    try {
      const passwordHash = await hashPassword(parsed.data.password)
      const user = await prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            username: parsed.data.username,
            displayName: parsed.data.displayName,
            roleId: role.roleId,
            status: 'active',
            passwordHash,
          },
          include: { role: true },
        })
        await writeAuditEvent(tx, {
          entityType: 'user',
          entityId: created.userId,
          action: 'CREATE',
          newRow: {
            userId: created.userId,
            username: created.username,
            displayName: created.displayName,
            roleCode: created.role.roleCode,
            status: created.status,
          },
          actorUserId: viewer.userId,
        })
        return created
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
