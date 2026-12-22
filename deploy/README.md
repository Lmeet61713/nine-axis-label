# deploy
> 状态：部署层边界占位（2026-12-19）；**当前不运行 Docker / Nginx / Redis**，本目录只有说明与未启用的 Nginx 草案

## 目的

把「运行在哪里、由谁负责什么」提前写清，避免以后把部署配置散落到业务代码里。前后端代码边界已经在 monorepo 里划死；本目录负责**部署/进程边界**。

## 为什么不是顶层 `frontend/`、`backend/`、`nginx/`、`redis/` 四块平铺？

- **前端/后端/后台任务/共享契约**是代码模块，已经在 `apps/` 与 `packages/` 中分开（见根 [README](../README.md) 与 [ADR-0001](../docs/adr/ADR-0001-monorepo-结构.md)）。再建一份 `frontend/`、`backend/` 只会出现两套目录、两处代码。
- **Nginx / Redis / PostgreSQL** 是运行组件（进程/容器），不是业务源码模块：代码不会 import nginx，也不会把 Redis 当模块放进 `apps/`。它们的位置是 `deploy/` 的配置 + 运行时的容器/本机服务。
- 之前没有落下 `deploy/` 是脚手架阶段的简化（用户要求先不拉 Docker）；现在把**拓扑、配置入口和职责**先占位，但**仍不启动它们**。

## 目标拓扑（单机最终形态）

```text
浏览器
  │  http(s)://<host>
  ▼
Nginx（web 容器 / 反向代理）
  ├─ /              → apps/web 构建产物（静态文件）
  ├─ /api/*         → apps/api（Fastify，127.0.0.1:3000 / 容器内 api:3000）
  └─ /media/*       → 本地媒体目录（只读挂载；Range / 206；后续配合短时签名）

apps/worker（后台进程，无公网端口）──→ PostgreSQL /（可选）Redis
apps/api ───────────────────────────→ PostgreSQL /（可选）Redis
services/inference（独立 GPU 主机，Python）──→ 只写 inference_result / 推理结果文件
```

## 组件边界（提前划好，按需启用）

| 组件 | 代码 / 配置位置 | 现在状态 | 职责与边界 |
|---|---|---|---|
| 前端 Web | `apps/web/` → 构建 `dist/` | ✅ 脚手架可运行（Vite :5173） | Vue 3 + Element Plus；开发期 Vite 代理 `/api`；生产由 Nginx 托管静态文件 |
| 后端 API | `apps/api/` | ✅ 脚手架可运行（Fastify :3000） | 所有业务接口唯一入口：`/api/health`、`/api/meta`；不代理媒体字节 |
| 后台 Worker | `apps/worker/` | 🟡 仅占位骨架 | 锁租约回收、聚合触发、离职 7 天扫描、日志清理；不暴露 HTTP |
| 共享契约 | `packages/shared/` | ✅ 冻结常量/角色 | 前后端共享常量与类型；不依赖任何运行组件 |
| 独立推理 | `services/inference/` | ⏳ P1（M9/M10） | Python 独立服务/GPU 主机；只写推理结果，不写人工标注/计数/锁 |
| Nginx | `deploy/nginx/` | 🟡 草案，未启用 | 生产静态托管 + `/api` 反代 + `/media` Range/206 + 后续签名校验；不是业务代码 |
| PostgreSQL | 本机（T03）/ 后续容器 | ⏳ T03 接入 | **唯一真值库**；本机原生安装，不用 Docker；生产再容器化 |
| Redis | 暂不建目录 | ⏳ 可选，P0 暂不启用 | 只做会话/缓存/队列/锁心跳辅助，**不承载真值**；没有 Redis 时全部落 PostgreSQL；等真正需要再起容器与 `REDIS_URL` |
| Docker Compose | 计划 `deploy/compose.yaml` | ⏳ 部署/T08 时再建 | 单机编排 web/api/worker/postgres/redis；现在没有 Docker，也**不创建会误导人的不可用 compose 文件** |
| 媒体目录 | 运行时环境变量 `MEDIA_ROOT` | ⏳ T05/T08 接入 | 仓库外只读挂载；分段 2 秒视频；由 Nginx 直出 |

## 数据流与端口约定（现在已生效的）

| 场景 | 入口 | 说明 |
|---|---|---|
| 本机开发前端 | `http://127.0.0.1:5173` | Vite dev server；`/api` 代理到 `127.0.0.1:3000` |
| 本机开发 API | `http://127.0.0.1:3000/api/*` | Fastify；仅绑定 `127.0.0.1` |
| 生产静态/API | `https://<host>/`、`https://<host>/api/*` | 由 Nginx 同源提供，所以 API 不需要 CORS |
| 媒体 | `/media/...`（规划） | 只读挂载媒体目录 + Range；API 只负责校验并签发地址，不转发视频字节 |

## 环境变量（规划，不会写进仓库）

- API 现在：`PORT=3000`、`WEB_ORIGIN=http://localhost:5173`（见 `apps/api/.env.example`）
- T03 增加：`DATABASE_URL=postgresql://...`（本机 PostgreSQL 16）
- 以后可选：`REDIS_URL`（只有启用 Redis 时才需要）、媒体签名密钥/媒体根路径
- `.env` 永不入库（`.gitignore` 已排除）；`.env.example` 只留变量名与示例值

## 本目录的约束

- 不在这里写业务逻辑；只放部署说明、反向代理/容器/环境模板
- `deploy/nginx/default.conf` 是**未来生产草案**，当前 `pnpm dev` 不读取、不启动 Nginx
- Git 指令由用户操控，AI 不运行 git 命令（`AGENTS.md` §3 第 7 条）
- 启用任一运行组件前先更新任务流与 `docs/交接文档.md`
