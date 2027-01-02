-- 模块：音频候选区间与五票结果两表（音频标注 · 2027-01-02）
-- 职责：新增 data_audio（模型候选区间/来源/映射分/embedding 空间）与 audio_result（仿姿态五票宽表 + 最终 label）；为两表建立共享审计触发器和中文 COMMENT。
-- 边界：不建 audio_source/audio_policy/音频任务表，不存永久切片，不存门控/分类输出；本轮只建表、导出通过 audio_result join data_audio；labeler_*_user_id 仅预留 FK。
-- 关联：docs/adr/ADR-0031-音频两表与候选区间切分.md、docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

CREATE TABLE "data_audio" (
  "audio_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "source" TEXT NOT NULL,
  "start_ms" INTEGER NOT NULL,
  "end_ms" INTEGER NOT NULL,
  "score" DOUBLE PRECISION NOT NULL,
  "embedding_space" VARCHAR(8) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "data_audio_pkey" PRIMARY KEY ("audio_id"),
  CONSTRAINT "data_audio_source_check" CHECK (btrim("source") <> ''),
  CONSTRAINT "data_audio_segment_check" CHECK ("start_ms" >= 0 AND "end_ms" > "start_ms"),
  CONSTRAINT "data_audio_score_check" CHECK ("score" >= 0 AND "score" <= 1),
  CONSTRAINT "data_audio_embedding_space_check" CHECK ("embedding_space" IN ('base', 'tuned')),
  CONSTRAINT "data_audio_source_start_ms_end_ms_embedding_space_key" UNIQUE ("source", "start_ms", "end_ms", "embedding_space")
);

CREATE INDEX "data_audio_source_idx" ON "data_audio"("source");
CREATE INDEX "data_audio_embedding_space_score_idx" ON "data_audio"("embedding_space", "score");

COMMENT ON TABLE "data_audio" IS '音频候选区间表（模型按 embedding 相似度找到的待标注区间；整段源文件流式读取，不存永久切片）';
COMMENT ON COLUMN "data_audio"."audio_id" IS '音频候选区间 UUID 主键（导出 audio_id）';
COMMENT ON COLUMN "data_audio"."source" IS '源视频/音频文件受管路径（不复制原件，不存永久切片）';
COMMENT ON COLUMN "data_audio"."start_ms" IS '候选区间起始毫秒（含；导出为 segment_at）';
COMMENT ON COLUMN "data_audio"."end_ms" IS '候选区间结束毫秒（不含；导出为 segment_end）';
COMMENT ON COLUMN "data_audio"."score" IS '候选区间相似度映射分（(S+1)/2，0–1；仅用于筛选/展示，不是真值）';
COMMENT ON COLUMN "data_audio"."embedding_space" IS '相似度所用 embedding 空间：base=冻结 BEATs，tuned=微调狗头；两空间不混算';
COMMENT ON COLUMN "data_audio"."created_at" IS '候选区间写入时间';

