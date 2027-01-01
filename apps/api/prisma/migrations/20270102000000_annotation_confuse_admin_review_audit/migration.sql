-- 模块：标注五人众数抄送、管理员终判、权限与共享审计（标注并发 · 2027-01-02）
-- 职责：role 增加 can_handle_confuse（admin/super_admin 默认开）；annotation_result 增加 is_confuse/confuse_at 与五个最近修改时间并回填；新增 admin_annotation_result 与单张 audit_log，并为标注/管理员终判建审计触发器和不可改删保护。
-- 边界：不改五列宽表结构、不改 data_pose/data_video；不新增音频表；admin 表暂只由服务端写 label_type=0；审计只覆盖标注与管理员终判。
-- 关联：docs/adr/ADR-0021、ADR-0022、ADR-0023、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

ALTER TABLE "role"
  ADD COLUMN "can_handle_confuse" BOOLEAN NOT NULL DEFAULT false;

UPDATE "role"
SET "can_handle_confuse" = true
WHERE "role_code" IN ('admin', 'super_admin');

COMMENT ON COLUMN "role"."can_handle_confuse" IS '处理抄送标注权限（一级可开关；超管固定开启）';

ALTER TABLE "annotation_result"
  ADD COLUMN "is_confuse" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "confuse_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_1_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_2_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_3_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_4_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "labeler_5_updated_at" TIMESTAMPTZ(6);

UPDATE "annotation_result"
SET "labeler_1_updated_at" = "labeler_1_at",
    "labeler_2_updated_at" = "labeler_2_at",
    "labeler_3_updated_at" = "labeler_3_at",
    "labeler_4_updated_at" = "labeler_4_at",
    "labeler_5_updated_at" = "labeler_5_at";

-- 回填历史上已满 5 票且最高众数不大于 2 的结果，使其进入待办。
WITH vote_counts AS (
  SELECT ar.result_id,
         (SELECT max(c) FROM (
            SELECT count(*) AS c
            FROM (VALUES (ar.labeler_1), (ar.labeler_2), (ar.labeler_3), (ar.labeler_4), (ar.labeler_5)) AS v(label)
            GROUP BY v.label
          ) grouped) AS max_count
  FROM "annotation_result" ar
  WHERE ar.labeler_1 IS NOT NULL
    AND ar.labeler_2 IS NOT NULL
    AND ar.labeler_3 IS NOT NULL
    AND ar.labeler_4 IS NOT NULL
    AND ar.labeler_5 IS NOT NULL
)
UPDATE "annotation_result" ar
SET "is_confuse" = true,
    "confuse_at" = GREATEST(ar.labeler_1_at, ar.labeler_2_at, ar.labeler_3_at, ar.labeler_4_at, ar.labeler_5_at)
FROM vote_counts vc
WHERE ar.result_id = vc.result_id
  AND vc.max_count <= 2;

ALTER TABLE "annotation_result"
  ADD CONSTRAINT "annotation_result_labeler_1_updated_check" CHECK (("labeler_1" IS NULL) = ("labeler_1_updated_at" IS NULL)),
  ADD CONSTRAINT "annotation_result_labeler_2_updated_check" CHECK (("labeler_2" IS NULL) = ("labeler_2_updated_at" IS NULL)),
  ADD CONSTRAINT "annotation_result_labeler_3_updated_check" CHECK (("labeler_3" IS NULL) = ("labeler_3_updated_at" IS NULL)),
  ADD CONSTRAINT "annotation_result_labeler_4_updated_check" CHECK (("labeler_4" IS NULL) = ("labeler_4_updated_at" IS NULL)),
  ADD CONSTRAINT "annotation_result_labeler_5_updated_check" CHECK (("labeler_5" IS NULL) = ("labeler_5_updated_at" IS NULL)),
  ADD CONSTRAINT "annotation_result_confuse_check" CHECK (
    (("is_confuse" = true AND "confuse_at" IS NOT NULL) OR ("is_confuse" = false AND "confuse_at" IS NULL))
    AND (
      "is_confuse" = false
      OR (
        "labeler_1" IS NOT NULL AND "labeler_2" IS NOT NULL AND "labeler_3" IS NOT NULL
        AND "labeler_4" IS NOT NULL AND "labeler_5" IS NOT NULL
      )
    )
  );

CREATE INDEX "annotation_result_confuse_pending_idx"
  ON "annotation_result" ("confuse_at")
  WHERE "is_confuse" = true;

