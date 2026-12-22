-- 模块：五表最小核心模型基线迁移（role / user / data / annotation_result / salary_counter）
-- 职责：创建角色权限、账号、切分数据、单标注人结果与纯计数表，写入 3 个系统角色种子与核心约束。
-- 边界：不含登录会话、审计、集群、5 人标注、审核、返工、金额薪资等后续表；本迁移为干净基线，不兼容旧 T03b-1 六表。
-- 关联：docs/数据模型对齐.md；docs/adr/ADR-0008-首期五表最小核心模型.md。

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('active', 'disabled');

-- CreateTable
CREATE TABLE "role" (
    "role_id" SMALLINT NOT NULL,
    "role_code" VARCHAR(20) NOT NULL,
    "role_name" VARCHAR(32) NOT NULL,
    "can_label" BOOLEAN NOT NULL DEFAULT false,
    "can_view_progress" BOOLEAN NOT NULL DEFAULT false,
    "can_view_others_results" BOOLEAN NOT NULL DEFAULT false,
    "can_import_split" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "role_pkey" PRIMARY KEY ("role_id")
);

-- CreateTable
CREATE TABLE "user" (
    "user_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" VARCHAR(64) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "role_id" SMALLINT NOT NULL,
    "status" "user_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "data" (
    "txt_id" VARCHAR(64) NOT NULL,
    "source_table" VARCHAR(128) NOT NULL,
    "start_ms" BIGINT NOT NULL,
    "end_ms" BIGINT NOT NULL,
    "video_url" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_pkey" PRIMARY KEY ("txt_id")
);

-- CreateTable
CREATE TABLE "annotation_result" (
    "result_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "data_id" VARCHAR(64) NOT NULL,
    "annotator_id" UUID NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "annotated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "annotation_result_pkey" PRIMARY KEY ("result_id")
);

-- CreateTable
CREATE TABLE "salary_counter" (
    "user_id" UUID NOT NULL,
    "annotated_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salary_counter_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "role_role_code_key" ON "role"("role_code");

-- CreateIndex
CREATE UNIQUE INDEX "user_username_key" ON "user"("username");

-- CreateIndex
CREATE UNIQUE INDEX "user_username_lower_unique" ON "user"(lower("username"));

-- CreateIndex
CREATE INDEX "user_role_id_idx" ON "user"("role_id");

-- CreateIndex
CREATE INDEX "user_status_idx" ON "user"("status");

-- CreateIndex
CREATE UNIQUE INDEX "annotation_result_data_id_key" ON "annotation_result"("data_id");

-- CreateIndex
CREATE INDEX "annotation_result_annotator_id_idx" ON "annotation_result"("annotator_id");

-- CreateIndex
CREATE INDEX "annotation_result_annotated_at_idx" ON "annotation_result"("annotated_at");

-- AddForeignKey
ALTER TABLE "user" ADD CONSTRAINT "user_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("role_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annotation_result" ADD CONSTRAINT "annotation_result_data_id_fkey" FOREIGN KEY ("data_id") REFERENCES "data"("txt_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annotation_result" ADD CONSTRAINT "annotation_result_annotator_id_fkey" FOREIGN KEY ("annotator_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_counter" ADD CONSTRAINT "salary_counter_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================
-- 自定义数据库级约束（Prisma schema 原生不表达）
-- ============================================================

ALTER TABLE "role"
  ADD CONSTRAINT "role_code_allowed_check"
  CHECK ("role_code" IN ('annotator', 'admin', 'super_admin'));

ALTER TABLE "user"
  ADD CONSTRAINT "user_username_not_blank_check" CHECK (btrim("username") <> ''),
  ADD CONSTRAINT "user_password_hash_not_blank_check" CHECK (btrim("password_hash") <> ''),
  ADD CONSTRAINT "user_display_name_not_blank_check" CHECK (btrim("display_name") <> '');

ALTER TABLE "data"
  ADD CONSTRAINT "data_source_table_not_blank_check" CHECK (btrim("source_table") <> ''),
  ADD CONSTRAINT "data_video_url_not_blank_check" CHECK (btrim("video_url") <> ''),
  ADD CONSTRAINT "data_time_range_check" CHECK ("end_ms" > "start_ms");

ALTER TABLE "annotation_result"
  ADD CONSTRAINT "annotation_result_label_not_blank_check" CHECK (btrim("label") <> '');

ALTER TABLE "salary_counter"
  ADD CONSTRAINT "salary_counter_nonnegative_check" CHECK ("annotated_count" >= 0);

-- ============================================================
-- 系统角色种子（权限位：can_label / can_view_progress / can_view_others_results / can_import_split）
-- ============================================================

INSERT INTO "role" (
  "role_id", "role_code", "role_name",
  "can_label", "can_view_progress", "can_view_others_results", "can_import_split"
) VALUES
  (1, 'annotator', '标注员', true, false, false, false),
  (2, 'admin', '管理员', false, true, false, false),
  (3, 'super_admin', '超级管理员', true, true, true, true);
