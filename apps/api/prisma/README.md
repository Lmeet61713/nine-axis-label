# prisma
> 状态：**五表最小核心模型已落地（2026-12-22）**；1 个干净 baseline migration + 3 个角色种子 + 9 项约束测试；旧 6 表方案已作废

## 目的
存放 Prisma schema、迁移与（后续）seed 脚本，管理 `nine_axis_label` PostgreSQL 库的结构与版本。

## 当前内容

### schema.prisma（5 个 model + 1 个 enum）
- `role`（`role`）：`role_id` SMALLINT PK、`role_code` UNIQUE、`role_name`、`can_label`、`can_view_progress`、`can_view_others_results`、`can_import_split`。角色与权限合并，种子 3 行：`annotator` / `admin` / `super_admin`。
- `user`（`user`）：`user_id` UUID PK、`username`（大小写不敏感唯一）、`password_hash`、`display_name`、`role_id` FK → `role`、`status`（`user_status`：`active` / `disabled`）、`created_at` / `updated_at`。
- `data`（`data`）：`txt_id` VARCHAR PK（切分后的 txt 标识）、`source_table`、`start_ms`、`end_ms`（CHECK `end_ms > start_ms`）、`video_url`、`created_at`；不存 `label` 与标注人。
- `annotation_result`（`annotation_result`）：`result_id` UUID PK、`data_id` UNIQUE FK → `data.txt_id`、`annotator_id` FK → `user.user_id`、`label`、`annotated_at`；当前一人模式：一个 data 最多一条结果。
- `salary_counter`（`salary_counter`）：`user_id` PK/FK → `user.user_id`、`annotated_count`（CHECK ≥ 0）、`updated_at`；纯计数器，无金额/质量/周期。
- **旧 6 表方案已作废**：`auth_session` / `admin_permission` / `offboard_record` / `draft_archive` / `audit_log` 不在当前 schema；旧 schema 与 migration 已备份到仓库外 `D:\nine-axis-label-data\backup-t03b1-20261222\`。

### 迁移与回滚
- `migrations/20261222051833_core_minimal_5_tables/migration.sql`：新基线迁移。创建 `user_status` 枚举、5 张表、索引、外键（`ON DELETE RESTRICT`）、自定义 CHECK（非空白、时间段、计数非负、角色码白名单、`lower(username)` 唯一）并插入 3 行角色种子。
- 同目录 `down.sql`：人工回滚脚本，按依赖逆序删除 5 表与 `user_status` 枚举；不恢复旧 6 表。已实测：执行后仅剩 `_prisma_migrations`，再经 `prisma migrate reset --force` 恢复五表与 3 行角色种子。
- 旧 `migrations/20261220080344_t03b_1_accounts_permissions/` 已从迁移目录移除；`_prisma_migrations` 当前只记录新 baseline。
- 当前数据库 5 张表：`role` 3 行；`user` / `data` / `annotation_result` / `salary_counter` 均 0 行（测试回滚/清理后无残留）。

### 测试
- `../test/core-schema.test.ts`：9 项——当前仅 5 张业务表、角色种子与权限矩阵、用户名大小写不敏感唯一、角色外键与非空白 CHECK、data 时间段 CHECK、annotation_result 同一 data 唯一与 label 非空、salary_counter 非负、结果+计数器事务与重复结果不重复计数、更新 label 不重复计数。
- `../test/health.test.ts`：3 项（`/api/health` 含真实 DB `SELECT 1`、`/api/meta` 旧三角色、404）。合计 12 passed。

### 当前数据
- `role`：3 行系统种子（脚本内写入迁移，不是演示账号）。
- `user`：0 行；尚无管理员/标注员账号。`data` / `annotation_result` / `salary_counter`：0 行。
- 未写 seed 脚本；演示账号待登录/鉴权方案确定后再做。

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
pnpm --filter @nine-axis-label/api test                          # 12 passed
```
如需从头重建本地空库：先确认无业务数据，再在 `apps/api` 下执行 `prisma migrate reset --force`（清空本地库并重放当前迁移；旧 6 表不会回来）。

## 入口文档
1. [数据模型对齐.md](../../../docs/数据模型对齐.md)（当前五表定稿字段字典）
2. [ADR-0008 首期五表最小核心模型](../../../docs/adr/ADR-0008-首期五表最小核心模型.md)、[ADR-0002 PostgreSQL 主库](../../../docs/adr/ADR-0002-postgresql-主库.md)
3. [交接文档.md](../../../docs/交接文档.md)、[AGENTS.md](../../../AGENTS.md)
4. 模块注释规范：[docs/guides/模块注释规范.md](../../../docs/guides/模块注释规范.md)（SQL 迁移用 `--` 头注释）

## 约束
- **每一步先预告并等用户确认**（AGENTS §3 第 10 条）；建表/迁移必须经用户审阅。
- 迁移必须可 up/down；关键约束（自定义 CHECK、函数唯一索引、种子）写进迁移 SQL。
- 不把 `.env`、生成客户端、真实数据提交入库；不建金额薪资表。
- 当前阶段不使用旧 PRD 的 5 人标注/集群/审核/计件账本表；后续扩展唯一入口见 `docs/数据模型对齐.md` §7。
