 # AGENTS.md — 项目规则与项目地图

> 本文件是 AI 会话唯一入口。会话开始必读；修改本项目任何内容前先读完本文。
> 最后更新：2027-01-02（五）· 阶段：**审计扩展与超管审计查询 + 预留账号/导出权限 + 最终 label + 全表备注 + 数据库连接 UTC 修复（ADR-0026~0029）+ 音频 Phase 0（ADR-0030）**：迁移 `20270102034000_audit_reserved_permissions`、`20270102035000_annotation_final_label`、`20270102036000_table_column_comments` 已在克隆库预演并应用业务库；隔离测试库 **24 文件 / 145 项**、无头 Edge **34 项**、根 typecheck/build 通过；业务库 8 账号/227 窗/8 标注（`label` 非空 1 条）/1 终判/6 计件/38 审计（含界面验证登录事件）；提交 `8dd0f5f` 已推送；临时测试库/克隆库已删除；音频 Phase 0 已完成（最小模型资产/CC0 样例/CLI/报告，50 项测试、2 段真实视频只读验证；ADR-0030、PRD v0.2；正式 10 条参考仍缺，未建音频表/API/页面）。音频最小资产/CC0 样例/CLI/报告已入库（提交 `99f4e9e` 已推送，4 个 `.pt` 走 Git LFS；见开发过程记录第 58 节）。
>
> **2027-01-02（五）当前阶段**：用户批准并落地**音频候选工作台**（ADR-0031、音频 PRD v0.3）：仅两张音频表 `data_audio`/`audio_result`（迁移 `20270102150000_audio_two_tables`）、`source` 作为区间字段、不使用门控/分类输出、只用 base/tuned embedding（独立可选）、只扫描文件夹不传 CSV、默认 GPU（独立 `runtime-data/audio-gpu/venv`，torch 2.7.1+cu128；CUDA 不可用明确失败不静默回退）、低/高阈值与最短/最长区间可调、改阈值复用逐窗分数缓存、内存串行队列不建任务表、Range 预览、`audio_result` CSV join 导出（空表）。**姿态小集群**（ADR-0032，迁移 `20270102151000_pose_clusters`）：`pose_cluster` + `data_pose.cluster_id/cluster_seq`，每 5 窗一组，227 窗回填 46 组，追加不重排/不补短尾，`/app/pose` 集群内导航；**超管账号管理**（ADR-0033，`/app/accounts`、`PATCH /api/auth/users/:userId`，不硬删/不改角色/不吊销现有 Cookie）；**自动备份**（ADR-0034，`scripts/backup-db.mjs` + Windows `NineAxisLabel-DailyBackup` 每日 03:30，保留 14 天，真实恢复演练通过）；**毫秒剪切仅设计文档**（ADR-0035，未实现脚本）；**Milvus 只读连通 + RAG v0.2 计划**（ADR-0036，未建 collection/知识表/API/UI）。验证：隔离库 API **27 文件/170 项**、Python `audio_dog` **145 项**、无头 Edge 账号+姿态 **31 项**与音频工作台 **32 项**通过；业务库 14 迁移/11 业务表/8 账号/227 窗/46 集群/31 音频候选（base 15/tuned 16）/`audio_result` 0 行。GPU 本地真实视频：2 段、冷缓存墙钟 9.5–11.2s、170.24s/113 窗前向约 2.02s（CPU 16.70s）、显存峰值 789 MiB/4096 MiB；临时参考 3 条、默认阈值 0.40/0.70 仍未校准，正式 10 条参考、音频五票/管理员终判/自动发布未实现。根 typecheck/build 通过；克隆库与隔离测试库已删除，仅保留业务库 `nine_axis_label`。本轮功能/迁移/测试与文档提交 `556c14b`（`feat: 落地音频候选工作台、姿态小集群、账号管理与自动备份`）；后续文档哈希记录见开发过程记录第 59 节尾注与全局日志。
>
> 上一阶段（2027-01-02 早）：**切分可靠性与单实例并发 + 五人众数抄送/普通管理员终判 + 共享审计 + AI 问答浮窗 + 查看他人结果权限（ADR-0021~0025）**：迁移 `20270102000000_annotation_confuse_admin_review_audit` 已应用；标注行锁/expectedUpdatedAt/满票冻结，管理员终判独立表，五票不改；CSV 逐窗 staging→硬链接发布校验→最后单 DB 事务，带 manifest/启动对账与单实例 advisory lock（仅一个 API 实例）；隔离测试库 23 文件/133 项、无头 Edge 14 项通过；业务库数据保留、账号密码未被测试重置；AI 问答无知识库、未做 RAG；用户验收后追加 ADR-0025 查看他人结果改为一级可配置（admin 默认开、annotator 默认关、超管固定开，迁移 `20270102023000`，隔离库 23 文件/135 项、无头 Edge 9 项通过）。更早：**2027-01-01 普通管理员默认具备标注权限（ADR-0020）**：用户纠正普通管理员也有标注权限、只是受超管管理；迁移 `20270101200000_admin_can_label` 把 `role.admin.can_label` 置 true（权限页超管仍可开关，二级权限仍仅超管）；此前统一标注员身份 + 动态空列（ADR-0019）：`annotator` 与 `labeler_1..5` 同角色同身份，所有 `can_label` 账号均可标注（现含 admin）；每窗按 `labeler_N_user_id` 找本人列（有则更新不重复计数），无则动态占最小空列（可带期望 `slotNo`，被占 409 `SLOT_LOCKED`，满 5 列 409 `WINDOW_FULL`）并写标签/时间/user_id，首次占列 `salary_counter +1`；测试结果已按用户要求清零（`annotation_result`/`salary_counter` 各 0 行，227 条数据与 8 账号保留），API 全量 **99 passed**。更早：`labeler_1..5_user_id` 追责字段（ADR-0018）、多标注员结果列（ADR-0017）：`annotation_result` 新增 `labeler_1..5_user_id`（FK user/索引/与标签时间同空同有 CHECK），回填现有 `labeler_1='站'` 的 user_id；写入/读取/活动/注销改按 user_id 归属，他人 user_id 的列 409 拒绝覆盖；基准复测单条 200 窗 121.36 ms vs 5 条批量 29.53 ms；API 全量 **98 passed**。更早同日：多标注员结果列（ADR-0017）：`labeler_1..5` 不放 `data_pose`，`annotation_result` 临时扩 `labeler_1..5` 与 `labeler_1_at..5_at`（旧 `annotator_id/label` 可空兼容）；新增 `labeler_1..5` 标注账号固定写各自列，原子条件写/唯一约束实现“锁列”（不用表锁/advisory lock）；保持逐窗即时写入，DB 基准 200 窗单条 130.37 ms vs 5 条批量 31.27 ms 后不做批量/集群；真实页面 `labeler_1` 已标注首窗（`annotation_result.labeler_1='站'`，`salary_counter(labeler_1)=1`）。更早同日：**权限分级落地（ADR-0016）**：`role.vision_data` 前端元数据显隐权限（默认 true，超管可关闭）；一级权限 `canLabel`+`visionData` 由超管双开关控制 admin/annotator，二级权限（查看进度/查看他人结果/导入切分/数据资产）写死仅超管，通用权限暂不做；`/api/roles/permissions` 权限管理与 `/api/data-assets` 数据资产接口完成；个人主页新增“数据资产”双圆盘（仅超管可看、其他角色点开暂无权限）；姿态页新增“隐藏/展开元数据”按钮（无权限点击提示暂无权限）；同一视频 2/3/4/5 秒样例共 227 窗（89/59/44/35）已切分入库。
> 历史阶段：T01/T02 脚手架 + T03a 数据库连接 + **五表最小核心 schema 已按用户审阅重置落地**（旧 6 表/旧 T03b 计划已作废）+ **开发登录/三个过渡账号已完成** + **登录后内部首页三栏目骨架已完成** + **个人主页第一版已完成**（顶栏头像入口、修改密码、只读权限总览、退出登录与开发期注销）+ **超管网页离线视频导入/切分已完成**（旧单 MP4 页面已退出主链路）+ **离线切片去重已完成** + **GPU 切片 FastAPI 已完成（`services/inference` 独立服务，与 TS 主链路解耦）** + **外部首屏 `/` 开场三幕首版**（第三幕逻辑待按用户 12-23 意见重做）+ **姿态标注窗口预览与三路预热/首帧海报已完成**（`/app/pose`，Fastify Range 206；ADR-0014）+ **CSV 切分计划已完成**（2026-12-28，ADR-0015）+ **基础姿态标注界面已完成**（2026-12-31：9 个姿态标签由接口下发，`PUT /api/pose/clips/:videoId/annotation` 一人一结果写 `annotation_result` + `salary_counter`，提交后自动跳下一段）；下一步做真实视频时钟校准（用户要求保留）、超管分配标注权限与 `segmentSeconds` 分配校验（每步先预告并等用户确认）

