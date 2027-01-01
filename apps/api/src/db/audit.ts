/**
 * 模块：标注审计操作者上下文（共享审计表 · 2027-01-02）
 * 职责：在标注/管理员终判写事务内设置 app.actor_user_id，供 audit_log 触发器记录应用操作者；不直接写审计表。
 * 边界：只对当前事务生效（set_config 的 local=true），调用方必须已在 Prisma interactive transaction 中；不记录密钥、不代替数据库触发器。
 * 关联：prisma migration 20270102000000_annotation_confuse_admin_review_audit、routes/pose-annotations.ts、routes/admin-annotations.ts、routes/auth.ts；ADR-0023。
 */
import type { Prisma } from '../generated/prisma/client.ts'

/** 设置当前事务的审计 actor；直接 SQL 改库没有这个上下文，actor 会为空但 db_user 仍记录。 */
export async function setAuditActor(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT set_config('app.actor_user_id', ${userId}, true)`
}
