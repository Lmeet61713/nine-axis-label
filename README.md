# nine-axis-label

犬类行为视频标注管理系统（≤10 人在线）：把单机 PySide6 滑窗标注工具重构为 Web 系统。当前按 2026-12-22 用户审阅的五表最小核心方案推进；旧 PRD 中的 2 秒分段、集群锁、5 人标注、审核抽检与训练导出设计暂留作后续业务参考。

> 当前阶段：**框架脚手架 + 数据库连接 + 五表最小核心 schema + 开发登录完成**（2026-12-22）：旧 6 张账号表与旧迁移已删除；当前数据库只有 `role` / `user` / `data` / `annotation_result` / `salary_counter` 五张核心业务表（`role` 3 行种子、`user` 3 个开发过渡账号，其余 3 表 0 行）。Fastify 已通过 Prisma 7 连接本机 PostgreSQL 16；下一步按“角色工作台/超管建号界面 → 数据导入与切分 → 标注流程”逐步推进，每步先预告并等用户确认。
>
> 当前数据模型口径：[数据模型对齐.md](docs/数据模型对齐.md) + [ADR-0008](docs/adr/ADR-0008-首期五表最小核心模型.md)；旧业务需求参考：[PRD v2.7](docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)；协作入口：[AGENTS.md](AGENTS.md)。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Vue 3 + TypeScript + Vite + **Element Plus** + Vue Router + Pinia + Axios |
| 后端 | **Fastify 5 + TypeScript + Zod** |
| 共享契约 | `@nine-axis-label/shared`（冻结常量、基础角色枚举） |
| 数据库 | 本机 PostgreSQL 16（服务 `PostgreSQL-16`，`127.0.0.1:5432`，库 `nine_axis_label`）+ Prisma 7 + `@prisma/adapter-pg` |

## 环境要求

- Node.js `>= 24`（当前验证：v24.19.0）
- pnpm `11.x`（当前验证：11.7.0）
- 本机 PostgreSQL 16 服务运行中（本地 trust：用户 `postgres`，密码留空）
- 本轮**不需要** Docker、Redis、nginx

## 快速开始

```powershell
cd "D:\Program Files\nine-axis-label"
pnpm install
Copy-Item apps\api\.env.example apps\api\.env   # 首次；本机已生成可跳过
pnpm dev
```

- 前端首屏（宠派智能科技品牌页）：http://127.0.0.1:5173/
- 开发登录（真实登录；三个过渡账号：superadmin / admin / annotator，初始密码见 apps/api/.env 的 DEV_INITIAL_PASSWORD）：http://127.0.0.1:5173/login
- 原脚手架首页：http://127.0.0.1:5173/scaffold
- 后端健康检查：http://127.0.0.1:3000/api/health（含数据库 `SELECT 1` 状态）
- 后端元信息：http://127.0.0.1:3000/api/meta

其他命令：

```powershell
pnpm test       # Fastify 路由测试（Vitest）
pnpm typecheck  # shared / api / web / worker 类型检查
pnpm build      # 全量构建
pnpm --filter @nine-axis-label/api seed:dev  # 写入/重置三个开发过渡账号
```

## 目录

```text
nine-axis-label/
├─ apps/
│  ├─ web/      Vue 3 + Element Plus 前端
│  ├─ api/      Fastify 业务 API
│  └─ worker/   后台任务 worker（本轮仅骨架）
├─ packages/
│  └─ shared/   冻结常量与共享类型（@nine-axis-label/shared）
├─ docs/        PRD、ADR、任务流、过程记录
├─ deploy/      部署层边界占位：Nginx 草案 + Redis/Postgres 拓扑说明（当前未启用）
├─ services/    独立 Python 推理服务（规划中）
├─ scripts/     离线与运维脚本（规划中）
└─ tests/       集成测试（规划中）
```

## 当前已完成什么

- pnpm monorepo 与统一 TypeScript 配置；
- Fastify API：`GET /api/health`（含数据库连通状态）、`GET /api/meta`；已用 Prisma 7 + `@prisma/adapter-pg` 连接 PostgreSQL 16；
- **五表最小核心 schema**：`role`（角色+权限合并，3 个种子角色）、`user`、`data`、`annotation_result`、`salary_counter`；旧 6 表已删除；新测试 9 项 + health 3 项 = 12 passed（真实 PostgreSQL）；
- Vue 3 + Element Plus 前端：`/` 宠派智能科技品牌首屏（按批注删除管线、通知/教程/任务广场与 hero 按钮，顶部右侧保留桌面/手机可见的「登录」小按钮，右下角新增举相机拍小狗的摄影师原创插画）、`/login` 开发登录（真实调用后端、已登录身份展示/退出；角色工作台尚未接入）、`/scaffold` 原脚手架首页；脚手架旧冻结参数展示尚未随模型重置改写；
- 开发登录/鉴权：Node `scrypt` 密码哈希、HMAC 签名 HttpOnly Cookie（7 天）、`POST /api/auth/login|logout`、`GET /api/auth/me`、超管 `GET/POST /api/auth/users`；`user` 表已有三个过渡账号（`superadmin` / `admin` / `annotator`，初始密码由 `DEV_INITIAL_PASSWORD` 配置）；不新增会话表、不做短信/自助注册；
- API 路由测试、类型检查与全量构建。

## 注意

- **Git 指令由用户操控**：AI 不执行任何 git 命令，只产出文件变更与建议提交信息（见 `AGENTS.md` §3 第 7 条）。
- 开发过程记录见 [docs/开发过程记录.md](docs/开发过程记录.md)；详细原文以 DSH 会话为准。
- 本机 PostgreSQL 16 已安装运行、Navicat Premium 18 已安装；未安装 Docker、Redis、nginx。下一步：角色工作台/超管建号界面、数据导入与切分、标注 API/UI；管理员按人权限、5 人标注、审核、计件账本、离职、审计等后续按需再议。
- 部署/运行组件（Nginx / Redis / PostgreSQL / Docker）的边界提前写在 [deploy/README.md](deploy/README.md)；当前只有未启用的 Nginx 草案，不启动任何容器。
