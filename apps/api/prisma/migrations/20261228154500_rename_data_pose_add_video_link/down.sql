-- 模块：data_pose 更名与 video_id 关联回滚脚本
-- 职责：在 data_pose 为空时移除 data_pose.video_id、data_video.materialized，恢复旧约束名并把表改回 data。
-- 边界：只用于尚无新业务数据时回退；有业务行时拒绝回退，不自动删数据、不恢复已清理的旧测试切片。
-- 关联：同目录 migration.sql。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "data_pose") THEN
    RAISE EXCEPTION 'refusing rollback: data_pose is not empty';
  END IF;
END
$$;

ALTER TABLE "data_pose" DROP CONSTRAINT "data_pose_video_id_fkey";
DROP INDEX "data_pose_video_id_key";
ALTER TABLE "data_pose" DROP COLUMN "video_id";

ALTER TABLE "data_video" DROP COLUMN "materialized";

ALTER TABLE "data_pose" RENAME CONSTRAINT "data_pose_pkey" TO "data_pkey";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_pose_source_table_not_blank_check" TO "data_source_table_not_blank_check";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_pose_video_url_not_blank_check" TO "data_video_url_not_blank_check";
ALTER TABLE "data_pose" RENAME CONSTRAINT "data_pose_time_range_check" TO "data_time_range_check";
ALTER TABLE "data_pose" RENAME TO "data";