CREATE TABLE "admin_annotation_result" (
  "admin_result_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "label_type" SMALLINT NOT NULL DEFAULT 0,
  "source_id" TEXT NOT NULL,
  "final_label" VARCHAR(100) NOT NULL,
  "handled_by_user_id" UUID NOT NULL,
  "handled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "admin_annotation_result_pkey" PRIMARY KEY ("admin_result_id"),
  CONSTRAINT "admin_annotation_result_label_type_check" CHECK ("label_type" IN (0, 1)),
  CONSTRAINT "admin_annotation_result_final_label_check" CHECK (btrim("final_label") <> ''),
  CONSTRAINT "admin_annotation_result_label_type_source_id_key" UNIQUE ("label_type", "source_id"),
  CONSTRAINT "admin_annotation_result_handled_by_user_id_fkey" FOREIGN KEY ("handled_by_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "admin_annotation_result_handled_by_user_id_idx" ON "admin_annotation_result"("handled_by_user_id");
CREATE INDEX "admin_annotation_result_handled_at_idx" ON "admin_annotation_result"("handled_at");

COMMENT ON TABLE "admin_annotation_result" IS '普通管理员终判专属表（姿态/音频共享，不改五票）';
COMMENT ON COLUMN "admin_annotation_result"."label_type" IS '标注类型：0=姿态，1=音频（预留）';
COMMENT ON COLUMN "admin_annotation_result"."source_id" IS '来源数据编号：姿态为 annotation_result.data_id/data_pose.txt_id；音频未来为音频来源编号';
COMMENT ON COLUMN "admin_annotation_result"."final_label" IS '管理员终判标签';

CREATE TABLE "audit_log" (
  "audit_id" BIGSERIAL NOT NULL,
  "entity_type" VARCHAR(64) NOT NULL,
  "entity_id" TEXT NOT NULL,
  "action" VARCHAR(16) NOT NULL,
  "old_row" JSONB,
  "new_row" JSONB,
  "actor_user_id" UUID,
  "db_user" TEXT NOT NULL DEFAULT current_user::text,
  "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "audit_log_pkey" PRIMARY KEY ("audit_id"),
  CONSTRAINT "audit_log_action_check" CHECK ("action" IN ('INSERT', 'UPDATE', 'DELETE'))
);

CREATE INDEX "audit_log_entity_idx" ON "audit_log" ("entity_type", "entity_id", "changed_at");
CREATE INDEX "audit_log_changed_at_idx" ON "audit_log" ("changed_at");

COMMENT ON TABLE "audit_log" IS '标注结果与管理员终判的共享只增审计表（不按模块分表）';
COMMENT ON COLUMN "audit_log"."actor_user_id" IS '应用事务内设置的 actor；直接改库时为空；不建 FK 以保留已删账号历史';

CREATE OR REPLACE FUNCTION "record_annotation_audit"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor UUID := NULLIF(current_setting('app.actor_user_id', true), '')::uuid;
  v_old JSONB;
  v_new JSONB;
  v_entity_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := to_jsonb(NEW);
    v_entity_id := COALESCE(v_new->>'result_id', v_new->>'admin_result_id');
  ELSIF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
    v_entity_id := COALESCE(v_new->>'result_id', v_new->>'admin_result_id');
  ELSE
    v_old := to_jsonb(OLD);
    v_entity_id := COALESCE(v_old->>'result_id', v_old->>'admin_result_id');
  END IF;
  INSERT INTO "audit_log" ("entity_type", "entity_id", "action", "old_row", "new_row", "actor_user_id", "db_user")
  VALUES (TG_TABLE_NAME, v_entity_id, TG_OP, v_old, v_new, v_actor, current_user::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "annotation_result_audit"
AFTER INSERT OR UPDATE OR DELETE ON "annotation_result"
FOR EACH ROW EXECUTE FUNCTION "record_annotation_audit"();

CREATE TRIGGER "admin_annotation_result_audit"
AFTER INSERT OR UPDATE OR DELETE ON "admin_annotation_result"
FOR EACH ROW EXECUTE FUNCTION "record_annotation_audit"();

CREATE OR REPLACE FUNCTION "reject_audit_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

CREATE TRIGGER "audit_log_no_update_delete"
BEFORE UPDATE OR DELETE ON "audit_log"
FOR EACH ROW EXECUTE FUNCTION "reject_audit_mutation"();

CREATE TRIGGER "audit_log_no_truncate"
BEFORE TRUNCATE ON "audit_log"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_audit_mutation"();