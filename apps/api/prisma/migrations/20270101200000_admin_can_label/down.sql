-- 模块：回滚普通管理员默认标注权限（权限口径修正 · 2027-01-01）
-- 职责：把 role 表中 admin 的 can_label 恢复为 false（迁移前的旧口径）。
-- 边界：只恢复 role.can_label 一行值；不改其他权限列与业务表。
-- 关联：同目录 migration.sql、docs/adr/ADR-0020-普通管理员默认具备标注权限.md。

UPDATE "role" SET "can_label" = false WHERE "role_code" = 'admin';
