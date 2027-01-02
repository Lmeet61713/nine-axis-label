-- 模块：姿态小集群与窗口分组字段（姿态标注 · 2027-01-02）
-- 职责：新增 pose_cluster（按切分秒数 + 宠物体型 + 固定每 5 窗一组）与 data_pose.cluster_id/cluster_seq；按 (segment_seconds, pet_size) 分组、start_ms/video_id 顺序回填现有 227 窗。
-- 边界：旧/测试窗口可为空；追加切分只新增集群，不重排旧集群、不补旧短尾；不改五票/抄送/管理员终判/计件；本轮不做领取、租约或集群锁。
-- 关联：docs/adr/ADR-0032-姿态窗口小集群.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

CREATE TABLE "pose_cluster" (
  "cluster_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "segment_seconds" INTEGER NOT NULL,
  "pet_size" VARCHAR(8) NOT NULL,
  "cluster_no" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "pose_cluster_pkey" PRIMARY KEY ("cluster_id"),
  CONSTRAINT "pose_cluster_segment_seconds_check" CHECK ("segment_seconds" BETWEEN 1 AND 10),
  CONSTRAINT "pose_cluster_pet_size_check" CHECK ("pet_size" IN ('small', 'large')),
  CONSTRAINT "pose_cluster_cluster_no_check" CHECK ("cluster_no" >= 1),
  CONSTRAINT "pose_cluster_segment_seconds_pet_size_cluster_no_key" UNIQUE ("segment_seconds", "pet_size", "cluster_no")
);

COMMENT ON TABLE "pose_cluster" IS '姿态小集群（按秒数+体型分组，每 5 个连续窗口一组；用于导航与后续领取单位，不改变每窗五票）';
COMMENT ON COLUMN "pose_cluster"."cluster_id" IS '小集群 UUID 主键';
COMMENT ON COLUMN "pose_cluster"."segment_seconds" IS '切分秒数（1–10 的整数；同秒数+体型为一个方案）';
COMMENT ON COLUMN "pose_cluster"."pet_size" IS '宠物体型：small=小型，large=大型';
COMMENT ON COLUMN "pose_cluster"."cluster_no" IS '同方案内从 1 开始的集群序号；追加只增号，不重排';
COMMENT ON COLUMN "pose_cluster"."created_at" IS '集群创建时间';

ALTER TABLE "data_pose"
  ADD COLUMN "cluster_id" UUID,
  ADD COLUMN "cluster_seq" SMALLINT;

WITH ordered AS (
  SELECT dp.txt_id,
         dv.segment_seconds,
         dv.pet_size,
         row_number() OVER (PARTITION BY dv.segment_seconds, dv.pet_size ORDER BY dp.start_ms, dp.video_id) AS rn
  FROM "data_pose" dp
  JOIN "data_video" dv ON dv.video_id = dp.video_id
),
clusters AS (
  SELECT DISTINCT segment_seconds, pet_size, (((rn - 1) / 5) + 1)::integer AS cluster_no
  FROM ordered
)
INSERT INTO "pose_cluster" ("segment_seconds", "pet_size", "cluster_no")
SELECT segment_seconds, pet_size, cluster_no
FROM clusters
ORDER BY segment_seconds, pet_size, cluster_no;

WITH ordered AS (
  SELECT dp.txt_id,
         dv.segment_seconds,
         dv.pet_size,
         row_number() OVER (PARTITION BY dv.segment_seconds, dv.pet_size ORDER BY dp.start_ms, dp.video_id) AS rn
  FROM "data_pose" dp
  JOIN "data_video" dv ON dv.video_id = dp.video_id
)
UPDATE "data_pose" dp
SET "cluster_id" = pc.cluster_id,
    "cluster_seq" = (((o.rn - 1) % 5) + 1)::smallint
FROM ordered o
JOIN "pose_cluster" pc
  ON pc.segment_seconds = o.segment_seconds
 AND pc.pet_size = o.pet_size
 AND pc.cluster_no = (((o.rn - 1) / 5) + 1)::integer
WHERE dp.txt_id = o.txt_id;

ALTER TABLE "data_pose"
  ADD CONSTRAINT "data_pose_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "pose_cluster"("cluster_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "data_pose_cluster_fields_check" CHECK (("cluster_id" IS NULL) = ("cluster_seq" IS NULL)),
  ADD CONSTRAINT "data_pose_cluster_seq_check" CHECK ("cluster_seq" IS NULL OR "cluster_seq" BETWEEN 1 AND 5),
  ADD CONSTRAINT "data_pose_cluster_id_cluster_seq_key" UNIQUE ("cluster_id", "cluster_seq");

CREATE INDEX "data_pose_cluster_id_idx" ON "data_pose"("cluster_id");

COMMENT ON COLUMN "data_pose"."cluster_id" IS '所属姿态小集群 FK → pose_cluster.cluster_id；旧/测试窗口可为空';
COMMENT ON COLUMN "data_pose"."cluster_seq" IS '集群内窗口序号（1–5，按 start_ms/video_id 顺序）；与 cluster_id 同空同有';
