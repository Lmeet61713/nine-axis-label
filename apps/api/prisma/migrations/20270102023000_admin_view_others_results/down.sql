-- 模块：回滚查看他人结果权限调整（手工回滚，不由 Prisma 自动执行）
-- 职责：把 role.admin.can_view_others_results 恢复为 false（标注员保持 false、超管保持 true）。
-- 边界：只回滚该权限值；不删除任何用户、标注、终判或审计数据。

UPDATE "role"
SET "can_view_others_results" = false
WHERE "role_code" = 'admin';
