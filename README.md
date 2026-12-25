# nine-axis-label

犬类行为视频标注管理系统（≤10 人在线）：把单机 PySide6 滑窗标注工具重构为 Web 系统。当前按 2026-12-22 用户审阅的五表最小核心方案推进；旧 PRD 中的 2 秒分段、集群锁、5 人标注、审核抽检与训练导出设计暂留作后续业务参考。

> 当前阶段：**框架脚手架 + 数据库连接 + 五表最小核心 schema + 开发登录 + 内部首页三栏目骨架 + 个人主页第一版 + 超管网页离线视频导入页（含按哈希+秒数+体型去重，GPU FastAPI 切分） + 外部首屏三幕开场首版**（2026-12-24）：旧 6 张账号表与旧迁移已删除；当前数据库为 `role` / `user` / `data` / `annotation_result` / `salary_counter` 五张核心业务表 + 离线切片表 `data_video`（`role` 3 行种子、`user` 3 个开发过渡账号）。Fastify 已通过 Prisma 7 连接本机 PostgreSQL 16；登录成功后进入 `/app` 内部首页，首页与顶栏提供“了解项目 / 姿态标注 / 音频标注”三个栏目（了解项目为简介页，姿态/音频为“即将开放”占位页）；顶栏头像进入 `/app/profile` 个人主页（账号概览月度标注折线图、侧栏按需修改密码/只读权限总览/隐私说明、退出登录二级确认、开发期注销账号）。公开首屏 `/` 首次打开播放约 5.1 秒三幕开场首版，可点击/Esc 跳过。超管在权限总览点击「数据导入与切分」→ `/app/data/import` 上传 MP4、填写本机输出文件夹、选 1–10 秒/段与小/大体型、查看进度；完成后写 `data_video`（URL/路径/起止秒数等）。同一源哈希+相同秒数+相同体型再次上传会被拒绝并弹窗提醒（可改秒数/体型）；下一步按用户需求做切片播放/渲染/标注实际流程。
>
> 首屏开场待办：2026-12-23 用户指出第三幕把摄影师与首页文案放进仍在相机取景器里的画面不合逻辑，须改为“先离开取景器，再同时看见真实场景中的人和狗”；当前磁盘上的实现仍是首版，尚未按新逻辑重做。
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
python -m pip install -r services\inference\requirements.txt   # GPU FastAPI 切片服务依赖
pnpm dev
```

- 前端首屏（宠派智能科技品牌页）：http://127.0.0.1:5173/
- 开发登录（真实登录；三个过渡账号：superadmin / admin / annotator，初始密码见 apps/api/.env 的 DEV_INITIAL_PASSWORD）：http://127.0.0.1:5173/login
- 内部首页（登录后自动进入，需登录；三栏目骨架）：http://127.0.0.1:5173/app
- 原脚手架首页：http://127.0.0.1:5173/scaffold
- 后端健康检查：http://127.0.0.1:3000/api/health（含数据库 `SELECT 1` 状态）
- 后端元信息：http://127.0.0.1:3000/api/meta
- GPU 切片 FastAPI 服务（`pnpm dev` 已一并启动）：http://127.0.0.1:8001/health

其他命令：

```powershell
pnpm test       # Fastify 路由测试（Vitest）
pnpm typecheck  # shared / api / web / worker 类型检查
pnpm build      # 全量构建
pnpm --filter @nine-axis-label/api seed:dev  # 写入/重置三个开发过渡账号
pnpm dev:inference  # 单独启动 services/inference FastAPI GPU 切片服务；跑切片/上传相关 API 测试前需先启动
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
- **五表最小核心 schema + data_video**：`role`（角色+权限合并，3 个种子角色）、`user`、`data`、`annotation_result`、`salary_counter`、`data_video`（2026-12-23 新增离线切片表）；旧 6 表已删除；API 测试共 33 项（health 3 + core-schema 9 + auth 9 + profile-auth 3 + profile-activity 2 + video-split 3 + data-video 2 + video-imports 2，真实 PostgreSQL）；
- Vue 3 + Element Plus 前端：`/` 宠派智能科技品牌首屏（按批注删除管线、通知/教程/任务广场与 hero 按钮，顶部右侧保留桌面/手机可见的「登录」小按钮，右下角新增举相机拍小狗的摄影师原创插画；**2026-12-23 开场三幕首版**：0–1s 小狗偏左走两步 → 斜向后拉进入近黑重边方形取景框 + 圆形对焦环 → 拉远回首页、hero/顶栏文字平稳升起；桌面横向视口首开约 5.1s，可点击/Esc 跳过，≤720px、竖屏平板或减少动效不播）、`/login` 开发登录（真实调用后端，成功后进入 `/app`；已登录访问自动进 `/app`；退出回登录页）、`/app` 内部首页（统一内部壳 + 顶栏“了解项目 / 姿态标注 / 音频标注”三栏目；`/app/about` 简介页、`/app/pose` 与 `/app/audio` 为“即将开放”占位页；顶栏头像进入 `/app/profile` 个人主页，含修改密码、只读权限总览 `/app/profile/permissions`、隐私说明、退出登录与开发期注销账号；原创宠物 SVG、路由守卫、安全 redirect；超管建号界面与真实标注流程尚未接入）、`/scaffold` 原脚手架首页；脚手架旧冻结参数展示尚未随模型重置改写；
- 开发登录/鉴权：Node `scrypt` 密码哈希、HMAC 签名 HttpOnly Cookie（7 天）、`POST /api/auth/login|logout`、`GET /api/auth/me`、超管 `GET/POST /api/auth/users`；2026-12-23 新增当前用户 `POST /api/auth/change-password`、`DELETE /api/auth/me`（开发期硬删除本人账号、标注结果与计数，保留 `data`）与只读 `GET /api/auth/me/activity`（本月每日标注数）；个人主页退出登录/注销账号目前为二级确认（超管审核注销后续做）；`user` 表已有三个过渡账号（`superadmin` / `admin` / `annotator`，初始密码由 `DEV_INITIAL_PASSWORD` 配置）；不新增会话表、不做短信/自助注册；
- API 路由测试、类型检查与全量构建。
- 超管网页离线视频切分（2026-12-23；2026-12-24 改为 GPU FastAPI）：权限总览可点击入口 → `/app/data/import` 上传 MP4、选输出文件夹、1–10 秒/段、小/大体型 → `@fastify/multipart` 上传 + 进程内任务进度 → 每段 HTTP 调用 `services/inference` FastAPI 独立服务（与 TS 主链路解耦，可独立部署到 GPU 服务器；NVDEC `cuda` + `h264_nvenc`，`GPU_ID` 环境变量默认 0；`GPU_SPLIT_URL` 默认 `127.0.0.1:8001`）→ 事务写 `data_video`（`video_id` 自增、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`，无额外字段）；文件名 `{small|large}_{hash12}_{源视频文件名14位时间戳}_{0001递增}.mp4`，正常段结束秒数=下一段开始秒数；同一输出目录/`file_path` 已存在则拒绝；任务状态仅内存（不建任务表、不引入 Redis），已入库/落盘结果保留；页面只显示进度与完成摘要，不渲染切片视频。CLI 保留为开发辅助，同样走 GPU FastAPI；
- 离线切片去重（2026-12-24，ADR-0010）：去重键 = 源 MP4 的 SHA-256 前 12 位 + `pet_size` + `segment_seconds`，同源同参数才拒绝（409 `VIDEO_ALREADY_SPLIT`），同源改秒数/体型允许；不新增 `source_hash` 字段，哈希从 `data_video.file_path` 文件名读取；前端弹窗「该视频已经切分过」并显示原视频/已有秒数体型。用户当前已用 `gugugaga.mp4` 切出 185 行：5 秒/小体型 36 行（video_id 1–36）、2 秒/小体型 89 行（37–125）、3 秒/大体型 60 行（126–185），输出 `D:\nine-axis-label-data\media\slices`；2026-12-25 测试后已把 sequence 调回 185（下一次新切分 186；测试临时行已清）；旧的 `D:\nine-axis-label-data\media\slice` 36 个旧文件仍在；`data` 表 0 行；

## 注意

- **Git 指令由用户操控**：AI 不执行任何 git 命令，只产出文件变更与建议提交信息（见 `AGENTS.md` §3 第 7 条）。
- 开发过程记录见 [docs/开发过程记录.md](docs/开发过程记录.md)；详细原文以 DSH 会话为准。
- 本机 PostgreSQL 16 已安装运行、Navicat Premium 18 已安装；未安装 Docker、Redis、nginx。GPU 切片服务使用本机 RTX 3070 Ti（NVDEC+NVENC），`GPU_ID` 在 `services/inference/.env` 配置。下一步：切片列表/播放/渲染（Range 流式 vs 整段预取方案待评审）与标注实际流程；超管建号界面、管理员按人权限、5 人标注、审核、计件账本、离职、审计等后续按需再议。
- 部署/运行组件（Nginx / Redis / PostgreSQL / Docker）的边界提前写在 [deploy/README.md](deploy/README.md)；当前只有未启用的 Nginx 草案，不启动任何容器。