## 1. 项目一句话

将单机 PySide6 滑窗标注工具重构为可上线、≤10 人在线的犬类行为视频标注管理系统（2 秒分段、多人标注计数器离池、审核抽检、训练导出）。

关键口径速记：2 秒分段为标注单元 / 多人标注计数器满即离池（5（冻结））/ 审核抽检（10%（冻结））/ 聚合策略（max_confidence（冻结））/ ≤10 人在线 / PostgreSQL 唯一真值库 + Redis 辅助 / 单机 Docker 部署 + nginx/Caddy 媒体直出。

> **2026-12-22 阶段性重置**：用户审阅后决定先做核心最小 schema，后续再拓展兼容。旧 6 张账号表与旧 T03b-2/T03b-3 表清单全部作废；当前数据库为五张核心业务表 `role`（角色+权限合并）、`user`、`data`、`annotation_result`、`salary_counter`，并在 2026-12-23 按 ADR-0009 新增离线切片表 `data_video`。当前口径为“一人标注即完成、普通管理员仅可看标注员进度、超管全权限、薪资仅纯计数器”。与旧 PRD v2.7 多标注/审核/计件/集群/离职/审计等条款的冲突部分，当前阶段以 ADR-0008、ADR-0009 与 [docs/数据模型对齐.md](docs/数据模型对齐.md) 为准；PRD 全文待后续业务恢复时统一升版。

## 2. 当前阶段与下一步

