-- 模块：回滚音频两表（2027-01-02）
-- 职责：删除 audio_result/data_audio 的审计触发器、审计函数与两张表。
-- 边界：不删除 audit_log 中已产生的历史审计记录；不回滚模型文件或应用代码。
-- 关联：20270102150000_audio_two_tables/migration.sql

DROP TRIGGER IF EXISTS "audio_result_audit" ON "audio_result";
DROP TRIGGER IF EXISTS "data_audio_audit" ON "data_audio";
DROP FUNCTION IF EXISTS "record_audio_audit"();
DROP TABLE IF EXISTS "audio_result";
DROP TABLE IF EXISTS "data_audio";
