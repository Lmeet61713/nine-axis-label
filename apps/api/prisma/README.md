# prisma

> 当前状态（2027-01-02）：**9 个 migration 已应用**；schema 含 8 个 model + 1 个 enum：`role`、`user`、`data_pose`、`annotation_result`、`admin_annotation_result`、`audit_log`、`salary_counter`、`data_video`（`user_status`）。核心五表 + 媒体/窗口表 + 管理员终判表 + 共享审计表；旧 6 表方案仍作废，但 2027-01-02 以新结构重新引入共享 `audit_log`（与旧版字段/用途不同）。

## 目的
存放 Prisma schema、迁移与 seed 脚本，管理 `nine_axis_label` PostgreSQL 库的结构与版本。

## 当前 schema（8 model + 1 enum）

- `role`（`role`）：`role_id` SMALLINT PK、`role_code` UNIQUE、`role_name`、`can_label`、`vision_data`（2027-01-01，默认 true）、`can_view_progress`、`can_view_others_results`、`can_import_split`、`can_handle_confuse`（2027-01-02，admin/super_admin=true、annotator=false）。一级可开关权限为 `can_label`、`vision_data`、`can_handle_confuse`、`can_view_others_results`（2027-01-02 由二级改为一级；admin 默认 true、annotator 默认 false、super_admin 固定 true，ADR-0025）；二级只有 `can_view_progress`、`can_import_split`，超管自身锁定。
- `user`（`user`）：`user_id` UUID PK、`username`（大小写不敏感唯一）、`password_hash`、`display_name`、`role_id` FK、`status`（`active`/`disabled`）、`created_at`/`updated_at`；关联标注结果、管理员终判与计件。
- `data_pose`：`txt_id` PK、`source_table`、`start_ms`、`end_ms`、`video_url`、`video_id` UNIQUE FK → `data_video`、`created_at`；不存五票/管理员终判。
- `annotation_result`：一窗一行；`result_id` UUID PK、`data_id` UNIQUE FK → `data_pose.txt_id`、旧 `annotator_id/label` 可空兼容；`labeler_1..5`、`labeler_1..5_at`（首次完成，不可变）、`labeler_1..5_user_id`（FK user、索引、与标签/时间同空同有）；**新增 `labeler_1..5_updated_at`（最近修改/乐观 token）、`is_confuse`、`confuse_at`**；CHECK 约束五票/抄送标记一致性。
- `admin_annotation_result`（2027-01-02）：`admin_result_id` UUID PK、`label_type` SMALLINT DEFAULT 0（0 姿态/1 音频预留）、`source_id` TEXT、`final_label`、`handled_by_user_id` FK user、`handled_at`；`UNIQUE(label_type, source_id)`；无改判/撤销接口，不改五票。
- `audit_log`（2027-01-02）：共享只增审计。`audit_id` BIGSERIAL、`entity_type`、`entity_id`、`action`、`old_row`/`new_row` JSONB、`actor_user_id`（无 FK）、`db_user`、`changed_at`；由标注结果/管理员终判的数据库触发器写入，审计表拒绝 UPDATE/DELETE/TRUNCATE（DB owner 可绕过，残留）。
- `salary_counter`：用户计件 `user_id` PK/FK、`annotated_count` CHECK ≥0、`updated_at`；首次占空槽才 +1，改标签/管理员终判不计件。
- `data_video`：`video_id` SERIAL PK、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`、`materialized`；CSV 切分输出 `materialized=true` 的实体窗口，`data_pose.video_id` 一对一。
- `user_status` enum：`active` / `disabled`。旧账号扩展表 `auth_session` / `admin_permission` / `offboard_record` / `draft_archive` 不在 schema；旧审计表已移除，新审计见上。

## 迁移与回滚（9 个）

1. `20261222051833_core_minimal_5_tables`：基线五表、3 行角色种子、约束；`down.sql`。
2. `20261223082000_add_data_video`：`data_video` 与约束；`down.sql`。
3. `20261228154500_rename_data_pose_add_video_link`：`data`→`data_pose`、`video_id` 与 `materialized`；`down.sql`。
4. `20261231233000_add_role_vision_data`：`role.vision_data`，二级权限收敛仅超管；`down.sql`。
5. `20270101150000_annotation_result_labeler_columns`：旧列可空、`labeler_1..5` 与首次时间；`down.sql`。
6. `20270101180000_annotation_result_labeler_user_ids`：`labeler_1..5_user_id`、回填与 CHECK；`down.sql`。
7. `20270101200000_admin_can_label`：`admin.can_label=true`；`down.sql`。
8. `20270102000000_annotation_confuse_admin_review_audit`：`role.can_handle_confuse`、`annotation_result.is_confuse/confuse_at/labeler_N_updated_at`、`admin_annotation_result`、`audit_log`、触发器与约束，附 `down.sql`；回填旧标注的 updated_at、计算历史满五票无多数抄送标记。应用前有数据库备份。
9. `20270102023000_admin_view_others_results`：把 `role.admin.can_view_others_results` 置 true（annotator 保持 false、super_admin 保持 true）；不增字段/表、不改标注或审计，附 `down.sql`；应用前已备份。

迁移前均应有备份；`prisma migrate deploy` 在 API 停止时执行，随后 `prisma generate`。回滚 SQL 不由 Prisma 自动执行，人工回滚会删除新增表/字段/审计数据，必须先备份。

## 当前数据与验证（2027-01-02）

- 业务库：`role` 3 行、`user` 8 个开发账号、`data_pose`/`data_video` 各 227 行、`annotation_result` 8 行（其中 2 条满五票抄送待终判）、`salary_counter` 6 行、`admin_annotation_result` 0 行、`audit_log` 10 行（早期 5 条 + 用户验收投票 5 条）；业务账号密码未被全量测试重置。`vision_data` 在当前业务库可被超管关闭，种子默认 true；`can_handle_confuse` 迁移后 admin/super_admin=true、annotator=false；`can_view_others_results` 为 admin=true、annotator=false、super_admin=true。
- 隔离临时测试库全量 API **23 文件 / 135 项通过**，含 schema、标注并发/冻结、管理员/审计、权限、AI 本地模拟、切分恢复/单实例等；新增表/触发器/回填由 `admin-review`、`core-schema` 等测试覆盖；权限调整后新增 role-permissions、annotations 回归通过。
- 默认 `pnpm --filter @nine-axis-label/api test` 仍读取 `.env` 的库并会调用 `seedDevAccounts()`；若不想动业务库，须用单独测试库设置 `DATABASE_URL`（本轮验证即如此），该隔离尚未固化为默认测试配置/CI。

## 常用命令（仓库根）

```powershell
pnpm --filter @nine-axis-label/api run prisma:validate
pnpm --filter @nine-axis-label/api run prisma:generate
pnpm --filter @nine-axis-label/api exec prisma migrate status
pnpm --filter @nine-axis-label/api exec prisma migrate deploy
pnpm --filter @nine-axis-label/api run seed:dev
pnpm --filter @nine-axis-label/api test   # 当前隔离库 135 passed / 23 files；默认连 .env 库
```

## 入口文档

1. [数据模型对齐.md](../../../docs/数据模型对齐.md)
2. [ADR-0008](../../../docs/adr/ADR-0008-首期五表最小核心模型.md)、[ADR-0009](../../../docs/adr/ADR-0009-离线视频切分data_video表.md)、[ADR-0022](../../../docs/adr/ADR-0022-五人众数抄送与管理员终判.md)、[ADR-0023](../../../docs/adr/ADR-0023-标注并发审计与备份边界.md)
3. [交接文档.md](../../../docs/交接文档.md)、[AGENTS.md](../../../AGENTS.md)、[模块注释规范](../../../docs/guides/模块注释规范.md)

## 约束

- 迁移必须可 up/down 的思路保留（新增迁移附 `down.sql`）；关键约束/种子写进迁移 SQL；执行前备份。
- 不把 `.env`、生成客户端、真实数据提交入库；不建金额薪资表；不把音频表/知识库/向量表提前塞进 schema。
- 每一步先预告、报告并等确认；本轮已按用户批准执行。AI 不运行 Git。