- [x] PRD v2.4/v2.5 历史版本已清理；PRD v2.7（2026-12-20 定向修订）保留为旧业务需求基线（`docs/PRD/`），PRD v2.6 保留作历史；**2026-12-22 起当前数据模型与阶段口径以 ADR-0008 + `docs/数据模型对齐.md` 为准**
- [x] 术语表 `docs/glossary.md`（21 条，含旧称映射）
- [x] ADR-0001~0005（`docs/adr/`，均 Accepted）
- [x] monorepo 目录骨架（apps / packages / services / scripts / tests）与各级 README
- [x] 根 AGENTS.md（本文件）建立
- [x] 已完成：M0 需求冻结（2026-12-17，用户第 3 轮确认 18 项全部回复并落地 v2.6）
- [x] 已完成：PRD v2.6 清理、docs/交接文档.md；`docs/tasks.md` 已重写为 2–3 周审核版（T01–T18 P0 + T19–T23 P1），含审核问题与 PRD 冲突清单
- [x] 用户审核 `docs/tasks.md` §6（Q1–Q12）：2026-12-18 回复「全部接收」，P0/P1 范围与建议默认生效
- [x] T01 口径落地（审核结论/ADR-0006）与 T02 框架脚手架（pnpm workspace + Fastify API + Vue 3/Element Plus 首页，无 DB、无 Docker）
- [x] T03a 数据库连接：Prisma 7.10.1 + `@prisma/adapter-pg` + `pg` 接入本机 PostgreSQL 16；`/api/health` 执行 `SELECT 1` 返回 `database.status=ok`（历史：当时未建表；当前模型见下方 2026-12-22 条目）
- [x] 2026-12-20 Step 1 规则与口径：AGENTS §3 第 10 条「先说明、经确认后再动手」；三角色（取消 reviewer）；ADR-0007 + PRD v2.7；计件账本改为进入待训练池（`export_ready`）时同事务写入；计件=计数器，不建金额薪资表
- [x] T03b-1 账号与权限表（2026-12-20，历史方案）：6 表曾建成；**2026-12-22 已按用户审阅重置，旧 6 表、旧 migration、旧测试均已删除/替换**（旧文件备份在仓库外）
- [x] 2026-12-22 数据模型重置：**五表最小核心 schema 落地**——`role`（角色+权限合并，3 行种子）、`user`、`data`、`annotation_result`、`salary_counter` + 新 baseline migration + `down.sql` + `core-schema.test.ts`（9 项）；`user` 4 表空；old 6 表已不在库中；详见 [ADR-0008](docs/adr/ADR-0008-首期五表最小核心模型.md)、[数据模型对齐.md](docs/数据模型对齐.md)
- [x] 2026-12-22 前端首屏/登录界面预览：`/` 为宠派智能科技品牌首屏（原 `/landing` 重定向到 `/`），新增 `/login` 登录界面预览（仅前端校验与提示，未接真实鉴权），原脚手架首页移至 `/scaffold`；品牌首屏按用户批注删除管线、通知入口/弹层、使用教程、任务广场、hero 两个按钮与流程弹层，顶部右侧保留桌面/手机可见的「登录」小按钮（通知、教程留到登录后界面）；右下角新增原创摄影师举相机拍向左边小狗（轻微闪光与摆动、暂停同步停、≤720px 隐藏）
- [x] 2026-12-22 开发登录与三个过渡账号：`user` 表写入 `superadmin` / `admin` / `annotator`（开发初始密码按用户指定，`DEV_INITIAL_PASSWORD`）；Node `scrypt` 哈希、HMAC 签名 7 天 HttpOnly Cookie（不新增会话表）；`POST /api/auth/login|logout`、`GET /api/auth/me`、`GET/POST /api/auth/users`（仅 super_admin 建号）；登录页接入真实接口并支持已登录身份展示/退出；暂不做短信、自助注册、限流、改密、会话吊销与角色工作台
- [x] 2026-12-22 登录成功跳转内部首页与三栏目骨架：真实登录成功后 `router.replace` 到 `/app`（支持安全 `/app/*` redirect；已登录访问 `/login` 自动进 `/app`；退出回 `/login`）；新增 `/app` 统一内部壳（顶栏“了解项目 / 姿态标注 / 音频标注”、当前账号与退出登录）、`/app/about` 简介页、`/app/pose` 与 `/app/audio` “即将开放”占位页（admin 无标注权限提示）；首页提供欢迎语、三个选择卡片与本地原创宠物 SVG；未新增后端接口/表/统计，不做超管建号界面
- [x] 2026-12-23 外部首屏开场三幕动效：`/` 横向桌面首次打开/刷新播放约 5.1s——0–1s 小狗在中心稍偏左走两步到中心 → 1.0–2.6s 同一场景斜向后拉 8.2×→4.7×、近黑重边取景框与 HUD 渐入 → 2.6–3.1s 停顿 → 3.1–5.1s 继续拉远回首页，hero/顶栏/底部提示平稳升起、摄影师淡入；点击/Esc 跳过；`prefers-reduced-motion`、≤720px 或竖屏平板跳过；同文档 SPA 返回不重播，硬刷新重播；未改后端/DB/shared
- [x] 2026-12-23 个人主页第一版：顶栏头像/姓名链接 `/app/profile`，顶栏退出登录按钮移除；个人主页展示大号首字头像、`displayName`、`username`、`userId`（账号信息不显示密码行/哈希）；下方左侧账号设置侧栏（账号概览、修改密码、我的权限、隐私政策、退出登录、注销账号），右侧默认用通用折线图 `ProfileActivityChart` 展示本月每日标注数（接口 `GET /api/auth/me/activity`，只读、按上海时区、当前用户本人；无数据 0 基线）；修改密码/隐私/注销确认等点击后按需渲染；退出登录二级确认弹窗、注销账号二级确认面板（超管审核注销后续做）；开发期硬删除注销同一事务删本人 `annotation_result`、`salary_counter`、`user`，保留 `data`，清 Cookie，不设最后超管保护；`profile-auth.test.ts` + `profile-activity.test.ts` 后 API 26 项全过，无头 Edge 29 项检查通过（含权限卡片 hover 动效）+ 临时真实标注夹具折线图截图；未改 schema/DB
- [x] 2026-12-23 离线视频切分 CLI（本期只切分+本地存储+入库，不做前端/任务表）：`apps/api/src/media/videoSplit.ts` + `src/scripts/import-video.ts` + `test/video-split.test.ts`；1–10 秒逐段 ffmpeg H.264/AAC 转码，`{small|large}_{hash12}_{源文件名14位时间戳}_{0001递增}.mp4`，用户 `--out` 选输出文件夹；先临时目录，成功后移动并事务写 `data`（`txt_id`/源偏移/`video_url` 默认 file URL 可用 `--url-prefix`/`source_table` 原文件名）；同源重复切分拒绝；服务层校验操作者 `can_import_split`；API 测试 29 项全过（新增 3 项含真实 ffmpeg 小视频切分）；无 schema 变更
- [x] 2026-12-23 16:30 离线视频导入/切分修正为超管网页流程（替代上一条“仅 CLI”的做法）：新增 `data_video` 第六表（按用户指定仅 8 列：`video_id` 自增、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`；CHECK/索引/迁移/down；ADR-0009）；权限总览的 canImportSplit 卡片 → `/app/data/import`（`@fastify/multipart` 上传、`outputDir` 本机绝对路径、1–10 秒、small/large、内存任务队列进度、完成后事务写 `data_video`；不建任务表、任务状态仅 API 内存；旧 `data` 不再写）；`test/data-video.test.ts` + `test/video-imports.test.ts` 后 API **33 passed**；无头 Edge 导入 E2E **17 项通过**（临时 2.3s 视频 → 3 片段/3 行，随后清理，未用用户视频）；无头 Edge 个人主页旧 E2E 29 项记录保留。
- [x] 2026-12-23 16:57 修复导入页未选 MP4 时「开始切分」按钮被禁用且 `.button:disabled` 用 `cursor: wait`，鼠标显示转圈、误以为卡死：现在按钮仅上传中禁用，未选文件点击会明确提示先选择 MP4；重新进入导入页只恢复 queued/processing 任务，已完成历史任务不挡新上传；web typecheck/build 通过，无头 Edge 导入 E2E **19 项通过**。用户本人已用页面成功试切 177.341s 视频（5 秒/段、small、输出 `D:\nine-axis-label-data\media\slice`），`data_video` **36 行**（video_id 43–78）保存完好；测试未清理用户数据。
- [x] 2026-12-24 离线切片去重（ADR-0010，不新增字段）：去重键=源文件 SHA-256 前12位 + `pet_size` + `segment_seconds`（三者同才拒；同源改 2 秒/5 秒或体型允许）。哈希从 `data_video.file_path` 文件名的 `{petSize}_{hash12}_` 段读取；`POST /api/video-imports` 上传完先算哈希查重，命中返回 409 `VIDEO_ALREADY_SPLIT` 并清临时文件，不建任务/目录/切片/行；`splitVideoFile`/CLI 同规则兜底；内存任务加 `errorCode`；`AppDataImportView.vue` 弹窗「该视频已经切分过」（原视频、已有秒数/体型；关闭/重新选择视频，Esc/遮罩可关）。现有 36 行（5秒/小体型，hash 083d08687000）无需回填即可识别。API tests **33 passed**（同参数重复409不新增、同源2秒大体型成功等）；无头 Edge 导入 E2E **24 项通过**（含重复弹窗/不增行/不建目录/重新选择清空）；web typecheck/build 通过；测试后仅保留用户 36 行。无 schema/迁移。
- [x] 2026-12-24 10:32 用户要求清除数据库切分数据并启动项目：对 `data_video` 执行 `TRUNCATE TABLE data_video RESTART IDENTITY`，现 **0 行**，`video_id` 下次从 1 开始；`data` 仍 0 行。**本地旧切片文件未删**：`D:\nine-axis-label-data\media\slice` 仍有 36 个旧文件；如沿用该输出目录会遇 `FILE_EXISTS`，请换输出文件夹或另行要求清理旧文件。API `http://127.0.0.1:3000`（health/db ok）与 Web `http://127.0.0.1:5173`（`/app/data/import` 返回 200）均已运行。
- [x] 2026-12-24 11:10 GPU 切片 FastAPI 完成（ADR-0011）：新增 `services/inference/main.py`（FastAPI `/health`、`POST /api/split-clip`，NVDEC `-hwaccel cuda -hwaccel_device GPU_ID` + `h264_nvenc -gpu GPU_ID`，preset p4/tune hq/rc vbr/cq 23；`GPU_ID` env 默认 0，`services/inference/.env.example`）、`requirements.txt`、README；`videoSplit.ts` 去掉本地 CPU ffmpeg，逐段用 Node fetch 调 FastAPI（315s 超时，无 CPU 回退），仍保留权限/去重/命名/data_video；`GPU_SPLIT_URL` env 默认 `http://127.0.0.1:8001`；根 `pnpm dev` 增加 inference 第三进程，`dev:inference` 可单独启动；无 Redis 队列，FastAPI 内 asyncio.Lock 串行；API tests **33 passed**（依赖 FastAPI 已启动）、无头 Edge 导入 E2E **24 项通过**、NVENC 小视频/带音频 720p 验证通过。用户 11:10 前已实际切出 `gugugaga.mp4` 185 行（5秒/small 36行1–36；2秒/small 89行37–125；3秒/large 60行126–185，输出 `D:\nine-axis-label-data\media\slices`），测试后保留；sequence 202，下一新行 203。`data` 0 行。
- [x] 2026-12-24 11:40 按用户意见将 GPU 切片从 `services/inference` 迁到 **`apps/gpu-split`**（与 api/web/worker 同级，ADR-0012）：新增 apps/gpu-split README，移动 main.py/requirements/.env.example；`services/inference` 恢复后续 PyTorch 推理规划；根 `dev` 第三进程改名 gpu-split、新增 `dev:gpu-split`（保留 `dev:inference` 兼容别名）；API `GPU_SPLIT_URL` 仍指向 8001；ADR-0012 修订 ADR-0004 目录边界；同步所有文档路径。FastAPI 已从新路径重启 `/health` 正常；API/web 仍运行，用户 185 行数据保留。下一步：按用户要求做播放策略基准。
- [x] 2026-12-24 11:38 2 秒片段播放基准：见 `D:\nine-axis-label-data\playback-bench-20261224\`（无节流：Range直连 median42.2ms / URL隐藏video预载38.3ms / Blob整段预取37.7ms；10Mbps/40ms：181/43(部分196)/26ms；20次快速点击最终46.9ms/187.9ms不卡死；结论：Range 206 为传输 + 当前/少量邻居显式 Blob 预取最稳，只存 URL 不等于缓存视频）。
- [x] 2026-12-25 11:30 用户确认 FastAPI 与 TS 后端解耦/部署解耦，要求回退到 `services/inference`（ADR-0013 取代 ADR-0012）：从 apps/gpu-split 移回 main.py/requirements/.env.example/README，删除 apps/gpu-split；根 `dev` 第三进程恢复 `inference` / `pnpm dev:inference`（`dev:gpu-split` 仅兼容别名）；apps 恢复纯 TypeScript；语言边界恢复为仅 `services/inference` 可用 Python；API `GPU_SPLIT_URL`/8001/接口不变；FastAPI 新 job pwsh-5d30f4957f8d4397 已启动 health 正常；用户 185 行保留。播放基准结果未受影响。
- [x] 2026-12-25 17:20 用户要求测试后上传 Git：API **33 tests**、类型检查（shared/api/web/worker）与全量 build、无头 Edge 导入 E2E **24 项**、个人主页 E2E **29 项**、首页开场 E2E **39 项**全部通过；测试后 setval `video_id` sequence 回当前最大 **185**（下一新行 186），用户 185 行保留；修复 `.gitignore` 的 `media/` 误忽略 `apps/api/src/media` 源码的问题（加否定例外）。已提交 `a8cf40b feat: 完善内部应用与 GPU 离线视频切分` 并推送 `origin/main`（2eb1263..a8cf40b），工作树干净。
- [ ] 下一步（按五表核心+data_video 逐项预告并确认）：用户点「再切一个视频」重新选文件后按 2 秒/5 秒等不同参数试切 → 切片列表/播放/渲染与数据导入/姿态/音频标注实际流程 → 超管建号界面与管理员按人权限/多人标注/审核/计件/离职/审计等按需扩展
- [x] 2026-12-27 姿态标注实验切片视频预览（ADR-0014）：新增 `GET /api/pose/clips`（`data_video` 按 `(segment_seconds, pet_size)` 实时分组；默认 2 秒/小体型，2/3/5 秒与体型可切换；三身份 active 登录可读）与 `GET /api/pose/clips/:videoId/video`（按 videoId 流式返回，Range 200/206/416 + HEAD；不使用 `file://`）；`/app/pose` 换为 `AppPoseView.vue`（原生 video、上一段/下一段、加载/空/错误/重试、移动端布局）；`/app/audio` 仍占位。**`data` 0 行不变、无 schema 迁移、无 `data.video_id` 外键；185 条 `data_video` 与文件未动**。附带修复 `videoSplit` 提交后清理失败误删成品。API **50 passed**、根 typecheck/build 通过、无头 Edge 三账号 E2E **72 项通过**（截图/报告在 `D:\nine-axis-label-data\pose-preview-20261227\`）。
- [ ] 下一步（2026-12-27 用户确认）：等 CSV 样例/字段后单独设计「CSV 上传 → 按 CSV 与视频字段生成切分文档 → 超管审阅 → 执行切分 → 生成 txt 与 data（旧字段正确 + `data.video_id → data_video.video_id` 外键）」，再做正式姿态标注、`segmentSeconds` 分配校验与超管分配标注权限。Linux 上线仍用 Range，由 Nginx `/media/` 直出；当前预览 Fastify Range 是 Windows 开发形态。
- [x] 2026-12-28 CSV 切分计划第一版（ADR-0015）：`data` 更名 `data_pose`；新增 `data_pose.video_id` 唯一外键与 `data_video.materialized`；CSV 驱动固定 2 秒窗/120 槽、窗口内现存行全部有效且有效行≥100、缺失不移位；同页扫描/审阅/确认，计划 JSON 存 `split-plans`，确认后只输出 `labels_txt/win_*.txt` 并事务写两表；旧 185 条 `data_video` 与 `media\slices` 文件已清理，`media\slice` 36 个文件保留；当前 `data_pose`/`data_video` 0 行、序列下一值 1。API **61 passed**，无头 Edge 确认流程 15 项 + 表单上传/取消 9 项通过；截图/报告在 `D:\nine-axis-label-data\split-test-20261228\`；服务 3000/5173/8001 运行中。
- [x] 2026-12-29 测试样例数据整理：`modol_data` → `model_data`（1 个 CSV、14 个 `labels_txt`、前两个小视频随仓库提交；约 102MiB 的 `video/20261228123025.mp4` 仅本地保留并在 `.gitignore` 忽略）；新增 `model_data/README.md`；`.gitignore` 放行 `model_data/**`；未运行 git 命令。
- [x] 2026-12-29 CSV 切分按组输出与组内追加（只改文件层，无迁移）：CSV/视频文件名强制 `{宠物名}_{small|large}_{14位时间}[_后缀]`，组名/体型从 CSV 文件名解析；输出改为 `<输出根>/<组名>/labels_txt/win_*.txt` + `<输出根>/collections.txt`；同组再次切分按窗口去重（起点相同或区间相交跳过、续号追加，全重复报 `NOTHING_TO_APPEND`）；输出根由“必须为空”改为“受管结构”（`OUTPUT_NOT_MANAGED`）；视频前缀与 CSV 组不一致直接失败（`VIDEO_GROUP_MISMATCH`）。新增 `split/groups.ts`，改 `types/planStore/planRunner/executor/routes/split-plans.ts`、`AppDataImportView.vue`、`splitPlan.ts`；API **74 passed**（新增 `split-groups` 9 项、全流程 4 项）。现有 `model_data/output` 88 个 txt 仍是旧扁平结构，需迁入组目录后才能追加；DB 未加组字段。
- [x] 2026-12-30~31 姿态窗口实体切片物化、双 video 预热与首帧海报：`data_video` 89 窗回填为 `materialized=true`、`file_path` 指向 `model_data/output/qiqi_large/clips/win_000000–000088.mp4`（`clip:backfill`；最终按 720p·1200k·preset medium·无音轨重切，89 片 11.9 MB）；新增 89 张 640×360 首帧海报 `posters/win_*.jpg`（`poster:backfill`）、列表 `posterUrl` 与 `GET /api/pose/clips/:videoId/poster`；`AppPoseView.vue` 双 `<video>` 交替预热 + 未命中时 poster 静态首帧兜底（预热命中点击到画面 5–12 ms）；受管输出根放行 `clips/`、`posters/`；新增 `docs/视频切片参数取舍指南.md`，`docs/性能记录-姿态窗口切换.md` 补 D–F 节。同日下午补全：`AppPoseView.vue` 三路 `<video>` 预热（+1/+2，实测 9/6/7/6 ms）、列表 `playUrl`/`posterUrl` 带 `?v=<size>-<mtime>` 且 `immutable`、`split/executor.ts` 确认切分时用 `media/poseClipper.ts` 自动切 `clips/` + `posters/` 并写 `materialized=true`（同时修 `endSeconds` 2 秒常量 bug）；全量 API **77 passed**。未运行 git 命令。
- [x] 2026-12-31 基础姿态标注界面（一人一结果 + 记录标注人）：`split/txt.ts` 导出 `POSE_LABELS`（9 个姿态标签，服务端权威、接口下发）；`GET /api/pose/clips` 增 `labels` 与每项 `annotation`（`label`/`annotatedAt`/`mine`/`annotatorDisplayName`，标签与姓名仅本人或 `can_view_others_results` 可见）；新增 `PUT /api/pose/clips/:videoId/annotation`（仅 `can_label`：annotator / super_admin）——按 `data_pose.video_id → txt_id` 同事务写 `annotation_result` + `salary_counter` `+1`，本人改标签不重复计数，他人（含超管）已标注 409 `ALREADY_ANNOTATED`；`AppPoseView.vue` 右侧改为标注面板（9 个标签 chip、提交、本组已标注进度、我的/他人/未标注三态、提交成功 260 ms 自动跳下一段、`canLabel=false` 只读提示）。API **85 passed**（新增 `annotations.test.ts` 8 项）、API/Web typecheck 与 Web build 通过。未改 schema/迁移；时钟校准按用户要求保留不做；标注结果暂不回写 `labels_txt`。
- [x] 2027-01-01 权限分级与数据资产（ADR-0016）：`role` 新增 `vision_data`（可视化前端元数据，默认 true，列注释）；迁移把 `can_view_progress`/`can_view_others_results`/`can_import_split` 收敛为仅 `super_admin` 为 true（admin 原 canViewProgress 归零）；新增 `GET/PATCH /api/roles/permissions`（仅超管，一级权限 `canLabel`+`visionData` 可左右开关控制 admin/annotator，二级权限返回 `PERMISSION_READONLY`，改 super_admin 返回 `ROLE_LOCKED`）；`GET /api/data-assets` 仅超管按 `data_video.segment_seconds` 聚合；前端权限总览按一级/二级分组（超管双开关、二级锁定、通用暂不渲染）；个人主页“数据资产”面板（超管双圆盘：姿态 2/3/4/5 秒占比 + 音频空态；其他角色可见入口但点开暂无权限）；姿态页“隐藏/展开元数据”按钮（`visionData` 默认 true、超管可关闭；无权限点击提示暂无权限）；清理 11 条 split-test 残留，保留 89 条 2 秒数据，追加 3/4/5 秒到 `runtime-data/media/pose-assets/{3s,4s,5s}`，`data_pose`/`data_video` 各 227 行（2s 89 / 3s 59 / 4s 44 / 5s 35）。
- [x] 2027-01-01（二）多标注员结果列（ADR-0017）：`annotation_result` 新增 `labeler_1..5`（非空白 CHECK）与 `labeler_1_at..5_at`，旧 `annotator_id/label` 改可空兼容，`data_id` 唯一保持一窗一行；`data_pose` 不改、不建视图；新增 `labeler_1..5` 标注账号（seed 共 8 账号），`auth/labelerSlot.ts` 固定账号↔列；`PUT /api/pose/clips/:videoId/annotation` 仅 labeler 账号可写（其他账号 403 `LABELER_SLOT_REQUIRED`），条件更新/`data_id` 唯一原子占列、首次占列计 `salary_counter +1`、改标签不重复计数、并发冲突重试后 409 `COLUMN_WRITE_CONFLICT`；`pose-clips` 返回 `slotNo/nextSlot/filledSlots/otherAnnotations`；`activity`/注销账号按列适配；前端 `AppPoseView` 显示“我的标注 · labeler_N / 本次写入 labeler_N / 已填 x/5”；新增基准脚本与 `docs/性能记录-标注写入.md`（单条 200 次 130.37 ms，5 条批量 40 次 31.27 ms，保持逐窗即时写）；真实页面 `labeler_1` 标注首窗 `videoId 129` 写入 `labeler_1='站'` 并保留 1 条结果；API 全量 **97 passed**（17 files），根 typecheck/build 通过。
- [x] 2027-01-01（三）标注结果 user_id 追责字段（ADR-0018）：迁移 `20270101180000_annotation_result_labeler_user_ids` 为 `annotation_result` 新增 `labeler_1..5_user_id`（UUID NULL、FK user `ON DELETE RESTRICT`、各索引）与 `labeler_N`/`labeler_N_at`/`labeler_N_user_id` 同空同有 CHECK，按固定账号回填现有 `labeler_1='站'` 行的 user_id；`pose-annotations` 写入带 `labeler_N_user_id`、列已属他人 409 `COLUMN_WRITE_CONFLICT`；`pose-clips` 按 user_id 判定本人列；`activity`/注销账号按 user_id 归属；基准脚本补 user_id 后复测单条 200 窗 121.36 ms（P50 0.58 / P95 0.86）vs 5 条批量 29.53 ms（P50 0.73 / P95 0.96），保持逐窗即时写；API 全量 **98 passed**（17 files，`annotations.test.ts` 12 项），根 typecheck/build 通过；真实 DB `annotation_result` 1 行 `labeler_1='站'`、`labeler_1_user_id=labeler_1 UUID`、`salary_counter(labeler_1)=1`。
- [x] 2027-01-01（四）统一标注员身份与动态空列（ADR-0019）：纠正此前按用户名固定 `labeler_N` 列导致的“旧 annotator 不能写/看不到结果”；任何 `can_label` 账号（annotator / labeler_1..5 / super_admin）均可标注；每窗按 `labeler_N_user_id` 找本人列（有则更新同列不重复计数），无则动态占最小空列 1→5（`nextSlot`，可带期望 `slotNo`，被占 409 `SLOT_LOCKED`，满 5 列 409 `WINDOW_FULL`），事务写 `labeler_N`/`labeler_N_at`/`labeler_N_user_id`，首次占列 `salary_counter +1`；`/api/pose/clips` 的 `nextSlot` 改为最小空列、`otherAnnotations` 按 user_id 显示真实账号名；清理测试结果（`annotation_result`/`salary_counter` 0 行，`data_pose`/`data_video` 227 行保留，8 账号保留）；`annotations.test.ts` 13 项、API 全量 **99 passed**，根 typecheck/build 通过，API 3000 已重启为新逻辑，等待用户逐个手工标注。
- [x] 2027-01-01（五）普通管理员默认具备标注权限（ADR-0020）：用户纠正普通管理员也有标注权限、只是受超管管理；迁移 `20270101200000_admin_can_label` 把 `role.admin.can_label` 改为 true（down 恢复 false）；role 矩阵现为 annotator/admin/super_admin 的 `can_label` 均 true，二级权限仍仅超管；权限页超管仍可开关 admin 的标注数据；`annotations.test` 改为管理员可动态占列写入（测试窗口清理），`core-schema`/`role-permissions` 同步；API 全量 **99 passed**（17 files），测试结果已清理保持 `annotation_result`/`salary_counter` 0 行、227 条数据与 8 账号不变。
- [x] 2027-01-02 切分可靠性、五人众数抄送管理员终判、共享审计与 AI 问答浮窗（ADR-0021~0024）：迁移 `20270102000000_annotation_confuse_admin_review_audit` 已应用（admin/super_admin `can_handle_confuse=true`、annotator=false）；标注行锁 + `expectedUpdatedAt` + 满 5 票冻结/众数判定，管理员独立终判、五票不改、不计件；共享 `audit_log` 触发器；CSV staging/硬链接发布校验/最后单 DB 事务、manifest 续切与启动对账、生命周期互斥、单实例 advisory lock、三类快照校验、真实 `endMs` 去重；AI 问答浮窗 `POST /api/assistant/ask`（无知识库/RAG，真实 DeepSeek `deepseek-flash`，密钥仅本地 env）；隔离库全量 **133 passed / 23 files**，无头 Edge **14 项通过**，真实 API/页面冒烟通过；8 账号/227 窗/8 标注/3 计件保留，API 已重启健康。详见 ADR-0021~0024、架构评审修复复核与开发过程记录。
- [x] 2027-01-02（二）查看他人结果改为一级可配置权限（ADR-0025）：用户验收后按“超管偏薪资/导入/监督、普通管理员负责日常管理”的分工调整。复用 `role.can_view_others_results`，从二级固定改为一级可开关；普通管理员默认开、标注员默认关、super_admin 固定开（迁移 `20270102023000_admin_view_others_results` 把 admin 置 true，down 回 false）。`GET /api/pose/clips` 的 `otherAnnotations` 按权限返回其他槽位标签与标注人显示名；不改五票冻结/管理员终判/`/app/review` 权限，抄送页仍不显示账号名。迁移前备份业务库，迁移后 8 账号/227 窗/8 标注（2 条满票抄送）/6 计件（用户验收投票后）/0 终判/10 审计保持；隔离测试库 **23 文件 / 135 项**、无头 Edge **9 项**、根 typecheck/build 通过；临时测试库已删除。详见 ADR-0025、交接文档与开发过程记录第 56 节。
- [x] 2027-01-02（三）审计扩展、预留权限、最终 `label`、全表备注与连接 UTC 修复（ADR-0026~0029）：用户要求补全审计（账号/权限/登录/建号/改密/注销/CSV 计划）、超管查看、`label` 写入多数/终判、所有表字段备注；迁移 `20270102034000`（`can_export_data`/`can_manage_users` 仅超管 true、role 审计触发器、审计动作 CHECK 放宽与查询索引）、`20270102035000`（满五票多数≥3 与管理员终判回填写 `annotation_result.label`、建 `annotation_result_label_idx`）、`20270102036000`（8 表/80 列/`user_status` 中文 COMMENT；Prisma `///` 同步）先恢复备份到克隆库预演，再应用业务库；迁移前备份 `runtime-data/backups/nine_axis_label-before-audit-label-comments-20270102-034040.dump`。新增 `GET /api/audit-logs`（仅 active super_admin，筛选/分页/日期/actor 补显示名）与 `/app/audit` 页面；`role` 触发器 + 应用白名单事件（登录成功/失败、改密、建号、注销、CSV 计划创建/确认/取消，绝不记密码/哈希/Cookie/密钥）；`GET/POST /api/auth/users` 改按 `canManageUsers` 校验；满五票无多数抄送时 `label=NULL`、多数≥3 或管理员终判时同事务写 `label`（不改五票/终判表/计件，无改判）。修复 Prisma PG 连接会话时区导致 API 时间快 8 小时（`db/prisma.ts` 传 `-c timezone=UTC`，ADR-0029）。迁移后业务库：8 账号/227 窗/8 标注（2 条满五票抄送：1 条已终判 `label=跑`、1 条待终判；`label` 非空 1 条）/1 终判/6 计件/12 审计；界面验证真实登录/失败后 38 审计（只增）；8 表/80 列/枚举备注全覆盖。隔离测试库 **24 文件 / 145 项通过**（新增 audit.test.ts 9 项；core-schema 11、annotations 18、admin-review 6、role-permissions 8、split-plans 11 等）；无头 Edge **34 项通过**（审计页筛选/展开/分页/日期、标签回填详情、两张预留权限卡、管理员/标注员无入口且 403、原页面冒烟）；根 typecheck/build 通过；临时测试库与克隆库已删除，真实视频未入库。提交 `8dd0f5f feat: 扩展审计与最终标签，补齐预留权限、全表备注和连接 UTC` 已推送 `origin/main`。详见 ADR-0026~0029、交接文档与开发过程记录第 57 节。
- [x] 2027-01-02（四）音频 Phase 0（ADR-0030）：按批准计划只做离线验证/设计，不建音频表/API/页面。最小受管模型资产入库 `model_data/audio_model`（共享 BEATs + 活跃 `dog-v2-beats6-20261209` 头 + 物种/动物门控 + 配置，共 10 个运行时文件 536,499,630 字节，SHA 清单，`.pt` 走 Git LFS；排除猫头/旧 dog-v1/语音回应/模型 zip；包内无 LICENSE，BEATs MIT，对外再分发需确认）；`services/inference/audio_dog` 提供 `verify-assets`/`analyze`/`pairwise`/`score-refs`，输出 base/tuned 两空间 768 维 embedding、门控/四分类、临时 3 条参考 raw cosine/`(S+1)/2` 与 JSON/JSONL/CSV/耗时；独立 venv CPU `torch==2.7.1+cpu`（runtime-data，不入库）；50 项测试通过。17 段 BigSoundBank CC0 样例入库（10 狗/7 非狗，附来源/许可/SHA；OpenBark 不可得，如实记录）；正式 10 条参考仍缺，临时参考不得校准阈值。结果：与上游 4 案例 base/tuned/门控/四分类最大误差 0；物种 dog 门控 AUC 1.0（长嚎2条判猫）、动物门控 AUC 0.857；临时参考 base/tuned 映射分 AUC 0.9592，狗均值 0.874/0.859、非狗 0.673/0.678；0.40/0.70 不能直接作为阈值（狗 7/7≥0.70、非狗 base 2/7≥0.70、无样本<0.40）；两两余弦支持狗/非狗但不足以个体识别；真实视频 V1 9.728s/6窗前向 0.875s、V2 170.24s/113窗前向 16.702s（CPU 6 线程，RTF≈0.099，模型加载 2.24s）。报告 `docs/音频Phase0-模型相似度实验.md`、ADR-0030、PRD v0.2（受管 Inbox/数据资产展示仅设计）、audio_dog/model/sample README 与 `model_data/README.md` 已同步；真实视频仅本地只读、不入库。音频代码/资产/报告提交见开发过程记录第 58 节。
- [x] 2027-01-02（五）音频候选工作台两表与切分（ADR-0031）、姿态小集群（ADR-0032）、超管账号管理（ADR-0033）、自动备份与 14 天保留（ADR-0034）、毫秒剪切设计（ADR-0035）、Milvus 只读连通/RAG v0.2（ADR-0036）：详见上段与各 ADR；业务库候选 31 行、音频五票/终判/自动发布/正式参考未实现。
- [ ] 下一步（2027-01-02 后续）：用正式 10 条参考音频与带真值评测集校准阈值/区间；再决定音频候选人工审核/发布、五票与管理员终判（需另立 ADR）；是否将 Milvus/RAG 作为正式依赖并实施（当前只读连通）；毫秒剪切脚本是否实现（当前仅设计）；异地/加密备份、WAL/PITR、失败告警与 DB 角色分层等上线安全项；多实例计划租约/worker、CI/默认测试隔离、`canViewProgress`、旧 GPU 管线与通用导出契约；真实视频时钟校准仍保留。
- [x] 历史下一步（已由上方 2027-01-02（五）取代）：当时“音频三表/RAG 未实现、账号管理/定时备份待排期”等条目已更新——当前为音频两表 + 候选工作台、小集群、超管账号管理、本地自动备份与恢复演练均已落地；音频五票/管理员终判、正式 10 条参考与阈值校准、音频自动发布、Milvus/RAG 正式实施仍未做。**用户验收反馈（2027-01-02）**：认可满 5 票锁表；**多人同时在线标注尚未手工测试，用户明确“先记下、暂不管”**；普通标注员满 5 票窗口不能改票已确认是预期行为；查看他人结果权限按 ADR-0025 完成。长期未完成项保留：多实例计划租约/worker、DB 角色分层、异地/加密备份与 PITR、CI/默认测试隔离、`canViewProgress`、旧 GPU 管线与通用导出契约；真实视频时钟校准仍保留。
- [ ] 历史下一步（2026-12-28）：真实视频时间精度/时钟校准、物理视频切片与正式姿态标注/窗口播放接入 `data_pose`/`data_video`，补 `segmentSeconds` 分配校验与超管分配标注权限；Linux 上线仍用 Range + Nginx `/media/` 直出；第一版的计划重扫、手动映射、重启自动对账及其他窗口长度后续再议。
- [ ] 旧 P0/P1 排期与 T04–T23 旧任务卡（5 人/审核/计件/集群/向量推理等）暂不作为当前实施依据，待 PRD 升版与用户重新确认

（按实际进展勾选维护：完成一项勾一项，不重写历史条目；新会话据此判断项目走到哪一步。）

## 3. AI 硬规则（违反即返工）

1. **语言边界**：主链路一律 TypeScript（`apps/web`=Vue3+TS、`apps/api`=Node+TS、`apps/worker`=Node+TS）；Python 仅允许存在于 `services/inference`（独立 GPU 切片 FastAPI + 后续批量推理）；主后端禁止 import torch；不引入 C/C++ 媒体组件。详见 ADR-0004、ADR-0011、ADR-0013。
2. **真值口径**：PRD v2.7 是旧业务需求基线（`docs/PRD/`；v2.6 仅作历史保留）；**2026-12-22 起当前阶段的数据模型与实现口径以 ADR-0008 + `docs/数据模型对齐.md` 为准**；与旧 PRD 多标注/审核/计件/集群等条款冲突部分待 PRD 升版统一。旧口径中的数据库在线真值、`labels_txt` / `win_XXXXXX.txt` 训练导出真值、聚合结果与原始标注分区、禁止物理删除历史标注等原则在后续业务恢复时继续适用。
3. **目录约定**：代码只进 `apps/`、`packages/`、`services/`；一次性与运维脚本进 `scripts/`；文档进 `docs/`；权重、数据集、视频、日志、图等产物一律不进仓库。
4. **禁止事项**：不修改 `D:\Program Files\night_imu` 下任何文件（旧项目只读）；不把 `[待确认]` 参数当最终值写死。
5. **文档纪律**：新建任何文件夹必须同时写 README.md（渐进式披露）；重大架构 / 口径决策必须新增 ADR（编号顺延；Accepted 后修改需写新 ADR 取代并注明 Supersedes）；PRD 修订必须升版本号并写版本记录。
6. **会话收尾**：完成任务后更新受影响目录 README 的「当前内容」与本文第 2 节「当前阶段」；按全局规则追加 AI 工作日志（本机实际路径为 `C:\Users\33099\AI工作日志\<当天>.md`，旧 Administrator 目录本机不存在）。
7. **Git 指令由用户授权**：默认由用户操控所有 git 指令；若用户在某轮明确授权 AI 提交/推送（如 2027-01-02 已明确授权本轮提交与推送到 GitHub），AI 可在该授权范围内执行 `add`/`commit`/`push`/只读查看等，不得 force、不得改写历史；每次提交前必须检查不含 `.env`、真实视频/音频源、`runtime-data`、venv、模型 zip 等未授权/敏感文件；未获当轮授权的 git 写操作仍必须留给用户。
8. **开发过程可见（用户可观察）**：
   - AI 编写代码时，必须按阶段在对话里说明：目标、关键命令及用途、修改/新建的文件、验证结果、遗留问题；关键 UI 验证附截图。
   - 每轮编码任务在 `docs/开发过程记录.md` 追加人工可读流水（时间、任务、关键命令、改动文件、验证结果、下一步）；详细原始记录以 DSH 会话转录为准。
   - 记录不得包含密钥、Token、Cookie、密码、`.env` 内容或真实用户数据；敏感值一律脱敏。
   - 默认不录屏；只有用户明确要求时才临时录屏，并在结束后删除或交用户保存。
9. **模块注释（项目专属）**：
   - 每个源码模块（`.ts`、`.vue`、`.py`、SQL 迁移及测试/构建脚本）文件顶部必须有「模块注释」：**模块名（所属任务）、职责、边界、关联（PRD/任务编号，可选）**。
   - 写法：TS 用 `/** ... */`；Vue SFC 用顶部 HTML 注释 `<!-- ... -->`；Python 用模块 docstring；SQL 迁移用 `-- ...`。模板与示例见 [docs/guides/模块注释规范.md](docs/guides/模块注释规范.md)。
   - 新增模块缺模块注释，或职责/边界变化未同步更新，视为未完成；目录 README 不能替代文件头模块注释。
   - 行内注释只写在「为什么 / 不变量 / 坑」处，不复述代码；不得写入密钥、Token、真实数据。
10. **先说明、经确认后再动手（项目专属）**：
    - 每开始一个步骤（无论已批准的计划/任务流/文档是否写了做法），先在对话中说明：**打算做什么、为什么、涉及哪些文件/表/数据、验证方式、风险**；
    - **必须等用户明确回复「继续 / 可以 / 批准」后才能执行写入、安装、迁移、启动/停止服务等修改动作**；只读检查可先行；
    - 每步完成后报告实际结果、验证与遗留问题，再预告下一步；用户明确说「这一步不用确认」时才可直接做；
    - 不得用「文档已写了」或「之前计划已批准」跳过每步预告与确认。

## 4. 项目地图

### 4.1 阅读顺序（渐进式披露）

新会话：本文 → `docs/README.md` → 按任务类型深入：

| 你要做什么 | 先读 | 再读 |
|---|---|---|
| 理解产品 / 改需求 | `docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md` 一/二/三节 | `docs/glossary.md`、`docs/交接文档.md` |
| 架构 / 选型决策 | `docs/adr/README.md` | 对应 ADR 正文 |
| 开发前端 | `apps/web/README.md` | PRD 3.2 ON 需求、M5/M11/M12 |
| 开发后端 | `apps/api/README.md` | PRD M3/M4/M5/M7、ADR-0002 |
| 开发调度 | `apps/worker/README.md` | PRD M4/M15 |
| 开发推理 | `services/inference/README.md` | PRD M9、ADR-0004 |
| GPU 切片/推理 | `services/inference/README.md` | ADR-0011、ADR-0013 |
| 部署 / 运维 | `docs/guides/README.md` | ADR-0003 |
| 跑测试 | `tests/README.md` | PRD 各模块验收与必测清单 |

### 4.2 模块树（PRD 第四节 M1~M20 摘要）

- 离线：M1 视频切分与序号写入 / M2 集群划分与导出
- 在线：M3 鉴权与用户 / M4 任务集群锁 / M5 标注工具台 / M6 自动保存草稿 / M7 计数与工资 / M8 教学 / M9 Python 批量推理 / M10 推理展示 / M11 个人应用 / M12 管理端 / M13 媒体服务
- 横切与扩展：M14 审计监控 / M15 自动推送与封存 / M16 返工 / M17 多人聚合与分级决策 / M18 咨询问答 / M19 薪资结算订单 / M20 账号生命周期与离职注销

### 4.3 代码目录树（骨架；「规划中」= 尚无代码，各目录详情见其 README）

```text
nine-axis-label/
├── AGENTS.md                  # 本文件（AI 会话唯一入口）
├── docs/                      # 全部文档（只放 Markdown）
│   ├── README.md              # 文档总索引
│   ├── PRD/
│   │   ├── README.md
│   │   ├── PRD_视频标注管理系统_核心功能模块方案_v2.7.md  # 旧业务需求基线（2026-12-22 起旧数据模型/流程口径由 ADR-0008 阶段性取代）
│   │   └── PRD_视频标注管理系统_核心功能模块方案_v2.6.md  # 历史版本（保留追溯）
│   ├── 数据模型对齐.md         # 当前五表最小核心模型定稿（2026-12-22）
│   ├── adr/
│   │   ├── README.md          # ADR 索引（0001~0008 已就绪）
│   │   ├── ADR-0001-monorepo-结构.md
│   │   ├── ADR-0002-postgresql-主库.md
│   │   ├── ADR-0003-单机docker部署与媒体直出.md
│   │   ├── ADR-0004-语言边界.md
│   │   ├── ADR-0005-多标注计数器与聚合策略.md
│   │   ├── ADR-0006-v2.6口径对齐与首期技术栈.md
│   │   ├── ADR-0007-三角色与计件账本口径.md
│   │   └── ADR-0008-首期五表最小核心模型.md
│   ├── glossary.md            # 术语表（v2.7 同步）
│   ├── 交接文档.md             # 会话交接进度、临时决策、下一步
│   ├── tasks.md                # 详细任务流（按阶段拆解，不编码）
│   ├── 开发过程记录.md          # 每阶段人工可读流水（规则见 §3 第 8 条）
│   └── guides/                 # 运维手册 + 项目规范
│       ├── README.md
│       └── 模块注释规范.md
├── apps/                      # 主链路 TypeScript 应用
│   ├── README.md
│   ├── web/                   # Vue3 + Element Plus 前端（品牌首屏含开场三幕首版/登录/内部首页三栏目骨架/个人主页）
│   │   └── README.md
│   ├── api/                   # Fastify + Node+TS 后端服务（脚手架已就绪）
│   │   └── README.md
│   └── worker/                # Node+TS 调度（最小骨架，未启用）
│       └── README.md
├── packages/                  # TS 共享包
│   ├── README.md
│   └── shared/                # 共享类型与常量（已建立，冻结常量/角色枚举）
│       └── README.md
├── services/                  # 独立服务
│   ├── README.md
│   └── inference/             # Python 推理服务（规划中；全仓唯一允许 Python 处）
│       └── README.md
├── scripts/                   # 一次性与运维脚本（规划中）
│   └── README.md
├── tests/                     # 测试（规划中）
│   └── README.md
├── deploy/                    # 部署层边界占位：Nginx 草案 + Nginx/Redis/PostgreSQL 拓扑说明（当前未启用）
│   ├── README.md
│   └── nginx/
│       ├── README.md
│       └── default.conf       # 生产反代草案（pnpm dev 不读取）
└── .trae/specs/               # 变更 spec（spec.md + tasks.md + checklist.md）
    └── establish-project-doc-system/
