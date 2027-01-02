# nine-axis-label

犬类行为视频标注管理系统（≤10 人在线）：把单机 PySide6 滑窗标注工具重构为 Web 系统。当前为 11 张业务表（五表核心 + `data_video` + 标注终判/共享审计 + 音频两表 + 姿态小集群），14 个迁移；旧 PRD 中的旧业务口径保留作历史参考。

> **2027-01-02 最新（四）**：按用户修订落地**音频候选工作台**（[ADR-0031](docs/adr/ADR-0031-音频两表与候选区间切分.md)、[音频 PRD v0.3](docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md)）：只建 `data_audio` + `audio_result` 两表、`source` 作为区间字段、只用 embedding（base/tuned 独立可选，不用门控/分类输出）、只扫描文件夹不传 CSV、默认 GPU（独立 CUDA venv，失败不静默回退）、阈值/区间可调并复用逐窗缓存、内存队列不建任务表、Range 源文件预览、导出 join `audio_result`。本地两段真实视频 GPU 实测：冷缓存墙钟 9.5–11.2s、170.24s/113 窗前向约 2.02s（CPU 对照 16.70s）、显存峰值 789 MiB / 4096 MiB；写入 31 条候选（base 15/tuned 16），`audio_result` 为空，五票/终判/正式参考/阈值校准未实现。同期落地**姿态小集群**（`pose_cluster` + `data_pose.cluster_id/cluster_seq`，227 窗回填 46 组；[ADR-0032](docs/adr/ADR-0032-姿态窗口小集群.md)）、**超管账号管理** `/app/accounts` + `PATCH /api/auth/users/:userId`（[ADR-0033](docs/adr/ADR-0033-超管账号管理.md)）、**自动备份** `scripts/backup-db.mjs` + 每日 03:30 Windows 任务（保留 14 天；[ADR-0034](docs/adr/ADR-0034-数据库自动备份与14天保留.md)）、**毫秒剪切仅设计文档**（[ADR-0035](docs/adr/ADR-0035-毫秒级视频剪切脚本设计.md)）、**Milvus 只读连通 + RAG v0.2 计划**（[ADR-0036](docs/adr/ADR-0036-本地Milvus连通与RAG规划.md)）。验证：隔离库 API **27 文件/170 项**、Python `audio_dog` **145 项**、无头 Edge 账号+姿态 **31 项** + 音频工作台 **32 项**通过；根 `pnpm typecheck`/`pnpm build` 通过；业务库 8 账号/227 窗/46 集群/31 音频候选/0 音频标注；备份任务已试跑。功能提交 `556c14b`。以下旧条目保留为历史。
>
> **2027-01-02 最新（三）**：审计扩展与超管查询（[ADR-0026](docs/adr/ADR-0026-审计扩展与超管审计查询.md)）、预留数据导出/账号管理权限（[ADR-0027](docs/adr/ADR-0027-预留数据导出与账号创建管理权限.md)）、`annotation_result.label` 最终标签（[ADR-0028](docs/adr/ADR-0028-annotation_result-label作为当前最终标签.md)）、8 表/80 列中文备注与 Prisma 注释、API 连接会话固定 UTC（[ADR-0029](docs/adr/ADR-0029-数据库连接会话固定UTC.md)）已落地。迁移 `20270102034000_audit_reserved_permissions`、`20270102035000_annotation_final_label`、`20270102036000_table_column_comments` 已应用（迁移前备份 `runtime-data/backups/nine_axis_label-before-audit-label-comments-20270102-034040.dump`，克隆库预演通过）。新增仅超管 `/app/audit` 与 `GET /api/audit-logs`；`annotation_result.label` 在满五票多数≥3 或管理员终判时写入；账号列表/建号接口按 `canManageUsers` 校验。业务库当前 8 账号/227 窗/8 标注（`label` 非空 1 条）/1 条管理员终判/6 计件/38 审计（含界面验证真实登录与登录失败事件，只增）；隔离测试库全量 API **24 文件 / 145 项通过**，无头 Edge **34 项通过**，根 typecheck/build 通过；临时测试库已删除。**音频 Phase 0 已落盘**（[ADR-0030](docs/adr/ADR-0030-音频Phase0嵌入实验与模型资产入库.md)、[音频 PRD v0.2](docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md)、[音频 Phase 0 报告](docs/音频Phase0-模型相似度实验.md)）：最小模型资产（BEATs+活跃 dog-v2+门控，10 文件/SHA/LFS）、17 段 BigSoundBank CC0 样例、`audio_dog` CLI 与 50 项测试、2 段真实视频本地只读验证（170.24 s/113 窗 CPU 前向约 16.7 s）；临时参考 AUC 0.959 但 0.40/0.70 阈值不能直接使用，正式 10 条参考仍缺；**未建音频表/API/页面**。
>
> **2027-01-02 最新（二）**：查看他人结果改为一级可配置权限（[ADR-0025](docs/adr/ADR-0025-查看他人结果改为一级可配置权限.md)）——复用 `can_view_others_results`；迁移 `20270102023000_admin_view_others_results` 已应用，普通管理员默认开启、标注员默认关闭、超级管理员固定开启；全量 API 测试 **23 文件 / 135 项通过**，无头 Edge **9 项**通过；姿态页“其他标注员结果”按权限展示，五票/终判/抄送页未变。
>
> **2027-01-02 最新（一）**：切分中断恢复与单实例并发（[ADR-0021](docs/adr/ADR-0021-CSV切分一致性与计划单实例并发.md)）、五人众数抄送与普通管理员终判（[ADR-0022](docs/adr/ADR-0022-五人众数抄送与管理员终判.md)）、单张共享只增审计与备份边界（[ADR-0023](docs/adr/ADR-0023-标注并发审计与备份边界.md)）、AI 问答浮窗（[ADR-0024](docs/adr/ADR-0024-AI问答浮窗与外部模型接入.md)）已落地。迁移新增 `can_handle_confuse` 权限、`is_confuse/confuse_at/labeler_N_updated_at`、`admin_annotation_result`、`audit_log`；新增管理员 `/app/review` 与内部页全局 AI 浮窗（真实 DeepSeek `deepseek-flash`，未接知识库/RAG）。全量 API 测试在独立临时测试库 **23 文件 / 133 项通过**，无头 Edge 界面 14 项通过；业务库 8 条标注/227 窗/8 账号保留、密码未被测试重置；API 已重启健康。详见 [架构评审-2027-01-01.md](docs/架构评审-2027-01-01.md) 的逐项修复复核与 [进度记录](docs/开发过程记录.md)。
>
> **2027-01-01 最新（五）**：普通管理员默认具备标注权限（[ADR-0020](docs/adr/ADR-0020-普通管理员默认具备标注权限.md)）——迁移把 `role.admin.can_label` 置 true，普通管理员也可标注（仍受超管权限管理，二级权限仍仅超管）。
>
> **2027-01-01 最新（四）**：统一标注员身份 + 动态空列（[ADR-0019](docs/adr/ADR-0019-标注员统一身份与动态空列占用.md)）——`annotator` 与 `labeler_1..5` 同 role 同身份，任何 `can_label` 账号均可标注（普通管理员口径见上条 ADR-0020）；每窗动态占最小空列并写标签/时间/`labeler_N_user_id`，5 列满 409 `WINDOW_FULL`；测试结果已清零供手工标注；API 全量 **99 passed**。
>
> **2027-01-01 最新（三）**：补充 `labeler_1..5_user_id` 追责字段（[ADR-0018](docs/adr/ADR-0018-标注结果列补充user_id追责字段.md)）——`annotation_result` 每个 labeler 槽位记录标签 + 时间 + 标注人 UUID（FK user、索引、同空同有 CHECK）；回填现有 `labeler_1='站'` 结果；写入/读取/活动/注销按 user_id 归属；基准复测 200 窗逐窗 121.36 ms vs 5 条批量 29.53 ms；API 全量 **98 passed**。
>
> **2027-01-01 最新（二）**：多标注员结果列落地（[ADR-0017](docs/adr/ADR-0017-多标注员结果列与逐窗写入.md)）——`labeler_1..5` 不放 `data_pose`；`annotation_result` 临时扩 `labeler_1..5` 五列与 `labeler_1_at..5_at`（旧 `annotator_id/label` 可空兼容）；新增 `labeler_1..5` 标注账号固定写各自列，原子条件写/唯一约束实现“锁列”（不用表锁）；保持逐窗即时写入，DB 基准见 [性能记录-标注写入.md](docs/性能记录-标注写入.md)（200 窗单条 130.37 ms vs 5 条批量 31.27 ms）；真实页面已用 `labeler_1` 标注首窗验证（`annotation_result.labeler_1='站'`）。
>
> **2027-01-01 最新**：权限分级与数据资产已落地（[ADR-0016](docs/adr/ADR-0016-权限分级与前端元数据权限及数据资产.md)）——`role` 新增 `vision_data`（可视化前端元数据，默认 true），一级权限 `canLabel` + `visionData` 由超管左右开关分别控制普通管理员/标注员，二级权限（查看标注进度、查看他人结果、导入切分、数据资产）写死仅超管，通用权限本轮暂不做；新增 `GET/PATCH /api/roles/permissions` 与 `GET /api/data-assets`（仅超管）；个人主页新增“数据资产”面板（超管双圆盘：姿态数据按秒数占比 + 音频空态；其他角色入口可见但点开暂无权限）；姿态标注页“当前片段”新增“隐藏/展开元数据”按钮（普通管理员/标注员默认展开，超管可关闭，无权限点击提示暂无权限）；同一份样例视频按 2/3/4/5 秒切分入库共 227 窗（89/59/44/35），3/4/5 秒位于 `runtime-data/media/pose-assets/{3s,4s,5s}`。
>
> 以下为 2026-12-28 阶段记录：**2026-12-28 最新**：CSV 切分计划第一版已落地并跑通（[ADR-0015](docs/adr/ADR-0015-CSV切分计划与data_pose窗口写入.md)）——`data` 已更名 `data_pose`，新增 `data_pose.video_id`（NOT NULL UNIQUE → `data_video.video_id`）与 `data_video.materialized`；`/app/data/import` 改为 CSV 切分计划页：超管上传 CSV、填视频文件夹/输出文件夹、选体型 → 服务端扫描固定 2 秒窗（120 槽、窗口内现存行全部有效且有效行≥100）→ 同页审阅计划/剔除/警告 → 确认后只向输出目录写 `labels_txt/win_XXXXXX.txt`，并事务写入 `data_pose` 与逻辑 `data_video`（`materialized=false`），不生成实体视频、不用 GPU；计划/窗口/状态保存在 `D:\nine-axis-label-data\split-plans\<planId>\`。时间/序号无法解析、重复或倒序会阻断整份扫描，窗口内无效九轴行整窗剔除；真实视频时钟校准本轮不做。旧 185 条 `data_video` 及 `media\slices` 对应文件已清理（`media\slice` 36 个无引用旧文件保留），当前 `data_pose` 0 行、`data_video` 0 行、`video_id` 下一值 1；API **61 passed**；无头 Edge 确认流程 15 项 + 表单上传/取消 9 项通过，截图/报告在 `D:\nine-axis-label-data\split-test-20261228\`。下一步：真实视频时间精度/时钟校准、物理视频切片与正式标注接入 `data_pose`/`data_video`（`segmentSeconds` 分配校验、超管分配标注权限）。
>
> 以下为 2026-12-27 阶段记录（其中 `data`、185 条实验切片、导入页等口径已被上方 2026-12-28 更新）：**框架脚手架 + 数据库连接 + 五表最小核心 schema + 开发登录 + 内部首页三栏目骨架 + 个人主页第一版 + 超管网页离线视频导入页（含按哈希+秒数+体型去重，GPU FastAPI 切分） + 外部首屏三幕开场首版 + 姿态标注实验切片视频预览**（2026-12-27，ADR-0014）：旧 6 张账号表与旧迁移已删除；当前数据库为 `role` / `user` / `data` / `annotation_result` / `salary_counter` 五张核心业务表 + 离线切片表 `data_video`（`role` 3 行种子、`user` 3 个开发过渡账号、`data` 0 行）。Fastify 已通过 Prisma 7 连接本机 PostgreSQL 16；登录成功后进入 `/app` 内部首页，首页与顶栏提供“了解项目 / 姿态标注 / 音频标注”三个栏目（了解项目为简介页；**姿态标注为实验切片视频预览**：读取 `data_video`，按 2/3/5 秒与体型分组，原生 video + Range 206，三身份均可看；音频仍为“即将开放”占位页）；顶栏头像进入 `/app/profile` 个人主页（账号概览月度标注折线图、侧栏按需修改密码/只读权限总览/隐私说明、退出登录二级确认、开发期注销账号）。公开首屏 `/` 首次打开播放约 5.1 秒三幕开场首版，可点击/Esc 跳过。超管在权限总览点击「数据导入与切分」→ `/app/data/import` 上传 MP4、填写本机输出文件夹、选 1–10 秒/段与小/大体型、查看进度；完成后写 `data_video`（URL/路径/起止秒数等）。同一源哈希+相同秒数+相同体型再次上传会被拒绝并弹窗提醒（可改秒数/体型）；**`data` 字段与 185 条实验切片本轮不改，不物化进 `data`**。下一步：CSV 上传 → 切分文档 → 超管审核 → 执行切分/txt → 写入正确的 `data`（含 `video_id` 外键），随后正式标注、`segmentSeconds` 分配校验与超管分配标注权限。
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
├─ services/    独立 Python 服务：services/inference 承载 GPU 切片 FastAPI 与后续推理规划
├─ scripts/     离线与运维脚本（规划中）
└─ tests/       集成测试（规划中）
```

