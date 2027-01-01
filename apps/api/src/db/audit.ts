/**
 * 模块：审计操作者上下文与应用事件写入（共享审计表 · 2027-01-02）
 * 职责：setAuditActor 在事务内设置 app.actor_user_id 供数据库触发器记录 actor；writeAuditEvent 供应用层把账号/登录/权限/切分等白名单事件写入同一张 audit_log。
 * 边界：setAuditActor 只对当前事务生效（set_config local=true）；writeAuditEvent 只接受已脱敏的显式字段，不自动采集行、不记录密码/哈希/Cookie/密钥，不提供改删；role/annotation_result/admin_annotation_result 的增改删仍由触发器负责，不重复写入。
 * 关联：prisma migrations 20270102000000、20270102034000；routes/auth.ts、routes/roles.ts、routes/split-plans.ts；ADR-0023、ADR-0026。
 */
import type { Prisma } from '../generated/prisma/client.ts'

/** 设置当前事务的审计 actor；直接 SQL 改库没有这个上下文，actor 会为空但 db_user 仍记录。 */
export async function setAuditActor(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT set_config('app.actor_user_id', ${userId}, true)`
}

export interface AuditEventInput {
  entityType: string
  entityId: string
  action: string
  oldRow?: Prisma.InputJsonValue | null
  newRow?: Prisma.InputJsonValue | null
  actorUserId?: string | null
}

/**
 * 追加一条应用层审计事件。调用方负责在事务内传入事务客户端；事件对象必须只含白名单字段，
 * 方法内部不做自动行采集，避免把 password_hash/凭据写入 audit_log。
 */
export async function writeAuditEvent(tx: Prisma.TransactionClient, event: AuditEventInput): Promise<void> {
  await tx.auditLog.create({
    data: {
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      ...(event.oldRow !== undefined && event.oldRow !== null ? { oldRow: event.oldRow } : {}),
      ...(event.newRow !== undefined && event.newRow !== null ? { newRow: event.newRow } : {}),
      actorUserId: event.actorUserId ?? null,
    },
  })
}
