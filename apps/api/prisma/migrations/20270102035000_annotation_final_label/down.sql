-- 模块：回滚 annotation_result.label 最终标签迁移（手工回滚，不由 Prisma 自动执行）
-- 职责：仅删除导出查询索引；保留已回填/应用写入的 label 最终标签，避免回滚时丢失最终值。
-- 边界：如需恢复旧兼容 label 语义，应先备份并由人工决定是否清空，不能自动删除最终标签。

DROP INDEX IF EXISTS "annotation_result_label_idx";