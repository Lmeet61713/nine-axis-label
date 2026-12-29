-- 模块：data 更名 data_pose，并建立窗口与视频的逻辑关联（2026-12-28）
-- 职责：把 data 表改名为 data_pose，新增必填唯一外键 video_id → data_video.video_id，新增 data_video.materialized 标记；同步重命名 data 的主键与 CHECK 约束。
-- 边界：不合并 data_video，不改 annotation_result.data_id 列名；当前 data/data_video 已清空，出现业务数据时本迁移的必填 video_id 需人工处理。
-- 关联：docs/adr/ADR-0015；apps/api/prisma/schema.prisma。

ALTER TABLE "data" RENAME TO "data_pose";

ALTER TABLE "data_pose" RENAME CONSTRAINT "data_pkey" TO "data_pose_pkey";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_source_table_not_blank_check" TO "data_pose_source_table_not_blank_check";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_video_url_not_blank_check" TO "data_pose_video_url_not_blank_check";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_time_range_check" TO "data_pose_time_range_check";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "data_pose") THEN
    RAISE EXCEPTION 'data_pose must be empty before adding required video_id';
  END IF;
END
$$;

ALTER TABLE "data_pose" ADD COLUMN "video_id" INTEGER NOT NULL;
CREATE UNIQUE INDEX "data_pose_video_id_key" ON "data_pose"("video_id");
ALTER TABLE "data_pose"
  ADD CONSTRAINT "data_pose_video_id_fkey"
  FOREIGN KEY ("video_id") REFERENCES "data_video"("video_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "data_video" ADD COLUMN "materialized" BOOLEAN NOT NULL DEFAULT true;
