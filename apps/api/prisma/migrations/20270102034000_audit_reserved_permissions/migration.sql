-- 模块：审计扩展与账号/导出预留权限（2027-01-02）
-- 职责：role 新增 can_export_data/can_manage_users（仅 super_admin 默认开启）；给 role 建审计触发器（INSERT/UPDATE/DELETE 进入共享 audit_log）；补充审计查询索引；放宽 audit_log.action CHECK 以容纳应用事件动作码。
-- 边界：不改标注结果、管理员终判或审计数据；只增审计；新权限先为二级固定权限；角色初始化更新在触发器创建前执行，不写入审计。
-- 关联：docs/adr/ADR-0026、ADR-0027、docs/数据模型对齐.md、apps/api/prisma/schema.prisma。

ALTER TABLE "role"
  ADD COLUMN "can_export_data" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "can_manage_users" BOOLEAN NOT NULL DEFAULT false;

UPDATE "role"
SET "can_export_data" = true,
    "can_manage_users" = true
WHERE "role_code" = 'super_admin';

CREATE INDEX "audit_log_actor_changed_idx" ON "audit_log" ("actor_user_id", "changed_at");
CREATE INDEX "audit_log_action_changed_idx" ON "audit_log" ("action", "changed_at");

-- 旧约束只允许触发器动作 INSERT/UPDATE/DELETE；应用层事件（登录/改密/账号/切分计划）使用动作码。
-- 这里放宽 CHECK；审计表仍然是只增，不增加 update/delete 入口。
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log"
  ADD CONSTRAINT "audit_log_action_check" CHECK (
    "action" IN (
      'INSERT', 'UPDATE', 'DELETE',
      'LOGIN_OK', 'LOGIN_FAILED', 'PASSWORD_CHANGE',
      'CREATE', 'CONFIRM', 'CANCEL'
    )
  );

CREATE OR REPLACE FUNCTION "record_role_audit"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor UUID := NULLIF(current_setting('app.actor_user_id', true), '')::uuid;
  v_old JSONB;
  v_new JSONB;
  v_entity_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new := to_jsonb(NEW);
    v_entity_id := v_new->>'role_code';
  ELSIF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
    v_entity_id := v_new->>'role_code';
  ELSE
    v_old := to_jsonb(OLD);
    v_entity_id := v_old->>'role_code';
  END IF;
  INSERT INTO "audit_log" ("entity_type", "entity_id", "action", "old_row", "new_row", "actor_user_id", "db_user")
  VALUES ('role', v_entity_id, TG_OP, v_old, v_new, v_actor, current_user::text);
  RETURN NULL;
END;
$$;

CREATE TRIGGER "role_audit"
AFTER INSERT OR UPDATE OR DELETE ON "role"
FOR EACH ROW EXECUTE FUNCTION "record_role_audit"();