## 当前已完成什么

- pnpm monorepo 与统一 TypeScript 配置；
- Fastify API：`GET /api/health`（含数据库连通状态）、`GET /api/meta`；已用 Prisma 7 + `@prisma/adapter-pg` 连接 PostgreSQL 16；
- **数据库模型**：当前 11 张业务表/14 个迁移（`role`、`user`、`data_pose`、`data_video`、`pose_cluster`、`annotation_result`、`admin_annotation_result`、`audit_log`、`salary_counter`、`data_audio`、`audio_result`）；全表/列中文 COMMENT；2027-01-02 全量 API 测试 **27 文件/170 项**（隔离测试库）；早期阶段测试数保留在历史记录中；
- Vue 3 + Element Plus 前端：`/` 宠派智能科技品牌首屏（按批注删除管线、通知/教程/任务广场与 hero 按钮，顶部右侧保留桌面/手机可见的「登录」小按钮，右下角新增举相机拍小狗的摄影师原创插画；**2026-12-23 开场三幕首版**：0–1s 小狗偏左走两步 → 斜向后拉进入近黑重边方形取景框 + 圆形对焦环 → 拉远回首页、hero/顶栏文字平稳升起；桌面横向视口首开约 5.1s，可点击/Esc 跳过，≤720px、竖屏平板或减少动效不播）、`/login` 开发登录（真实调用后端，成功后进入 `/app`；已登录访问自动进 `/app`；退出回登录页）、`/app` 内部首页（统一内部壳 + 顶栏“了解项目 / 姿态标注 / 音频标注”三栏目；`/app/about` 简介页、`/app/pose` 为**姿态视频预览**：方案选择（2/3/5 秒与体型）、原生 video 自动静音循环、上一段/下一段、错误/空态；三角色统一可看，不写标注结果）、`/app/audio` 为超管音频候选工作台（扫描受管文件夹、base/tuned、阈值/区间、GPU 内存队列、候选与 Range 预览）；顶栏头像进入 `/app/profile` 个人主页，含修改密码、只读权限总览 `/app/profile/permissions`、隐私说明、退出登录与开发期注销账号；原创宠物 SVG、路由守卫、安全 redirect；超管建号界面与正式标注流程尚未接入）、`/scaffold` 原脚手架首页；脚手架旧冻结参数展示尚未随模型重置改写；
- 开发登录/鉴权：Node `scrypt` 密码哈希、HMAC 签名 HttpOnly Cookie（7 天）、`POST /api/auth/login|logout`、`GET /api/auth/me`、超管 `GET/POST /api/auth/users`；2026-12-23 新增当前用户 `POST /api/auth/change-password`、`DELETE /api/auth/me`（开发期硬删除本人账号、标注结果与计数，保留 `data`）与只读 `GET /api/auth/me/activity`（本月每日标注数）；个人主页退出登录/注销账号目前为二级确认（超管审核注销后续做）；`user` 表已有三个过渡账号（`superadmin` / `admin` / `annotator`，初始密码由 `DEV_INITIAL_PASSWORD` 配置）；不新增会话表、不做短信/自助注册；
- API 路由测试、类型检查与全量构建。
- 超管网页离线视频切分（2026-12-23；2026-12-24 改为 GPU FastAPI）：权限总览可点击入口 → `/app/data/import` 上传 MP4、选输出文件夹、1–10 秒/段、小/大体型 → `@fastify/multipart` 上传 + 进程内任务进度 → 每段 HTTP 调用 `services/inference` FastAPI 独立服务（与 TS 主链路解耦，可独立部署到 GPU 服务器；NVDEC `cuda` + `h264_nvenc`，`GPU_ID` 环境变量默认 0；`GPU_SPLIT_URL` 默认 `127.0.0.1:8001`）→ 事务写 `data_video`（`video_id` 自增、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`，无额外字段）；文件名 `{small|large}_{hash12}_{源视频文件名14位时间戳}_{0001递增}.mp4`，正常段结束秒数=下一段开始秒数；同一输出目录/`file_path` 已存在则拒绝；任务状态仅内存（不建任务表、不引入 Redis），已入库/落盘结果保留；页面只显示进度与完成摘要，不渲染切片视频。CLI 保留为开发辅助，同样走 GPU FastAPI；
- 离线切片去重（2026-12-24，ADR-0010）：去重键 = 源 MP4 的 SHA-256 前 12 位 + `pet_size` + `segment_seconds`，同源同参数才拒绝（409 `VIDEO_ALREADY_SPLIT`），同源改秒数/体型允许；不新增 `source_hash` 字段，哈希从 `data_video.file_path` 文件名读取；前端弹窗「该视频已经切分过」并显示原视频/已有秒数体型。用户当前已用 `gugugaga.mp4` 切出 185 行：5 秒/小体型 36 行（video_id 1–36）、2 秒/小体型 89 行（37–125）、3 秒/大体型 60 行（126–185），输出 `D:\nine-axis-label-data\media\slices`；2026-12-25 测试后已把 sequence 调回 185（下一次新切分 186；测试临时行已清）；旧的 `D:\nine-axis-label-data\media\slice` 36 个旧文件仍在；`data` 表 0 行；
- **姿态标注实验切片视频预览（2026-12-27，ADR-0014）**：新增只读 `GET /api/pose/clips`（可选 `segmentSeconds` + `petSize`；默认 2 秒/小体型，按 `data_video` 实时分组，当前 2s/small 89、3s/large 60、5s/small 36；三身份 active 登录可读）与 `GET /api/pose/clips/:videoId/video`（按 videoId 查 `file_path`，Node 流式 Range 200/206/416 + HEAD，不使用 `file://`，不泄露路径）；`/app/pose` 改为 `AppPoseView.vue`；`data` 字段/数据不改、不新增迁移、不把 185 条实验切片物化为 `data`。附带修复 `videoSplit.ts` 提交后清理 staging 失败会误删成品的问题。已验证：API 50 passed；根 typecheck/build 通过；无头 Edge 三账号 E2E 72 项通过（真实播放、2/3/5 秒切换、下一段、媒体全 206、移动端无溢出、无异常）；证据在 `D:\nine-axis-label-data\pose-preview-20261227\`（仓库外）；

