-- 模块：回滚 role.vision_data 与二级权限收敛（权限分级 · 2026-12-31）
-- 职责：删除 role.vision_data 列，并把迁移时改动的 admin.can_view_progress 恢复为迁移前的 true。
-- 边界：仅回滚本次迁移的列与权限值；不触碰其他表与数据。
-- 关联：同目录 migration.sql、apps/api/prisma/schema.prisma。

UPDATE "role"
SET "can_view_progress" = true
WHERE "role_code" = 'admin';

ALTER TABLE "role" DROP COLUMN "vision_data";
