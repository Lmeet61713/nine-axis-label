-- 模块：annotation_result 临时扩展 5 个标注员结果列（多标注员列 · 2027-01-01）
-- 职责：在 annotation_result 增加 labeler_1..5 标签列及对应首次写入时间列；允许旧单值列 annotator_id/label 为空以兼容一窗一行宽表写入；data_id 唯一约束保持不变。
-- 边界：只改 annotation_result 列与约束，不动 data_pose/data_video；不建集群/锁表结构；旧 annotator_id/label 列保留兼容历史数据与旧测试。
-- 关联：docs/adr/ADR-0017-多标注员结果列与逐窗写入.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

ALTER TABLE "annotation_result" ALTER COLUMN "annotator_id" DROP NOT NULL;
ALTER TABLE "annotation_result" ALTER COLUMN "label" DROP NOT NULL;

ALTER TABLE "annotation_result"
  ADD COLUMN "labeler_1" VARCHAR(100),
  ADD COLUMN "labeler_2" VARCHAR(100),
  ADD COLUMN "labeler_3" VARCHAR(100),
  ADD COLUMN "labeler_4" VARCHAR(100),
  ADD COLUMN "labeler_5" VARCHAR(100),
  ADD COLUMN "labeler_1_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_2_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_3_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_4_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_5_at" TIMESTAMPTZ(6);

ALTER TABLE "annotation_result"
  ADD CONSTRAINT "annotation_result_labeler_1_not_blank_check" CHECK ("labeler_1" IS NULL OR btrim("labeler_1") <> ''),
  ADD CONSTRAINT "annotation_result_labeler_2_not_blank_check" CHECK ("labeler_2" IS NULL OR btrim("labeler_2") <> ''),
  ADD CONSTRAINT "annotation_result_labeler_3_not_blank_check" CHECK ("labeler_3" IS NULL OR btrim("labeler_3") <> ''),
  ADD CONSTRAINT "annotation_result_labeler_4_not_blank_check" CHECK ("labeler_4" IS NULL OR btrim("labeler_4") <> ''),
  ADD CONSTRAINT "annotation_result_labeler_5_not_blank_check" CHECK ("labeler_5" IS NULL OR btrim("labeler_5") <> '');

COMMENT ON COLUMN "annotation_result"."labeler_1" IS 'labeler_1 第 1 位标注员标签（临时宽表，账号 labeler_1 写入）';
COMMENT ON COLUMN "annotation_result"."labeler_2" IS 'labeler_2 第 2 位标注员标签（临时宽表，账号 labeler_2 写入）';
COMMENT ON COLUMN "annotation_result"."labeler_3" IS 'labeler_3 第 3 位标注员标签（临时宽表，账号 labeler_3 写入）';
COMMENT ON COLUMN "annotation_result"."labeler_4" IS 'labeler_4 第 4 位标注员标签（临时宽表，账号 labeler_4 写入）';
COMMENT ON COLUMN "annotation_result"."labeler_5" IS 'labeler_5 第 5 位标注员标签（临时宽表，账号 labeler_5 写入）';
COMMENT ON COLUMN "annotation_result"."labeler_1_at" IS 'labeler_1 首次写入时间（个人活动统计）';
COMMENT ON COLUMN "annotation_result"."labeler_2_at" IS 'labeler_2 首次写入时间（个人活动统计）';
COMMENT ON COLUMN "annotation_result"."labeler_3_at" IS 'labeler_3 首次写入时间（个人活动统计）';
COMMENT ON COLUMN "annotation_result"."labeler_4_at" IS 'labeler_4 首次写入时间（个人活动统计）';
COMMENT ON COLUMN "annotation_result"."labeler_5_at" IS 'labeler_5 首次写入时间（个人活动统计）';