CREATE TABLE "audio_result" (
  "audio_id" UUID NOT NULL,
  "labeler_1" VARCHAR(20),
  "labeler_2" VARCHAR(20),
  "labeler_3" VARCHAR(20),
  "labeler_4" VARCHAR(20),
  "labeler_5" VARCHAR(20),
  "labeler_1_user_id" UUID,
  "labeler_2_user_id" UUID,
  "labeler_3_user_id" UUID,
  "labeler_4_user_id" UUID,
  "labeler_5_user_id" UUID,
  "label" VARCHAR(20),
  CONSTRAINT "audio_result_pkey" PRIMARY KEY ("audio_id"),
  CONSTRAINT "audio_result_audio_id_fkey" FOREIGN KEY ("audio_id") REFERENCES "data_audio"("audio_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_1_user_id_fkey" FOREIGN KEY ("labeler_1_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_2_user_id_fkey" FOREIGN KEY ("labeler_2_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_3_user_id_fkey" FOREIGN KEY ("labeler_3_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_4_user_id_fkey" FOREIGN KEY ("labeler_4_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_5_user_id_fkey" FOREIGN KEY ("labeler_5_user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "audio_result_labeler_1_check" CHECK (("labeler_1" IS NULL AND "labeler_1_user_id" IS NULL) OR ("labeler_1" IS NOT NULL AND btrim("labeler_1") <> '' AND "labeler_1_user_id" IS NOT NULL)),
  CONSTRAINT "audio_result_labeler_2_check" CHECK (("labeler_2" IS NULL AND "labeler_2_user_id" IS NULL) OR ("labeler_2" IS NOT NULL AND btrim("labeler_2") <> '' AND "labeler_2_user_id" IS NOT NULL)),
  CONSTRAINT "audio_result_labeler_3_check" CHECK (("labeler_3" IS NULL AND "labeler_3_user_id" IS NULL) OR ("labeler_3" IS NOT NULL AND btrim("labeler_3") <> '' AND "labeler_3_user_id" IS NOT NULL)),
  CONSTRAINT "audio_result_labeler_4_check" CHECK (("labeler_4" IS NULL AND "labeler_4_user_id" IS NULL) OR ("labeler_4" IS NOT NULL AND btrim("labeler_4") <> '' AND "labeler_4_user_id" IS NOT NULL)),
  CONSTRAINT "audio_result_labeler_5_check" CHECK (("labeler_5" IS NULL AND "labeler_5_user_id" IS NULL) OR ("labeler_5" IS NOT NULL AND btrim("labeler_5") <> '' AND "labeler_5_user_id" IS NOT NULL)),
  CONSTRAINT "audio_result_label_check" CHECK ("label" IS NULL OR btrim("label") <> '')
);

CREATE INDEX "audio_result_labeler_1_user_id_idx" ON "audio_result"("labeler_1_user_id");
CREATE INDEX "audio_result_labeler_2_user_id_idx" ON "audio_result"("labeler_2_user_id");
CREATE INDEX "audio_result_labeler_3_user_id_idx" ON "audio_result"("labeler_3_user_id");
CREATE INDEX "audio_result_labeler_4_user_id_idx" ON "audio_result"("labeler_4_user_id");
CREATE INDEX "audio_result_labeler_5_user_id_idx" ON "audio_result"("labeler_5_user_id");
CREATE INDEX "audio_result_label_idx" ON "audio_result"("label");

COMMENT ON TABLE "audio_result" IS '音频标注结果宽表（一音频候选一行；五票原始标签 + 对应标注人 + 当前最终 label；仿姿态标注，本轮只建表）';
COMMENT ON COLUMN "audio_result"."audio_id" IS '音频候选区间 ID（主键兼 FK → data_audio.audio_id）';
COMMENT ON COLUMN "audio_result"."labeler_1" IS '五票原始标签之一（槽位1；建议标签如犬吠/低吼/呜咽/尖细叫声）';
COMMENT ON COLUMN "audio_result"."labeler_2" IS '五票原始标签之一（槽位2；建议标签如犬吠/低吼/呜咽/尖细叫声）';
COMMENT ON COLUMN "audio_result"."labeler_3" IS '五票原始标签之一（槽位3；建议标签如犬吠/低吼/呜咽/尖细叫声）';
COMMENT ON COLUMN "audio_result"."labeler_4" IS '五票原始标签之一（槽位4；建议标签如犬吠/低吼/呜咽/尖细叫声）';
COMMENT ON COLUMN "audio_result"."labeler_5" IS '五票原始标签之一（槽位5；建议标签如犬吠/低吼/呜咽/尖细叫声）';
COMMENT ON COLUMN "audio_result"."labeler_1_user_id" IS '槽位1标注人 user_id（FK → user；与标签同空同有）';
COMMENT ON COLUMN "audio_result"."labeler_2_user_id" IS '槽位2标注人 user_id（FK → user；与标签同空同有）';
COMMENT ON COLUMN "audio_result"."labeler_3_user_id" IS '槽位3标注人 user_id（FK → user；与标签同空同有）';
COMMENT ON COLUMN "audio_result"."labeler_4_user_id" IS '槽位4标注人 user_id（FK → user；与标签同空同有）';
COMMENT ON COLUMN "audio_result"."labeler_5_user_id" IS '槽位5标注人 user_id（FK → user；与标签同空同有）';
COMMENT ON COLUMN "audio_result"."label" IS '当前最终标签（下游导出 label；未定稿为 NULL；不替代五票原始列）';

CREATE OR REPLACE FUNCTION "record_audio_audit"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor UUID := NULLIF(current_setting('app.actor_user_id', true), '')::uuid;
  v_old JSONB;
  v_new JSONB;
  v_entity_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := to_jsonb(NEW);
    v_entity_id := v_new->>'audio_id';
  ELSIF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
    v_entity_id := v_new->>'audio_id';
  ELSE
    v_old := to_jsonb(OLD);
    v_entity_id := v_old->>'audio_id';
  END IF;
  INSERT INTO "audit_log" ("entity_type", "entity_id", "action", "old_row", "new_row", "actor_user_id", "db_user")
  VALUES (TG_TABLE_NAME, v_entity_id, TG_OP, v_old, v_new, v_actor, current_user::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "data_audio_audit"
AFTER INSERT OR UPDATE OR DELETE ON "data_audio"
FOR EACH ROW EXECUTE FUNCTION "record_audio_audit"();

CREATE TRIGGER "audio_result_audit"
AFTER INSERT OR UPDATE OR DELETE ON "audio_result"
FOR EACH ROW EXECUTE FUNCTION "record_audio_audit"();
