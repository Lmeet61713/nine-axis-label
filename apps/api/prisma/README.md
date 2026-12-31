# prisma
> 状态：**五表最小核心模型（2026-12-22）+ `data_video`（2026-12-23）已落地；2026-12-28 `data` 更名 `data_pose`，新增 `data_pose.video_id` 与 `data_video.materialized`；2027-01-01 新增 `role.vision_data` 并收敛二级权限为仅超管**；4 个 migration；旧 6 表方案已作废

## 目的
存放 Prisma schema、迁移与（后续）seed 脚本，管理 `nine_axis_label` PostgreSQL 库的结构与版本。

## 当前内容

### schema.prisma（6 个 model + 1 个 enum）
- `role`（`role`）：`role_id` SMALLINT PK、`role_code` UNIQUE、`role_name`、`can_label`、`vision_data`（2027-01-01 新增，默认 true，前端元数据显隐）、`can_view_progress`、`can_view_others_results`、`can_import_split`。角色与权限合并，种子 3 行：`annotator` / `admin` / `super_admin`；一级权限 `can_label` + `vision_data` 可开关给 admin/annotator，二级权限写死仅 super_admin（admin 的 `can_view_progress` 已归零）。
- `user`（`user`）：`user_id` UUID PK、`username`（大小写不敏感唯一）、`password_hash`、`display_name`、`role_id` FK → `role`、`status`（`user_status`：`active` / `disabled`）、`created_at` / `updated_at`。
- `data_pose`（`data_pose`，2026-12-28 由 `data` 更名）：`txt_id` VARCHAR PK、`source_table`、`start_ms`、`end_ms`（CHECK `end_ms > start_ms`）、`video_url`、`video_id` UNIQUE NOT NULL FK → `data_video.video_id`、`created_at`；不存 `label` 与标注人。
- `annotation_result`（`annotation_result`）：`result_id` UUID PK、`data_id` UNIQUE FK → `data_pose.txt_id`、`annotator_id` FK → `user.user_id`、`label`、`annotated_at`；当前一人模式：一个 data 最多一条结果；`data_id` 列名暂不改。
- `salary_counter`（`salary_counter`）：`user_id` PK/FK → `user.user_id`、`annotated_count`（CHECK ≥ 0）、`updated_at`；纯计数器，无金额/质量/周期。
- `data_video`（`data_video`，2026-12-23 新增；2026-12-28 增列）：`video_id` SERIAL 自增 PK、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`、`materialized` BOOLEAN DEFAULT true；只保存媒体/逻辑窗口引用，无任务状态/操作者/时间等额外字段。
- **旧 6 表方案已作废**：`auth_session` / `admin_permission` / `offboard_record` / `draft_archive` / `audit_log` 不在当前 schema；旧 schema 与 migration 已备份到仓库外 `D:\nine-axis-label-data\backup-t03b1-20261222\`。

### 迁移与回滚
- `migrations/20261222051833_core_minimal_5_tables/migration.sql`：新基线迁移。创建 `user_status` 枚举、5 张表、索引、外键（`ON DELETE RESTRICT`）、自定义 CHECK（非空白、时间段、计数非负、角色码白名单、`lower(username)` 唯一）并插入 3 行角色种子。
- 同目录 `down.sql`：人工回滚脚本，按依赖逆序删除 5 表与 `user_status` 枚举；不恢复旧 6 表。已实测：执行后仅剩 `_prisma_migrations`，再经 `prisma migrate reset --force` 恢复五表与 3 行角色种子。
- `migrations/20261223082000_add_data_video/migration.sql`：新增 `data_video` 表与 `raw_video` 索引；自定义 CHECK（`pet_size` small/large、`segment_seconds` 1–10、起止时间合法、非空白）。同目录 `down.sql` 只删除该表。
- `migrations/20261228154500_rename_data_pose_add_video_link/migration.sql`：把 `data` 改名 `data_pose`、把默认约束名同步为 `data_pose_*`；新增必填唯一 `data_pose.video_id` 外键与 `data_video.materialized`；同目录 `down.sql` 仅在 `data_pose` 为空时回退（不恢复已清理的旧测试数据）。
- `migrations/20261231233000_add_role_vision_data/migration.sql`：为 `role` 新增 `vision_data`（`BOOLEAN NOT NULL DEFAULT true` + 列注释“可视化前端元数据”），并把 `can_view_progress` / `can_view_others_results` / `can_import_split` 统一更新为仅 `super_admin` 为 true；同目录 `down.sql` 删除该列并恢复 `admin.can_view_progress=true`。
- 旧 `migrations/20261220080344_t03b_1_accounts_permissions/` 已从迁移目录移除；`_prisma_migrations` 当前记录新 baseline 与后续 3 个迁移。
- 当前数据库 6 张表：`role`、`user`（3 个开发过渡账号）、`data_pose`、`annotation_result`、`salary_counter`、`data_video`；`data_pose` / `data_video` 各 227 行（2/3/4/5 秒样例：89/59/44/35），`annotation_result` / `salary_counter` 0 行。

### 测试
- `../test/core-schema.test.ts`：9 项——当前 5 张核心表 + `data_video`、角色种子与权限矩阵（含 `vision_data` 默认 true、二级权限仅超管）、用户名大小写不敏感唯一、角色外键与非空白 CHECK、data 时间段 CHECK、annotation_result 同一 data 唯一与 label 非空、salary_counter 非负、结果+计数器事务与重复结果不重复计数、更新 label 不重复计数。
- `../test/role-permissions.test.ts`（6 项）与 `../test/data-assets.test.ts`（2 项）：权限矩阵读取、一级权限双开关与 `/auth/me` 同步、二级权限只读、超管锁定、非法入参；数据资产仅超管与聚合一致性。
- `../test/data-video.test.ts`：2 项——`data_video` 恰好九列（含 `materialized`）+ `video_id` 自增、非法体型/窗口秒数/起止时间 CHECK 拒绝。
- `../test/split-core.test.ts`（6 项）与 `../test/split-plans.test.ts`（4 项）：CSV 两格式解析、严格行校验、CSV 驱动窗口、缺行不移位、121 行窗口、无效行整窗剔除、警告确认、扫描/审阅/确认/txt 与两表写入全流程。
- 其余 API 测试见 `../README.md`；当前 API 全量 93 passed（17 files，含权限管理与数据资产 8 项）。

### 当前数据
- `role`：3 行系统种子（脚本内写入迁移，不是演示账号）；`annotator` / `admin` / `super_admin` 的 `vision_data` 均为 true，二级权限仅 `super_admin` 为 true。
- `user`：3 个开发过渡账号（`superadmin` / `admin` / `annotator`）；`data_pose` / `data_video` 各 227 行（2 秒 89 / 3 秒 59 / 4 秒 44 / 5 秒 35，对应 `model_data/output/qiqi_large` 与 `runtime-data/media/pose-assets/{3s,4s,5s}`）；`annotation_result` / `salary_counter` 0 行。

## 相关文件（在 apps/api 根目录）
- `../prisma7.config.ts`：Prisma CLI 配置（schema 路径、读取 `.env` 的 `DATABASE_URL`）
- `../.env` / `../.env.example`：数据库连接串（本地 trust 无密码；`.env` 不入库）
- `../src/db/prisma.ts`：运行时 PrismaClient + `SELECT 1` 健康检查
- `../src/generated/prisma/`：生成客户端（gitignore，不入库）

## 常用命令（在仓库根执行）
```powershell
pnpm --filter @nine-axis-label/api run prisma:validate
pnpm --filter @nine-axis-label/api run prisma:generate
pnpm --filter @nine-axis-label/api exec prisma migrate status
pnpm --filter @nine-axis-label/api exec prisma migrate deploy    # 应用当前迁移
pnpm --filter @nine-axis-label/api test                          # 当前 93 passed（17 files）
```
如需从头重建本地空库：先确认无业务数据，再在 `apps/api` 下执行 `prisma migrate reset --force`（清空本地库并重放当前迁移；旧 6 表不会回来）。

## 入口文档
1. [数据模型对齐.md](../../../docs/数据模型对齐.md)（当前五表 + data_video 字段字典）
2. [ADR-0008 首期五表最小核心模型](../../../docs/adr/ADR-0008-首期五表最小核心模型.md)、[ADR-0009 离线视频切分 data_video 表](../../../docs/adr/ADR-0009-离线视频切分data_video表.md)、[ADR-0002 PostgreSQL 主库](../../../docs/adr/ADR-0002-postgresql-主库.md)
3. [交接文档.md](../../../docs/交接文档.md)、[AGENTS.md](../../../AGENTS.md)
4. 模块注释规范：[docs/guides/模块注释规范.md](../../../docs/guides/模块注释规范.md)（SQL 迁移用 `--` 头注释）

## 约束
- **每一步先预告并等用户确认**（AGENTS §3 第 10 条）；建表/迁移必须经用户审阅。
- 迁移必须可 up/down；关键约束（自定义 CHECK、函数唯一索引、种子）写进迁移 SQL。
- 不把 `.env`、生成客户端、真实数据提交入库；不建金额薪资表。
- 当前阶段不使用旧 PRD 的 5 人标注/集群/审核/计件账本表；后续扩展唯一入口见 `docs/数据模型对齐.md` §7。
