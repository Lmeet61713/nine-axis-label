# api
> 状态：**五表最小核心 schema 已落地（2026-12-22）**；旧 6 张账号表已删除；**开发登录已接入**（三个过渡账号 + 签名 Cookie + 超管建号接口）；数据/标注等业务接口尚未开始

## 目的
Node + TypeScript 业务 API 服务：前端所有业务请求的唯一后端入口，负责鉴权、数据导入、标注、计数、管理等后续能力。当前提供脚手架接口、开发登录/会话与超管建号接口，并已接通本机 PostgreSQL 16（Prisma 7）；数据库当前只有五张最小核心表（`role` / `user` / `data` / `annotation_result` / `salary_counter`）。

## 技术栈
- **Fastify 5 + TypeScript + Zod**（不选 NestJS：学习负担重；不选 Express：TS/校验需更多胶水）
- 开发运行 `tsx watch`；构建 `tsc`；测试 Vitest + Fastify `app.inject`
- 共享契约来自 [../../packages/shared/](../../packages/shared/README.md)（旧冻结参数/角色枚举仍在，属旧业务层遗留，待后续清理）
- 数据库：本机 **PostgreSQL 16**（服务 `PostgreSQL-16`，`127.0.0.1:5432`，库 `nine_axis_label`，本地 trust 无密码）+ **Prisma 7.10.1** + `@prisma/adapter-pg` + `pg`
- Prisma 7 的 Client 为生成代码，输出到 `src/generated/prisma/`（已 gitignore，不入库；每次 dev/build/test 前自动 `prisma generate`）

## 当前内容
- `src/server.ts`：加载/校验环境变量，监听 `127.0.0.1:${PORT}`（默认 3000）；SIGINT/SIGTERM 时关闭 app 与数据库连接池
- `src/app.ts`：`buildApp()` 组装 Fastify 实例，供 server 与测试复用
- `src/config/env.ts`：`dotenv/config` + Zod 校验 `PORT` / `WEB_ORIGIN` / `DATABASE_URL` / `AUTH_SECRET`
- `src/db/prisma.ts`：`PrismaPg` adapter 创建 `PrismaClient`；`checkDatabase()` 执行只读 `SELECT 1`；`disconnectDatabase()` 释放连接池
- `src/routes/health.ts`：`GET /api/health` → 服务状态 + 数据库连通结果（成功 `database.status=ok`；失败 503，不回显底层错误）
- `src/routes/meta.ts`：`GET /api/meta` → 仍返回旧 shared 冻结参数与三角色枚举（旧业务遗留，待后续与五表模型统一）
- `src/routes/auth.ts`：开发登录与会话：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`；`GET/POST /api/auth/users`（仅 super_admin 可列出/创建账号）
- `src/auth/password.ts`：Node `crypto.scrypt` 随机盐哈希与 `timingSafeEqual` 校验（`scrypt$salt$hash`）
- `src/auth/session.ts`：HMAC-SHA256 签名的无状态 token；`nine_axis_session` HttpOnly + SameSite=Lax Cookie，7 天有效（不新增会话表）
- `src/auth/seed-dev-accounts.ts` / `src/scripts/seed-dev-accounts.ts`：幂等写入开发过渡账号 `superadmin` / `admin` / `annotator`（角色取自 role 表），密码来自 `DEV_INITIAL_PASSWORD`（开发环境默认见 `.env.example`）
- `prisma/schema.prisma`：**五表最小核心模型**：`Role`（角色+权限合并）、`User`、`Data`、`AnnotationResult`、`SalaryCounter` + `UserStatus`（`active` / `disabled`）
- `prisma/migrations/20261222051833_core_minimal_5_tables/`：新基线 migration（自定义 CHECK、`lower(username)` 唯一、角色种子 3 行）+ 人工 `down.sql`
- `test/core-schema.test.ts`：五表约束与事务行为测试（9 项）
- `test/health.test.ts`：`/api/health`（真实 DB `SELECT 1`）、`/api/meta`（旧三角色）、未知路由 404（3 项）
- `test/auth.test.ts`：scrypt 哈希、三个 seed 账号、登录/错误密码/me/篡改 Cookie/退出清除 Cookie、未登录与标注员越权建号 401/403、超管建号、重名 409、入参校验（9 项）
- `prisma7.config.ts`：Prisma CLI 配置，从 `.env` 读取 `DATABASE_URL`
- `.env.example`：`PORT`、`WEB_ORIGIN`、`DATABASE_URL`、`AUTH_SECRET`、`DEV_INITIAL_PASSWORD` 示例；本地 `.env` 不入库（`AUTH_SECRET` 已写入本机 `.env` 随机值，不回显）

## 首次启动前准备

1. 确保本机 PostgreSQL 服务 `PostgreSQL-16` 正在运行（`Get-Service PostgreSQL-16`）。
2. 复制环境示例并确认数据库名：
   ```powershell
   Copy-Item apps\api\.env.example apps\api\.env
   ```
   当前本机 `.env` 已指向 `postgresql://postgres@127.0.0.1:5432/nine_axis_label?schema=public`（trust 无密码）。
