# prisma

> 当前状态（2027-01-02 后续）：**12 个 migration 已应用**；schema 含 8 个 model + 1 个 enum：`role`、`user`、`data_pose`、`annotation_result`、`admin_annotation_result`、`audit_log`、`salary_counter`、`data_video`（`user_status`）。核心五表 + 媒体/窗口表 + 管理员终判表 + 共享审计表；所有表、列、枚举均写入中文 COMMENT 并同步 Prisma `///` 注释（迁移 `20270102036000_table_column_comments`），并有注释完整性测试。

## 目的
存放 Prisma schema、迁移与 seed 脚本，管理 `nine_axis_label` PostgreSQL 库的结构与版本。

## 当前 schema（8 model + 1 enum）

- `role`（`role`）：`role_id` SMALLINT PK、`role_code` UNIQUE、`role_name`、`can_label`、`vision_data`（2027-01-01，默认 true）、`can_view_progress`、`can_view_others_results`、`can_import_split`、`can_handle_confuse`（2027-01-02，admin/super_admin=true、annotator=false）、`can_export_data`、`can_manage_users`（2027-01-02 后续，预留二级固定权限，仅 super_admin=true）。一级可开关权限为 `can_label`、`vision_data`、`can_handle_confuse`、`can_view_others_results`（2027-01-02 由二级改为一级；admin 默认 true、annotator 默认 false、super_admin 固定 true，ADR-0025）；二级为 `can_view_progress`、`can_import_split`、`can_export_data`、`can_manage_users`，均不可经 API 修改，超管自身锁定。
- `user`（`user`）：`user_id` UUID PK、`username`（大小写不敏感唯一）、`password_hash`、`display_name`、`role_id` FK、`status`（`active`/`disabled`）、`created_at`/`updated_at`；关联标注结果、管理员终判与计件。
- `data_pose`：`txt_id` PK、`source_table`、`start_ms`、`end_ms`、`video_url`、`video_id` UNIQUE FK → `data_video`、`created_at`；不存五票/管理员终判。
- `annotation_result`：一窗一行；`result_id` UUID PK、`data_id` UNIQUE FK → `data_pose.txt_id`、旧 `annotator_id` 可空兼容（`label` 不再是旧兼容列）；`label` 为**当前最终标签**（满五票多数≥3 或管理员终判写入，未定稿/待终判 NULL；索引 `annotation_result_label_idx`；ADR-0028）；`labeler_1..5`、`labeler_1..5_at`（首次完成，不可变）、`labeler_1..5_user_id`（FK user、索引、与标签/时间同空同有）；`labeler_1..5_updated_at`（最近修改/乐观 token）、`is_confuse`、`confuse_at`；CHECK 约束五票/抄送标记一致性。
- `admin_annotation_result`（2027-01-02）：`admin_result_id` UUID PK、`label_type` SMALLINT DEFAULT 0（0 姿态/1 音频预留）、`source_id` TEXT、`final_label`、`handled_by_user_id` FK user、`handled_at`；`UNIQUE(label_type, source_id)`；无改判/撤销接口，不改五票；终判插入同事务同步 `annotation_result.label=final_label`（ADR-0028）。
- `audit_log`（2027-01-02）：共享只增审计。`audit_id` BIGSERIAL、`entity_type`、`entity_id`、`action`、`old_row`/`new_row` JSONB、`actor_user_id`（无 FK）、`db_user`、`changed_at`；触发器覆盖标注结果/管理员终判/`role`，应用白名单事件覆盖登录成功/失败、改密、建号、自助注销、CSV 计划创建/确认/取消（ADR-0026）；`action` CHECK 允许触发器动作与应用动作码；审计表拒绝 UPDATE/DELETE/TRUNCATE（DB owner 可绕过，残留）。
- `salary_counter`：用户计件 `user_id` PK/FK、`annotated_count` CHECK ≥0、`updated_at`；首次占空槽才 +1，改标签/管理员终判不计件。
- `data_video`：`video_id` SERIAL PK、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`、`materialized`；CSV 切分输出 `materialized=true` 的实体窗口，`data_pose.video_id` 一对一。
- `user_status` enum：`active` / `disabled`。旧账号扩展表 `auth_session` / `admin_permission` / `offboard_record` / `draft_archive` 不在 schema；旧审计表已移除，新审计见上。

## 迁移与回滚（12 个）

1. `20261222051833_core_minimal_5_tables`：基线五表、3 行角色种子、约束；`down.sql`。
2. `20261223082000_add_data_video`：`data_video` 与约束；`down.sql`。
3. `20261228154500_rename_data_pose_add_video_link`：`data`→`data_pose`、`video_id` 与 `materialized`；`down.sql`。
4. `20261231233000_add_role_vision_data`：`role.vision_data`，二级权限收敛仅超管；`down.sql`。
5. `20270101150000_annotation_result_labeler_columns`：旧列可空、`labeler_1..5` 与首次时间；`down.sql`。
6. `20270101180000_annotation_result_labeler_user_ids`：`labeler_1..5_user_id`、回填与 CHECK；`down.sql`。
7. `20270101200000_admin_can_label`：`admin.can_label=true`；`down.sql`。
8. `20270102000000_annotation_confuse_admin_review_audit`：`role.can_handle_confuse`、`annotation_result.is_confuse/confuse_at/labeler_N_updated_at`、`admin_annotation_result`、`audit_log`、触发器与约束，附 `down.sql`；回填旧标注的 updated_at、计算历史满五票无多数抄送标记。应用前有数据库备份。
9. `20270102023000_admin_view_others_results`：把 `role.admin.can_view_others_results` 置 true（annotator 保持 false、super_admin 保持 true）；不增字段/表、不改标注或审计，附 `down.sql`；应用前已备份。
10. `20270102034000_audit_reserved_permissions`：新增 `role.can_export_data`、`role.can_manage_users`（super_admin=true）；创建 `role_audit` 触发器/函数；新增 `audit_log(actor_user_id, changed_at)` 与 `(action, changed_at)` 索引；放宽 `audit_log.action` CHECK 允许 `LOGIN_OK`/`LOGIN_FAILED`/`PASSWORD_CHANGE`/`CREATE`/`CONFIRM`/`CANCEL`；附 `down.sql`（保留动作 CHECK，避免已有事件阻塞回滚）。
11. `20270102035000_annotation_final_label`：先检查历史非空 `label` 是否可由满五票多数或管理员终判解释（否则报错）；按满五票多数≥3 回填 `label`，再用 `admin_annotation_result(label_type=0)` 覆盖；建 `annotation_result_label_idx`。`down.sql` 只删索引，保留已写入的最终标签；应用前已备份并在克隆库预演。
12. `20270102036000_table_column_comments`：为 8 张业务表、80 列与 `user_status` 枚举写中文 `COMMENT ON`；不改数据；`down.sql` 为保留注释的 no-op。后续新增表/列必须同步补 COMMENT 与 Prisma 注释。

迁移前均应有备份；`prisma migrate deploy` 在 API 停止时执行，随后 `prisma generate`。回滚 SQL 不由 Prisma 自动执行，人工回滚会删除新增表/字段/审计数据，必须先备份。

## 当前数据与验证（2027-01-02）

- 业务库（2027-01-02 后续迁移后）：`role` 3 行（`can_export_data`/`can_manage_users` 仅 super_admin=true）、`user` 8 个开发账号、`data_pose`/`data_video` 各 227 行、`annotation_result` 8 行（2 条满五票均为抄送：1 条已管理员终判 `label=跑`、1 条待终判；`label` 非空 1 条）、`salary_counter` 6 行、`admin_annotation_result` 1 行、`audit_log` 迁移后 12 行、界面验证真实登录/失败事件后 38 行（只增保留）；业务账号密码未被全量测试重置。`vision_data` 在当前业务库可被超管关闭，种子默认 true；`can_handle_confuse` 迁移后 admin/super_admin=true、annotator=false；`can_view_others_results` 为 admin=true、annotator=false、super_admin=true。8 张表、80 列、1 枚举的 `pg_description` 覆盖 100%。
- 隔离临时测试库全量 API **24 文件 / 145 项通过**，含 schema/注释完整性、标注并发/冻结、管理员/审计、权限、AI 本地模拟、切分恢复/单实例等；新增 `audit.test.ts`（9 项）覆盖 role 触发器、登录/改密/建号/注销事件、超管查询过滤/分页/日期与已注销 actor；`split-plans.test.ts` 断言计划 CREATE/CONFIRM/CANCEL 审计；`core-schema.test.ts` 校验所有表/列/枚举备注非空；UTC 连接修复由审计日期过滤测试回归。
- 默认 `pnpm --filter @nine-axis-label/api test` 仍读取 `.env` 的库并会调用 `seedDevAccounts()`；若不想动业务库，须用单独测试库设置 `DATABASE_URL`（本轮验证即如此），该隔离尚未固化为默认测试配置/CI。

## 常用命令（仓库根）

```powershell
pnpm --filter @nine-axis-label/api run prisma:validate
pnpm --filter @nine-axis-label/api run prisma:generate
pnpm --filter @nine-axis-label/api exec prisma migrate status
pnpm --filter @nine-axis-label/api exec prisma migrate deploy
pnpm --filter @nine-axis-label/api run seed:dev
pnpm --filter @nine-axis-label/api test   # 当前隔离库 145 passed / 24 files；默认连 .env 库
```

## 入口文档

1. [数据模型对齐.md](../../../docs/数据模型对齐.md)
2. [ADR-0008](../../../docs/adr/ADR-0008-首期五表最小核心模型.md)、[ADR-0009](../../../docs/adr/ADR-0009-离线视频切分data_video表.md)、[ADR-0022](../../../docs/adr/ADR-0022-五人众数抄送与管理员终判.md)、[ADR-0023](../../../docs/adr/ADR-0023-标注并发审计与备份边界.md)、[ADR-0026](../../../docs/adr/ADR-0026-审计扩展与超管审计查询.md)、[ADR-0027](../../../docs/adr/ADR-0027-预留数据导出与账号创建管理权限.md)、[ADR-0028](../../../docs/adr/ADR-0028-annotation_result-label作为当前最终标签.md)、[ADR-0029](../../../docs/adr/ADR-0029-数据库连接会话固定UTC.md)
3. [交接文档.md](../../../docs/交接文档.md)、[AGENTS.md](../../../AGENTS.md)、[模块注释规范](../../../docs/guides/模块注释规范.md)

## 约束

- 迁移必须可 up/down 的思路保留（新增迁移附 `down.sql`）；关键约束/种子写进迁移 SQL；执行前备份。
- 不把 `.env`、生成客户端、真实数据提交入库；不建金额薪资表；不把音频表/知识库/向量表提前塞进 schema。
- 每一步先预告、报告并等确认；本轮已按用户批准执行。AI 不运行 Git。
