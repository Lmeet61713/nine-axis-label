-- 模块：普通管理员默认开启标注权限（权限口径修正 · 2027-01-01）
-- 职责：把 role 表中 admin 的 can_label 置为 true（普通管理员也可标注，受超管权限开关管理）。
-- 边界：只更新 role.can_label 一行值；不改其他权限列、不改用户与业务表；超管仍可通过权限页关闭。
-- 关联：docs/adr/ADR-0020-普通管理员默认具备标注权限.md、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

UPDATE "role" SET "can_label" = true WHERE "role_code" = 'admin';
