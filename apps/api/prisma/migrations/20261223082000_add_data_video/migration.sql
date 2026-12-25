-- 模块：离线切片元数据表 data_video（ADR-0009）
-- 职责：保存每个切分小视频的自增 ID、原视频名、起止秒数、本地路径、URL、宠物体型与窗口秒数。
-- 边界：只做切片元数据，不存任务状态、操作者、时间戳等额外字段；不改动原有五表。

CREATE TABLE "data_video" (
    "video_id" SERIAL NOT NULL,
    "raw_video" VARCHAR(255) NOT NULL,
    "start_seconds" DOUBLE PRECISION NOT NULL,
    "end_seconds" DOUBLE PRECISION NOT NULL,
    "file_path" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "pet_size" VARCHAR(8) NOT NULL,
    "segment_seconds" INTEGER NOT NULL,
    CONSTRAINT "data_video_pkey" PRIMARY KEY ("video_id")
);

CREATE INDEX "data_video_raw_video_idx" ON "data_video"("raw_video");

ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_pet_size_check" CHECK ("pet_size" IN ('small', 'large'));
ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_segment_seconds_check" CHECK ("segment_seconds" BETWEEN 1 AND 10);
ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_time_range_check" CHECK ("start_seconds" >= 0 AND "end_seconds" > "start_seconds");
ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_raw_video_not_blank_check" CHECK (btrim("raw_video") <> '');
ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_file_path_not_blank_check" CHECK (btrim("file_path") <> '');
ALTER TABLE "data_video"
  ADD CONSTRAINT "data_video_url_not_blank_check" CHECK (btrim("url") <> '');
