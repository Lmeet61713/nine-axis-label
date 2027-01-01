-- 模块：回滚审计扩展与预留权限（手工回滚，不由 Prisma 自动执行）
-- 职责：移除 role 审计触发器/函数、审计查询索引和两个预留权限列。
-- 边界：回滚会丢失两个权限值；不删除已经写入的审计记录；audit_log.action CHECK 保留放宽后的动作码，避免已有应用事件阻塞回滚。

DROP TRIGGER IF EXISTS "role_audit" ON "role";
DROP FUNCTION IF EXISTS "record_role_audit"();
DROP INDEX IF EXISTS "audit_log_actor_changed_idx";
DROP INDEX IF EXISTS "audit_log_action_changed_idx";
ALTER TABLE "role"
  DROP COLUMN IF EXISTS "can_export_data",
  DROP COLUMN IF EXISTS "can_manage_users";