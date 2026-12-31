-- 模块：新增 role.vision_data 权限列并收紧二级权限（权限分级 · 2026-12-31）
-- 职责：为 role 表增加前端元数据显隐权限 vision_data（默认开启）；把查看进度 / 查看他人结果 / 导入切分三项二级权限统一收敛为仅 super_admin 为 true。
-- 边界：只改 role 表列与三行权限值，不改其他表、不动 user/data_pose/data_video；默认值 true 让 annotator/admin 元数据默认展开。
-- 关联：docs/adr/ADR-0016-权限分级与前端元数据权限及数据资产.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

ALTER TABLE "role" ADD COLUMN "vision_data" BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN "role"."vision_data" IS '可视化前端元数据：控制标注页当前片段元数据的显示/隐藏（前端展示权限）';

-- 二级权限写死仅超管：查看标注进度、查看他人结果、导入切分数据。
UPDATE "role"
SET
  "can_view_progress" = ("role_code" = 'super_admin'),
  "can_view_others_results" = ("role_code" = 'super_admin'),
  "can_import_split" = ("role_code" = 'super_admin');
