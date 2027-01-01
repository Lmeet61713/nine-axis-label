-- 模块：annotation_result 补充 labeler_1..5_user_id 追责字段（多标注员结果列 · 2027-01-01）
-- 职责：为 5 个标注结果列各增加不可变的标注人 user_id（UUID，FK → user.user_id, ON DELETE RESTRICT）及索引；按固定账号 labeler_N 回填现有结果；加“标签 / 时间 / 标注人三者同空同有”的一致性 CHECK。
-- 边界：只扩展 annotation_result，不改 data_pose/data_video；不改变固定账号↔列映射与写入逻辑；旧 annotator_id/label 保留。
-- 关联：docs/adr/ADR-0018-标注结果列补充user_id追责字段.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma、apps/api/src/auth/labelerSlot.ts。

ALTER TABLE "annotation_result"
  ADD COLUMN "labeler_1_user_id" UUID,
  ADD COLUMN "labeler_2_user_id" UUID,
  ADD COLUMN "labeler_3_user_id" UUID,
  ADD COLUMN "labeler_4_user_id" UUID,
  ADD COLUMN "labeler_5_user_id" UUID;

-- 回填现有结果：当前固定账号 labeler_N 与列 labeler_N 对应。
UPDATE "annotation_result" AS ar
SET "labeler_1_user_id" = u."user_id"
FROM "user" AS u
WHERE u."username" = 'labeler_1' AND ar."labeler_1" IS NOT NULL AND ar."labeler_1_user_id" IS NULL;
UPDATE "annotation_result" AS ar
SET "labeler_2_user_id" = u."user_id"
FROM "user" AS u
WHERE u."username" = 'labeler_2' AND ar."labeler_2" IS NOT NULL AND ar."labeler_2_user_id" IS NULL;
UPDATE "annotation_result" AS ar
SET "labeler_3_user_id" = u."user_id"
FROM "user" AS u
WHERE u."username" = 'labeler_3' AND ar."labeler_3" IS NOT NULL AND ar."labeler_3_user_id" IS NULL;
UPDATE "annotation_result" AS ar
SET "labeler_4_user_id" = u."user_id"
FROM "user" AS u
WHERE u."username" = 'labeler_4' AND ar."labeler_4" IS NOT NULL AND ar."labeler_4_user_id" IS NULL;
UPDATE "annotation_result" AS ar
SET "labeler_5_user_id" = u."user_id"
FROM "user" AS u
WHERE u."username" = 'labeler_5' AND ar."labeler_5" IS NOT NULL AND ar."labeler_5_user_id" IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "annotation_result"
    WHERE ("labeler_1" IS NOT NULL AND "labeler_1_user_id" IS NULL)
       OR ("labeler_2" IS NOT NULL AND "labeler_2_user_id" IS NULL)
       OR ("labeler_3" IS NOT NULL AND "labeler_3_user_id" IS NULL)
       OR ("labeler_4" IS NOT NULL AND "labeler_4_user_id" IS NULL)
       OR ("labeler_5" IS NOT NULL AND "labeler_5_user_id" IS NULL)
  ) THEN
    RAISE EXCEPTION 'annotation_result 存在无法回填 user_id 的 labeler 结果，请先补齐对应 labeler_N 账号';
  END IF;
END $$;

ALTER TABLE "annotation_result"
  ADD CONSTRAINT "annotation_result_labeler_1_user_id_fkey" FOREIGN KEY ("labeler_1_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "annotation_result_labeler_2_user_id_fkey" FOREIGN KEY ("labeler_2_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "annotation_result_labeler_3_user_id_fkey" FOREIGN KEY ("labeler_3_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "annotation_result_labeler_4_user_id_fkey" FOREIGN KEY ("labeler_4_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "annotation_result_labeler_5_user_id_fkey" FOREIGN KEY ("labeler_5_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "annotation_result_labeler_1_user_id_idx" ON "annotation_result"("labeler_1_user_id");
CREATE INDEX "annotation_result_labeler_2_user_id_idx" ON "annotation_result"("labeler_2_user_id");
CREATE INDEX "annotation_result_labeler_3_user_id_idx" ON "annotation_result"("labeler_3_user_id");
CREATE INDEX "annotation_result_labeler_4_user_id_idx" ON "annotation_result"("labeler_4_user_id");
CREATE INDEX "annotation_result_labeler_5_user_id_idx" ON "annotation_result"("labeler_5_user_id");

ALTER TABLE "annotation_result"
  ADD CONSTRAINT "annotation_result_labeler_1_trace_check" CHECK ((("labeler_1" IS NULL) = ("labeler_1_at" IS NULL)) AND (("labeler_1" IS NULL) = ("labeler_1_user_id" IS NULL))),
  ADD CONSTRAINT "annotation_result_labeler_2_trace_check" CHECK ((("labeler_2" IS NULL) = ("labeler_2_at" IS NULL)) AND (("labeler_2" IS NULL) = ("labeler_2_user_id" IS NULL))),
  ADD CONSTRAINT "annotation_result_labeler_3_trace_check" CHECK ((("labeler_3" IS NULL) = ("labeler_3_at" IS NULL)) AND (("labeler_3" IS NULL) = ("labeler_3_user_id" IS NULL))),
  ADD CONSTRAINT "annotation_result_labeler_4_trace_check" CHECK ((("labeler_4" IS NULL) = ("labeler_4_at" IS NULL)) AND (("labeler_4" IS NULL) = ("labeler_4_user_id" IS NULL))),
  ADD CONSTRAINT "annotation_result_labeler_5_trace_check" CHECK ((("labeler_5" IS NULL) = ("labeler_5_at" IS NULL)) AND (("labeler_5" IS NULL) = ("labeler_5_user_id" IS NULL)));

COMMENT ON COLUMN "annotation_result"."labeler_1_user_id" IS 'labeler_1 标注人 user_id（工资/追责，不可变 UUID）';
COMMENT ON COLUMN "annotation_result"."labeler_2_user_id" IS 'labeler_2 标注人 user_id（工资/追责，不可变 UUID）';
COMMENT ON COLUMN "annotation_result"."labeler_3_user_id" IS 'labeler_3 标注人 user_id（工资/追责，不可变 UUID）';
COMMENT ON COLUMN "annotation_result"."labeler_4_user_id" IS 'labeler_4 标注人 user_id（工资/追责，不可变 UUID）';
COMMENT ON COLUMN "annotation_result"."labeler_5_user_id" IS 'labeler_5 标注人 user_id（工资/追责，不可变 UUID）';