3. 运行 `pnpm install`（若尚未安装）。
4. 应用当前迁移：`pnpm --filter @nine-axis-label/api exec prisma migrate deploy`。

## 启动与验证

```powershell
pnpm --filter @nine-axis-label/api dev       # http://127.0.0.1:3000
pnpm --filter @nine-axis-label/api seed:dev  # 写入/重置三个开发过渡账号（开发初始密码见 DEV_INITIAL_PASSWORD）
pnpm --filter @nine-axis-label/api test      # 需 PG 运行；当前 21 tests（health 3 + core-schema 9 + auth 9）
pnpm --filter @nine-axis-label/api typecheck # 含 prisma generate
pnpm --filter @nine-axis-label/api build
pnpm --filter @nine-axis-label/api run prisma:validate
```

`GET http://127.0.0.1:3000/api/health` 期望返回 `status=ok`、`stage=db-connected` 与 `database.status=ok`。

## 数据库进度（2026-12-22 重置后）

- **当前只有 5 张业务表**：`role`、`user`、`data`、`annotation_result`、`salary_counter`；`role` 为 3 行系统角色种子，`user` 为 3 个开发过渡账号（`superadmin` / `admin` / `annotator`，`password_hash` 为 scrypt 哈希），其余 3 表 0 行。
- **旧 6 张表已删除**：`auth_session`、`admin_permission`、`offboard_record`、`draft_archive`、`audit_log` 及旧结构 `user`；旧 schema/migration/测试备份在仓库外 `D:\nine-axis-label-data\backup-t03b1-20261222\`，不在仓库内。
- **下一步**：角色工作台/超管建号界面 → 数据导入与切分 → 标注 API/UI；短信、改密、限流、会话表/吊销、管理员按人权限等后续按需再做。
- 字段、权限矩阵与扩展路径见 [docs/数据模型对齐.md](../../docs/数据模型对齐.md)；迁移/回滚说明见 [prisma/README.md](prisma/README.md)。

## 入口文档
1. [数据模型对齐.md](../../docs/数据模型对齐.md)（当前五表最小核心模型）
2. [ADR-0008 首期五表最小核心模型](../../docs/adr/ADR-0008-首期五表最小核心模型.md)
3. [交接文档.md](../../docs/交接文档.md)、[AGENTS.md](../../AGENTS.md)
4. 旧业务需求参考：[PRD v2.7](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（旧多标注/审核/计件条款已被 ADR-0008 阶段性取代）

## 约束
- 只放 Node+TS 代码与配置；推理逻辑不进本目录（见 [../../services/inference/](../../services/inference/README.md)）
- 当前阶段数据模型口径以 `docs/数据模型对齐.md` + ADR-0008 为准；旧 PRD 业务口径待后续升版统一
- 冻结参数只从 `@nine-axis-label/shared` 引用，不从环境变量读取（当前 shared 旧冻结值暂未清理）
- 每个源码模块必须有文件头「模块注释」（AGENTS §3 第 9 条）
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
