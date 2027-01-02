-- 模块：回滚姿态小集群（2027-01-02）
-- 职责：移除 data_pose 的集群外键/约束/索引与两列，再删除 pose_cluster 表。
-- 边界：保留 data_pose/data_video 及标注结果、计件与审计历史；仅回滚分组。
-- 关联：20270102151000_pose_clusters/migration.sql

DROP INDEX IF EXISTS "data_pose_cluster_id_idx";
ALTER TABLE "data_pose"
  DROP CONSTRAINT IF EXISTS "data_pose_cluster_id_cluster_seq_key",
  DROP CONSTRAINT IF EXISTS "data_pose_cluster_seq_check",
  DROP CONSTRAINT IF EXISTS "data_pose_cluster_fields_check",
  DROP CONSTRAINT IF EXISTS "data_pose_cluster_id_fkey",
  DROP COLUMN IF EXISTS "cluster_seq",
  DROP COLUMN IF EXISTS "cluster_id";
DROP TABLE IF EXISTS "pose_cluster";
