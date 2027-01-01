-- 模块：查看他人结果权限调整（权限分级 · 2027-01-02）
-- 职责：把 role.admin.can_view_others_results 置为 true（普通管理员默认查看他人标注结果），标注员保持 false、超管保持 true；配合权限接口把该权限从二级固定改为一级可开关。
-- 边界：只更新角色种子权限值；不改表结构、不新增权限列，不改用户、标注结果、管理员终判或审计数据。
-- 关联：docs/adr/ADR-0025-查看他人结果改为一级可配置权限.md、docs/数据模型对齐.md、apps/api/src/routes/roles.ts。

UPDATE "role"
SET "can_view_others_results" = true
WHERE "role_code" = 'admin';
