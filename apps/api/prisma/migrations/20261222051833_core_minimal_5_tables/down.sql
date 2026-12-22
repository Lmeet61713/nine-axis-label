-- 模块：五表最小核心模型回滚脚本
-- 职责：按外键依赖逆序删除 salary_counter / annotation_result / data / user / role 与 user_status 枚举。
-- 边界：只回滚本迁移；不恢复旧 T03b-1 六表（旧 schema/migration 已备份在仓库外）。
-- 关联：同目录 migration.sql；docs/数据模型对齐.md。

DROP TABLE IF EXISTS "salary_counter";
DROP TABLE IF EXISTS "annotation_result";
DROP TABLE IF EXISTS "data";
DROP TABLE IF EXISTS "user";
DROP TABLE IF EXISTS "role";

DROP TYPE IF EXISTS "user_status";
