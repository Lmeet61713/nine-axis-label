-- 模块：回滚标注五人众数抄送、管理员终判、权限与共享审计迁移（手工回滚，不由 Prisma 自动执行）
-- 职责：移除审计触发器/函数、audit_log、admin_annotation_result、annotation_result 字段与 role.can_handle_confuse。
-- 边界：回滚会丢失管理员终判和审计历史，先备份；不改 data_pose/data_video。

DROP TRIGGER IF EXISTS "audit_log_no_truncate" ON "audit_log";
DROP TRIGGER IF EXISTS "audit_log_no_update_delete" ON "audit_log";
DROP TRIGGER IF EXISTS "annotation_result_audit" ON "annotation_result";
DROP TRIGGER IF EXISTS "admin_annotation_result_audit" ON "admin_annotation_result";
DROP FUNCTION IF EXISTS "reject_audit_mutation"();
DROP FUNCTION IF EXISTS "record_annotation_audit"();
DROP TABLE IF EXISTS "audit_log";
DROP TABLE IF EXISTS "admin_annotation_result";

DROP INDEX IF EXISTS "annotation_result_confuse_pending_idx";
ALTER TABLE "annotation_result"
  DROP CONSTRAINT IF EXISTS "annotation_result_confuse_check",
  DROP CONSTRAINT IF EXISTS "annotation_result_labeler_1_updated_check",
  DROP CONSTRAINT IF EXISTS "annotation_result_labeler_2_updated_check",
  DROP CONSTRAINT IF EXISTS "annotation_result_labeler_3_updated_check",
  DROP CONSTRAINT IF EXISTS "annotation_result_labeler_4_updated_check",
  DROP CONSTRAINT IF EXISTS "annotation_result_labeler_5_updated_check",
  DROP COLUMN IF EXISTS "confuse_at",
  DROP COLUMN IF EXISTS "is_confuse",
  DROP COLUMN IF EXISTS "labeler_1_updated_at",
  DROP COLUMN IF EXISTS "labeler_2_updated_at",
  DROP COLUMN IF EXISTS "labeler_3_updated_at",
  DROP COLUMN IF EXISTS "labeler_4_updated_at",
  DROP COLUMN IF EXISTS "labeler_5_updated_at";

ALTER TABLE "role" DROP COLUMN IF EXISTS "can_handle_confuse";