## 注意

- **Git 指令由用户操控**：AI 不执行任何 git 命令，只产出文件变更与建议提交信息（见 `AGENTS.md` §3 第 7 条）。
- 开发过程记录见 [docs/开发过程记录.md](docs/开发过程记录.md)；详细原文以 DSH 会话为准。
- 本机 PostgreSQL 16 与 RTX 3050 Laptop 4GB（驱动 610.91，CUDA 12.8 PyTorch 2.7.1 + torchaudio 2.7.1）已用于音频验证；GPU 切片服务仍使用 NVDEC+NVENC，音频模型不混入 Fastify。Docker Desktop 与既有 Milvus v2.4.0 容器当前保持运行（仅 RAG 连通验证，未建 collection/向量）；主链路不依赖 Docker/Redis/nginx。自动备份只覆盖数据库；媒体/模型/源文件另按指南备份。
- 下一步候选：正式 10 条参考音频与真实评测 → 阈值校准；音频候选审核/发布、五票与管理员终判；明确是否将 Milvus/RAG 作为正式依赖并实施；毫秒剪切脚本按设计评审后再决定实现；异地/加密备份与上线安全包。
- 部署/运行组件（Nginx / Redis / PostgreSQL / Docker）的边界提前写在 [deploy/README.md](deploy/README.md)；当前只有未启用的 Nginx 草案，不启动任何容器。
