-- 模块：回滚 annotation_result 的 labeler_1..5_user_id 追责字段（多标注员结果列 · 2027-01-01）
-- 职责：删除 5 个一致性 CHECK、5 个索引、5 个外键与 5 个 user_id 列；不会自动恢复已丢失的标注人身份。
-- 边界：只回滚本次新增列与约束；不触碰 labeler_N 标签列与 data_pose/data_video。
-- 关联：同目录 migration.sql、apps/api/prisma/schema.prisma。

ALTER TABLE "annotation_result"
  DROP CONSTRAINT "annotation_result_labeler_1_trace_check",
  DROP CONSTRAINT "annotation_result_labeler_2_trace_check",
  DROP CONSTRAINT "annotation_result_labeler_3_trace_check",
  DROP CONSTRAINT "annotation_result_labeler_4_trace_check",
  DROP CONSTRAINT "annotation_result_labeler_5_trace_check";

DROP INDEX IF EXISTS "annotation_result_labeler_1_user_id_idx";
DROP INDEX IF EXISTS "annotation_result_labeler_2_user_id_idx";
DROP INDEX IF EXISTS "annotation_result_labeler_3_user_id_idx";
DROP INDEX IF EXISTS "annotation_result_labeler_4_user_id_idx";
DROP INDEX IF EXISTS "annotation_result_labeler_5_user_id_idx";

ALTER TABLE "annotation_result"
  DROP CONSTRAINT "annotation_result_labeler_1_user_id_fkey",
  DROP CONSTRAINT "annotation_result_labeler_2_user_id_fkey",
  DROP CONSTRAINT "annotation_result_labeler_3_user_id_fkey",
  DROP CONSTRAINT "annotation_result_labeler_4_user_id_fkey",
  DROP CONSTRAINT "annotation_result_labeler_5_user_id_fkey";

ALTER TABLE "annotation_result"
  DROP COLUMN "labeler_1_user_id",
  DROP COLUMN "labeler_2_user_id",
  DROP COLUMN "labeler_3_user_id",
  DROP COLUMN "labeler_4_user_id",
  DROP COLUMN "labeler_5_user_id";
