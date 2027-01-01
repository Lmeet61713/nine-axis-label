-- 模块：回滚 annotation_result 的 5 个标注员结果列（多标注员列 · 2027-01-01）
-- 职责：在旧单值列均为非空时删除 labeler_1..5 与时间列、恢复 annotator_id/label NOT NULL；存在宽表空旧列行时拒绝回滚。
-- 边界：只回滚本次新增列与约束；不触碰 data_pose/data_video；不恢复已删除的旧数据。
-- 关联：同目录 migration.sql、apps/api/prisma/schema.prisma。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "annotation_result" WHERE "annotator_id" IS NULL OR "label" IS NULL) THEN
    RAISE EXCEPTION 'annotation_result 存在仅宽表列写入的行（annotator_id/label 为空），请先清理后再回滚';
  END IF;
END $$;

ALTER TABLE "annotation_result"
  DROP CONSTRAINT "annotation_result_labeler_1_not_blank_check",
  DROP CONSTRAINT "annotation_result_labeler_2_not_blank_check",
  DROP CONSTRAINT "annotation_result_labeler_3_not_blank_check",
  DROP CONSTRAINT "annotation_result_labeler_4_not_blank_check",
  DROP CONSTRAINT "annotation_result_labeler_5_not_blank_check";

ALTER TABLE "annotation_result"
  DROP COLUMN "labeler_1_at",
  DROP COLUMN "labeler_2_at",
  DROP COLUMN "labeler_3_at",
  DROP COLUMN "labeler_4_at",
  DROP COLUMN "labeler_5_at",
  DROP COLUMN "labeler_1",
  DROP COLUMN "labeler_2",
  DROP COLUMN "labeler_3",
  DROP COLUMN "labeler_4",
  DROP COLUMN "labeler_5";

ALTER TABLE "annotation_result" ALTER COLUMN "annotator_id" SET NOT NULL;
ALTER TABLE "annotation_result" ALTER COLUMN "label" SET NOT NULL;