```

（各目录均已配置 README.md；后续新建目录须同步补 README，并更新本树与 `docs/README.md` 索引。）

## 5. 会话记忆纪律

1. **会话开始**：读本文 → `docs/README.md` → `docs/交接文档.md` → `docs/tasks.md` → 按上表深入；不要凭旧印象回答口径问题，以 PRD v2.7 与 ADR 为准。
2. **会话中**：发现文档与代码 / 实际不符，先修文档再动代码；口径类问题无法自决时向用户提问，不要臆造。
3. **长任务**：按 `.trae/specs/<change-id>/` 的 spec.md + tasks.md + checklist.md 流程执行；完成后勾选 tasks/checklist。
4. **参数冻结**：M0 冻结（v2.6）后的 `required_annotations_per_segment`(5)、`review_sample_rate`(10%)、`aggregation_strategy`(max_confidence)、`cluster_segment_size`(20) 属旧业务口径；**2026-12-22 起当前五表最小核心阶段不启用这些参数，改以 ADR-0008 为准**；后续恢复相关业务需重新升 PRD / ADR。
5. **全局日志**：每完成任务按全局规则向 `C:\Users\33099\AI工作日志\<当天>.md` 追加 DSH 条目（本机实际存在路径；旧规范中的 Administrator 目录本机不存在）；会话开始先读当日日志避免重复劳动。

## 6. M0 冻结记录（2026-12-17，v2.6）

以下项目于 PRD v2.6 冻结，代码可直接硬编码：

> **2026-12-20 用户修订**：在线人员角色改为三种（标注员 / 管理员 / 超管），取消独立审核员；计件账本改为进入待训练池后写入（见 PRD v2.7、ADR-0007）。以下被修订条目按新口径理解。
>
> **2026-12-22 重置说明**：当前阶段采用五表最小核心模型（ADR-0008），下列旧冻结项中与五表冲突的“5 人标注 / 审核抽检 / 计件账本 / 集群锁 / 离职状态机 / 分级决策”等**不适用于当前阶段**，待后续 PRD 升版时再恢复或调整；保留本节仅作历史追溯。

- [x] 计数器阈值 `required_annotations_per_segment` = 5
- [x] 审核抽检比例 `review_sample_rate` = 10%
- [x] 聚合策略默认 `aggregation_strategy` = `max_confidence`
- [x] 集群大小 `cluster_segment_size` = 20，尾集群不补齐
- [x] claim 机制 → v2.6 废弃，改用集群级数据库独占写锁（`cluster_lock`，租约 10 分钟）
- [x] ~~审核员角色独立（`role = reviewer`）~~ → **2026-12-20 用户取消**：只有 `annotator / admin / super_admin`；管理员审核权限由超管开关，超管全权且可绕过普通管理员
- [x] 离职状态机简化为 `active → frozen → resigned`，移除复职与匿名化独立状态
- [x] 分级决策升级链重写：≥3 种标签结果 → 管理员初审（`can_review`，超管可绕过）→ 3 管理员互盲投票 → 全不一致才升级超管

残留待定项（不阻塞 M0；详见 PRD v2.6 §10.2 与 `docs/tasks.md` §6）：

- [x] 任务流审核问题 Q1–Q12：2026-12-18 用户回复「全部接收」，按 `docs/tasks.md` §6 建议默认执行
- [x] 旧 ADR 与 v2.6 冲突：已由 `ADR-0006` 部分取代（备份、旧决策链、参数待确认、审核员等）；角色/计件时点由 `ADR-0007` 修订
- [x] 2026-12-20 PRD v2.7 已修订角色（三角色、无 reviewer）、审核权限、计件账本入池时点与版本记录
- [ ] PRD 其余旧口径残留（如 50–55%/70%、10/20 可选）待后续勘误；实现按 PRD v2.7 §5.8/§10.1 主口径
- [ ] `auto_tag_seq` 实际编号起点、演示标签集选择等实现细节在 T03/T05 前确认

冻结后如需变更任何冻结项，必须开新 PRD 版本并更新 glossary 与本文。
