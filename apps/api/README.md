# api
> **2027-01-02（五，最新）**：新增音频候选工作台 API（`/api/audio/config|scan|analyze|jobs|candidates|results/export`，仅超管；内存串行队列；base/tuned embedding-only；默认 GPU、CUDA 失败不静默回退；Range 源预览；无五票/终判接口）、超管账号管理 `PATCH /api/auth/users/:userId`（状态/重置密码/显示名；自停用与最后一位 active 超管保护；审计白名单；`sessionsRevoked:false`）、姿态小集群（`GET /api/pose/clips` 增 `clusters[]` 与每窗 `clusterId/clusterSeq`；切分事务内每 5 窗建 `pose_cluster`，追加不重排/不补短尾）与音频/集群表审计触发器。迁移 `20270102150000_audio_two_tables`、`20270102151000_pose_clusters` 已在克隆库预演后应用业务库；当前 14 迁移/11 张业务表。隔离库全量 API **27 文件 / 170 项通过**（新增 audio-workbench 7、pose-clusters 8、account-management 10）；根 typecheck/build 通过；无头 Edge 账号+姿态 31 项、音频工作台 32 项通过。自动备份脚本与 Windows 计划任务不改变 API。**未实现**音频五票/管理员终判/自动发布、正式参考/阈值校准、Milvus/RAG 代码。
>
> **2027-01-02 后续（上一轮）**：审计扩展与超管查询（ADR-0026）、预留 `canExportData`/`canManageUsers` 二级固定权限（ADR-0027）、`annotation_result.label` 最终标签（ADR-0028）、全表/列/枚举 COMMENT 与 Prisma `///` 注释、API 连接会话固定 UTC（ADR-0029）已落地；迁移 `20270102034000_audit_reserved_permissions`、`20270102035000_annotation_final_label`、`20270102036000_table_column_comments` 已应用。业务库当前 8 账号/227 窗/8 标注（label 非空 1 条：`跑`）/1 管理员终判/6 计件/38 审计（含界面验证登录事件）；隔离库全量 API **24 文件 / 145 项通过**，无头 Edge **34 项通过**。
>
> **2027-01-02 权限调整（上一轮）**：查看他人结果从二级固定改为一级可配置（ADR-0025），普通管理员默认开、标注员默认关、超管固定开；迁移 `20270102023000_admin_view_others_results` 已应用。
>
> **2027-01-02 上一轮状态（历史）**：新增标注行锁/乐观 token/五人冻结与抄送、管理员终判独立表、共享审计、单实例切分执行与启动对账、AI 问答浮窗；新增迁移 `20270102000000_annotation_confuse_admin_review_audit` 与 `20270102023000_admin_view_others_results`。当前有 **8 个业务表**（核心五表 + `data_video`、`admin_annotation_result`、`audit_log`），API 全量测试在隔离库 **23 文件 / 135 项通过**，真实 AI 调用与界面检查通过。业务库当时 8 账号、8 条标注结果、6 条计件、227 窗、`admin_annotation_result` 0、`audit_log` 10（只增；2 条满五票抄送待终判）。
>
> 下面从「2027-01-01 状态」起至「数据库进度」是**按日期追加的历史流水**，其中“只输出 txt / 固定 2 秒 / 一人一结果 / 只 labeler 可写 / 99 tests”等已被后续实现取代；当前契约以本段、[ADR-0021~0029](../../docs/adr/README.md) 与源码为准。
> 历史状态（2027-01-01）：**普通管理员默认具备标注权限（ADR-0020）**：迁移把 `role.admin.can_label` 置 true（仍受超管权限页开关管理，二级权限仍仅超管）；更早同日：统一标注员身份 + 动态空列（ADR-0019，所有 `can_label` 账号 annotator / admin / labeler_1..5 / super_admin 均可标注，按窗口动态占最小空列并写入 `labeler_N_user_id`）、多标注员结果列与追责字段（ADR-0017/0018）、权限分级与数据资产接口（ADR-0016）：`role` 新增 `vision_data`（默认 true），`GET/PATCH /api/roles/permissions` 仅超管可管理一级权限（canLabel、visionData），`GET /api/data-assets` 仅超管读取姿态按秒数聚合；2026-12-31 基础姿态标注已接入；2026-12-28：CSV 切分计划 API 已接入并跑通（ADR-0015）：`data` 更名 `data_pose`，新增 `data_pose.video_id` 与 `data_video.materialized`；`POST /api/split-plans` 上传 CSV + 视频/输出目录 → 异步扫描 2 秒窗计划 → 页面审阅 → 确认执行只输出 txt 并写两表。开发登录/个人主页/离线 MP4 切片/姿态实验切片预览保持可用；正式标注、分配接口与物理视频切片仍待后续。

## 目的
 Node + TypeScript 业务 API 服务：前端所有业务请求的唯一后端入口，负责鉴权、数据导入、标注、计数、管理、审计等能力。当前提供开发登录/会话、`canManageUsers` 权限下的账号列表/建号、个人主页账户接口、CSV 切分计划接口、姿态预览/标注/管理员终判、权限矩阵、仅超管审计查询、旧离线视频切片接口与 AI 问答，并已接通本机 PostgreSQL 16（Prisma 7）；数据库当前为 11 张业务表（五张核心表 + `data_video` + `admin_annotation_result` + `audit_log` + 音频两表 `data_audio`/`audio_result` + `pose_cluster`）；14 个迁移。

## 技术栈
- **Fastify 5 + TypeScript + Zod**（不选 NestJS：学习负担重；不选 Express：TS/校验需更多胶水）
- 开发运行 `tsx watch`；构建 `tsc`；测试 Vitest + Fastify `app.inject`
- 共享契约来自 [../../packages/shared/](../../packages/shared/README.md)（旧冻结参数/角色枚举仍在，属旧业务层遗留，待后续清理）
- 数据库：本机 **PostgreSQL 16**（服务 `PostgreSQL-16`，`127.0.0.1:5432`，库 `nine_axis_label`，本地 trust 无密码）+ **Prisma 7.10.1** + `@prisma/adapter-pg` + `pg`
- Prisma 7 的 Client 为生成代码，输出到 `src/generated/prisma/`（已 gitignore，不入库；每次 dev/build/test 前自动 `prisma generate`）

## 当前 API 状态（2027-01-02）

- **标注写入** `PUT /api/pose/clips/:videoId/annotation`：`can_label` 可写；事务内 INSERT ON CONFLICT + SELECT FOR UPDATE 串行同窗；按 user_id 找本人槽，首次动态占空槽/期望空槽（被占 409 `SLOT_LOCKED`，满五 409 `WINDOW_FULL`），首次占列才计件；改标签必须带 `expectedUpdatedAt`（不符 409 `ANNOTATION_OUT_OF_DATE`），满五后改值 409 `WINDOW_FROZEN`，同标签重试幂等；第 5 票同事务按最高众数写 `label=多数标签`（≥3）或写 `is_confuse/confuse_at` 且 `label=NULL`（≤2，进入抄送）。
- **姿态列表** `GET /api/pose/clips`：补 `updatedAt`、`filledSlots`、`isConfuse`、`voteState`、`finalLabel`、`finalizedBy`；其他槽位的标签/姓名仅向 `canViewOthersResults` 返回（普通管理员默认开、标注员默认关、超管固定开；ADR-0025），关闭时仍返回占用数、状态与最终标签。2027-01-02 增加 `clusters[]`（选中方案内按 clusterNo：`clusterId/clusterNo/startSeconds/endSeconds/clipCount`）与每窗 `clusterId/clusterSeq`（未分组为 null）；只读，不重排集群（ADR-0032）。
- **音频候选工作台**（2027-01-02，仅 `super_admin`）：`GET /api/audio/config`（允许根/默认参数/参考集/队列说明）、`POST /api/audio/scan`（递归常见视频/音频后缀，realpath 受管根校验，不传 CSV）、`POST /api/audio/analyze`（校验文件/空间/阈值/区间/设备，入内存队列表 202）、`GET /api/audio/jobs[/:jobId]`、`GET /api/audio/candidates`（data_audio，展示路径+预览地址，可 space/limit/offset）、`GET /api/audio/candidates/:audioId/source`（Range/HEAD 读源，二次根校验）、`GET /api/audio/results/export`（已定稿 audio_result join data_audio 的 CSV）。队列并发 1、最多 20 排队/保留 50 任务；重启丢失运行中任务；成功 source+space 单事务替换候选，已有 audio_result 整任务拒绝；不提供五票/终判/发布（ADR-0031）。
- **账号管理**（2027-01-02，`canManageUsers`）：`PATCH /api/auth/users/:userId` 只接受 `status/newPassword/displayName` 至少一项；不能改角色、不能硬删；禁止停用自己与最后一位 active 超管（事务锁）；重置密码只写哈希、审计加 `passwordReset:true`（无密码/哈希）；`GET /api/auth/users` 增加 status/createdAt；无状态 Cookie 不吊销（响应 `sessionsRevoked:false`）（ADR-0033）。
- **管理员** `GET/POST /api/admin/annotations`：需 `canHandleConfuse`；待办/已处理、来源编号、类型、五票及分布、终判/处理人/时间；POST 在行锁内校验满五票且抄送、未处理，写 `admin_annotation_result` 并在同一事务把 `annotation_result.label` 同步为终判标签（不改五票/不计件、首判不可改）；当前只支持 `label_type=0`，音频 1 返回不支持。
- **权限** `role.can_handle_confuse`：admin 默认 true、annotator 默认 false、super_admin 锁定 true；`can_view_others_results` 已按 ADR-0025 改为一级可配置（admin 默认 true、annotator 默认 false、super_admin 固定 true）；`can_export_data`、`can_manage_users` 为 ADR-0027 新增的二级固定权限（仅 super_admin true，不可经 PATCH 修改）；`GET/POST /api/auth/users` 改为按 `canManageUsers` 校验；`GET/PATCH /api/roles/permissions`、`/api/auth/me` 与前端权限页已同步；`can_label` 等旧权限保留。
- **审计**：共享 `audit_log` + 标注/管理员终判/`role` 的 INSERT/UPDATE/DELETE 触发器；应用层白名单事件（登录成功/失败、改密、建号、注销、CSV 计划创建/确认/取消，字段不含密码/哈希/Cookie/密钥）；事务内设 `app.actor_user_id`；新增仅超管 `GET /api/audit-logs`（分页、实体/动作/操作者/日期过滤）与 `/app/audit` 页面；应用无改删接口，审计表拒绝 UPDATE/DELETE/TRUNCATE；`DELETE /api/auth/me` 对有冻结票/管理员终判的账号返回 409。
- **CSV 切分**：执行改为 staging 续切与哈希 → 同卷硬链接发布校验 → 最后单一 DB 事务；manifest/进度、三态 DB、启动对账、安全清理、组快照三类产物、`diffWindows` 真实 `endMs`；`server.ts` 用 PostgreSQL session advisory lock 的单实例 + 生命周期互斥。详见 [src/split/README.md](src/split/README.md)。
- **AI 问答** `POST /api/assistant/ask`：active 登录；问题 1–1000 字、每用户 60 秒 10 次；服务端调 OpenAI 兼容 `/chat/completions`（默认 DeepSeek `deepseek-flash`，env 可覆盖），无知识库/RAG/引用、单轮不落库；密钥只在服务端 env，不返回/不记录；未配置 503、上游错误/超时脱敏为 502/504。
- **迁移/表**：`20270102034000_audit_reserved_permissions` 增加两预留权限列、role 审计触发器、审计查询索引并放宽 `audit_log.action` CHECK；`20270102035000_annotation_final_label` 回填/同步最终 `label` 并建 `annotation_result_label_idx`；`20270102036000_table_column_comments` 为 8 张业务表、80 列与 `user_status` 枚举写入中文 COMMENT；`20270102150000_audio_two_tables` 新增 `data_audio`/`audio_result` 与音频审计触发器；`20270102151000_pose_clusters` 新增 `pose_cluster`、`data_pose.cluster_id/cluster_seq`、回填 46 集群/FK/CHECK/UNIQUE；均附 `down.sql`。**连接会话固定 UTC**（`db/prisma.ts` 的 `-c timezone=UTC`，ADR-0029）修复 Prisma 读取/日期筛选快 8 小时。当前共 **14 个迁移**，11 张业务表/全部表列与枚举中文 COMMENT。
- **验证**：隔离临时测试库全量 **27 文件 / 170 项通过**（audio-workbench 7、pose-clusters 8、account-management 10；原 audit 9、annotations 18、admin-review 6、role-permissions 8、core-schema 11、split-plans 11 等）；无头 Edge 2027-01-02 新功能 **账号+姿态 31 项 + 音频工作台 32 项**通过（非超管拒绝、账号创建/停用/重置、集群边界导航、真实视频扫描/GPU 缓存分析/preview/阈值调节）；根 typecheck/build 通过。测试不使用业务库账号密码，隔离库已清理测试数据。

## 历史接口明细（按日期追加；当前契约以上节为准）
- `src/server.ts`：加载/校验环境变量，监听 `127.0.0.1:${PORT}`（默认 3000）；SIGINT/SIGTERM 时关闭 app 与数据库连接池
- `src/app.ts`：`buildApp()` 组装 Fastify 实例，供 server 与测试复用
- `src/config/env.ts`：`dotenv/config` + Zod 校验 `PORT` / `WEB_ORIGIN` / `DATABASE_URL` / `AUTH_SECRET`
- `src/db/prisma.ts`：`PrismaPg` adapter 创建 `PrismaClient`；`checkDatabase()` 执行只读 `SELECT 1`；`disconnectDatabase()` 释放连接池
- `src/routes/health.ts`：`GET /api/health` → 服务状态 + 数据库连通结果（成功 `database.status=ok`；失败 503，不回显底层错误）
- `src/routes/meta.ts`：`GET /api/meta` → 仍返回旧 shared 冻结参数与三角色枚举（旧业务遗留，待后续与五表模型统一）
- `src/routes/auth.ts`：开发登录与会话：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`；`GET /api/auth/me/activity`（当前用户本月截至今天每日标注数量、累计/活跃天数）；`GET/POST /api/auth/users`（仅 super_admin 可列出/创建账号）；`POST /api/auth/change-password`（当前用户改密，成功后清除当前 Cookie）；`DELETE /api/auth/me`（当前用户注销：同一事务删除本人 `annotation_result`、`salary_counter` 与 `user`，保留 `data`；成功后清除当前 Cookie）
- `src/routes/roles.ts`（2027-01-01，权限分级）：`GET /api/roles/permissions` 返回三角色权限矩阵（含 `visionData`）；`PATCH /api/roles/:roleCode/permissions` 仅 `super_admin` 可修改 `admin` / `annotator` 的一级权限 `canLabel`、`visionData`（2027-01-02 ADR-0025 后一级另含 `canHandleConfuse`、`canViewOthersResults`）；`super_admin` 返回 403 `ROLE_LOCKED`，二级权限（当前 `canViewProgress` / `canImportSplit`；`canViewOthersResults` 已按 ADR-0025 改为一级）返回 400 `PERMISSION_READONLY`，未知字段/非布尔/空体 400 `INVALID_INPUT`。写 role 表后接口即时生效（前端刷新/重登生效）。
- `src/routes/data-assets.ts`（2027-01-01，数据资产）：`GET /api/data-assets` 仅 `super_admin`（未登录 401、其他角色 403）；按 `data_video.segment_seconds` 聚合返回 `pose.total/segments[{segmentSeconds,count,percent}]` 与 `audio:{total:0,segments:[]}`；只读、不新增表。
- `src/auth/require-user.ts`：读取签名 Cookie 恢复 active 用户；`requireSessionUser`/`requirePermission` 统一 401/403；供个人主页与视频导入接口复用；`PermissionKey` 含 `visionData`（前端展示权限，后端接口暂不拦截）
- `src/auth/activity.ts`：个人主页月度活动统计（Asia/Shanghai 本月 1 日至今天），按 `annotation_result.annotated_at` 聚合当前用户本人的标注条数；返回每日日期/数量、累计、活跃天数、今天日期，只读、不新增表
- `src/auth/password.ts`：Node `crypto.scrypt` 随机盐哈希与 `timingSafeEqual` 校验（`scrypt$salt$hash`）
- `src/auth/session.ts`：HMAC-SHA256 签名的无状态 token；`nine_axis_session` HttpOnly + SameSite=Lax Cookie，7 天有效（不新增会话表）
- `src/auth/seed-dev-accounts.ts` / `src/scripts/seed-dev-accounts.ts`：幂等写入开发过渡账号 `superadmin` / `admin` / `annotator` 与 5 个标注员列账号 `labeler_1`..`labeler_5`（角色均为 `annotator`），密码来自 `DEV_INITIAL_PASSWORD`（开发环境默认见 `.env.example`）
- `src/auth/labelerSlot.ts`（2027-01-01，多标注员结果列 + user_id + 动态空列）：提供 `annotation_result.labeler_1..5` 标签/时间/`labeler_N_user_id` 追责列的读写、条件占列（`slotNullWhere`）、按 user_id 归属与清空、活动统计的 Prisma 辅助对象；账号身份统一按 `can_label` 权限判定，不再按用户名固定映射（ADR-0019）。
- `src/routes/pose-annotations.ts`（2027-01-01，统一身份 + 动态空列；admin 默认 also 可标）：`PUT /api/pose/clips/:videoId/annotation` 仅要求 `can_label`（annotator / admin / labeler_1..5 / super_admin 均可写；仅当超管在权限页关闭某角色 `canLabel` 后才 403）；body `{ label, slotNo? }`：按 `labeler_N_user_id = viewer.userId` 找本人已占列（有则更新同列不重复计数）；无本人列则请求期望槽位（被占 409 `SLOT_LOCKED`）或最小空列（满 5 列 409 `WINDOW_FULL`），`create`/`updateMany where labeler_N: null` 原子占列并同事务写标签/时间/`labeler_N_user_id` + `salary_counter +1`；`data_id` 唯一冲突重试；不使用表锁/列锁/advisory lock；响应含 `slotNo`。
- `src/auth/activity.ts`（2027-01-01 适配，补充 user_id）：宽表结果按 `labeler_N_user_id = 当前用户 user_id` 取对应 `labeler_N_at` 统计每日数量；旧 `annotator_id/annotated_at` 结果继续兼容。
- `src/routes/auth.ts`（2027-01-01 适配，补充 user_id）：`DELETE /api/auth/me` 按 `labeler_N_user_id = 用户 user_id` 清空其槽位（标签/时间/user_id，不删整行保留其他标注员结果）；纯旧 `annotator_id` 行仍删除。
- `src/routes/video-imports.ts`：`POST /api/video-imports`（multipart：`file`、`outputDir`、`segmentSeconds`、`petSize`；仅 `can_import_split` 可用，未登录 401、其他角色 403、参数错误 400、忙碌 409）→ 上传后先算 SHA-256 并按源哈希+体型+秒数查重，同参数重复返回 **409 `VIDEO_ALREADY_SPLIT`**（不建任务/不建目录/不切文件/不写库），否则 202 返回内存任务；`GET /api/video-imports/current`、`GET /api/video-imports/:jobId` 供页面轮询；上传源文件暂存系统临时目录，任务结束清理
- `src/routes/split-plans.ts` + `src/split/`（2026-12-28，ADR-0015）：`POST /api/split-plans`（multipart：`file`、`videoDir`、`outputDir`、`petSize`；仅 `can_import_split`）→ 202 异步扫描；`GET /api/split-plans/current`、`GET /api/split-plans/:planId`、`GET .../windows?page=&pageSize=` 审阅；`POST .../confirm`（`planHash`、`acknowledgedWarnings`）执行；`POST .../cancel` 取消待审。计划/状态/窗口/源快照存 `D:\nine-axis-label-data\split-plans\<planId>\`，不新建数据库计划表。CSV 驱动固定 2 秒窗（120 槽、≥100 有效行、窗口内存现行全部有效、缺失不移位）；确认后只写用户输出目录 `labels_txt/win_*.txt` 并事务写 `data_pose`+`data_video`（`materialized=false`）；无实体视频，不调用 GPU。
- `src/media/videoSplit.ts`：离线视频切分编排层（`splitVideoFile`）——校验操作者 `can_import_split`，ffprobe 读时长，SHA-256 前 12 位作为哈希，从源文件名提取 14 位年月日时分秒作为时间戳（没有则回退文件修改时间），按 1–10 秒逐段**调用 `services/inference` FastAPI GPU 切片服务**（NVDEC `cuda` 解码 + `h264_nvenc -gpu GPU_ID` 编码；Node fetch，单段超时 315s，无 CPU 回退），每段成功回调进度；先写临时目录，成功后移入用户选择的 `outputDir` 并事务写 **`data_video`**；`raw_video`=原文件名，`start_seconds`/`end_seconds`=源视频起止秒数（正常段结束=下段开始，尾段=实际时长），`file_path`=切片绝对路径，`url` 默认 `file://`（可 `--url-prefix`），`pet_size`，`segment_seconds`；**去重键 = 源文件哈希前12位 + `pet_size` + `segment_seconds`（不新增 `source_hash` 字段，哈希从 `file_path` 文件名的 `{petSize}_{hash12}_` 段读取）**；`sourceHash` 可由上传接口传入避免重复读取；同参数重复、目标文件已存在或 `data_video.file_path` 已记录则拒绝；GPU 服务不可用/失败 → `GPU_SPLIT_UNAVAILABLE`/`GPU_SPLIT_FAILED`
- `src/media/videoImportJobs.ts`：进程内上传任务队列（queued/processing/completed/failed、processed/total、error、`errorCode` 内存态）；同一时间一个活动任务、串行执行、不落库；API 重启会丢失未完成任务状态（`data_video` 已写入的保留）
- `src/media/poseGroups.ts` / `media/byteRange.ts` / `routes/pose-clips.ts`（2026-12-27；2026-12-28 增加 materialized 过滤；2026-12-31 附带标注状态）：姿态窗口预览与标注列表。`GET /api/pose/clips` 按 `data_video` 的 `(segment_seconds, pet_size)` 实时分组，可选成对参数，并回传 `labels`（9 个姿态标签）与每项 `annotation`（`label` / `annotatedAt` / `mine` / `annotatorDisplayName`；`label` 与姓名仅本人或 `can_view_others_results` 可见）；`GET /api/pose/clips/:videoId/video` 返回 200/206/416 + HEAD；`GET /api/pose/clips/:videoId/poster` 返回实体切片首帧 JPG。三个接口仅 `requireSessionUser`（active 三角色一致）；不返回绝对路径、不使用 `data_video.url` 的 `file://`。**写入标注见 `routes/pose-annotations.ts`**。
- `src/scripts/import-video.ts`：离线切分 CLI（`pnpm --filter @nine-axis-label/api video:split -- ...`）保留为开发辅助，同样写 `data_video`；正式操作入口为 `/app/profile/permissions → /app/data/import` 超管网页
- `src/routes/pose-annotations.ts`（2026-12-31，基础姿态标注）：`PUT /api/pose/clips/:videoId/annotation`（body `{ label }`，仅 `can_label` 可用）。按 `data_pose.video_id` 找到 `txt_id`，同事务写 `annotation_result`（`data_id` 唯一 = 一人一结果，`annotator_id` 记录标注人）+ `salary_counter` `+1`；本人改标签只更新 `label`、不重复计数；他人（含超管）已标注返回 409 `ALREADY_ANNOTATED`；非法编号 400 `INVALID_VIDEO_ID`、标签不在 `POSE_LABELS` 400 `INVALID_LABEL`、窗口无 `data_pose` 404 `CLIP_NOT_FOUND`。标签清单来自 `src/split/txt.ts` 的 `POSE_LABELS`，由列表接口下发。
- `src/media/README.md`：离线视频切分/任务队列模块说明与边界
- `prisma/schema.prisma`：**五表最小核心模型 + `DataVideo`**：`Role`（2027-01-01 新增 `visionData` → `vision_data` 默认 true）、`User`、`DataPose`（`data_pose`，原 `Data`）、`AnnotationResult`（2027-01-01 临时宽表：`annotatorId/label` 可空兼容 + `labeler1..5`、`labeler1At..5At`、`data_id` 唯一）、`SalaryCounter`、`DataVideo` + `UserStatus`；`data_pose.video_id` 唯一外键，`data_video.materialized` 默认 true。
- `prisma/migrations/20261222051833_core_minimal_5_tables/`：新基线 migration + `down.sql`；`20261223082000_add_data_video/`：新增 `data_video` + `down.sql`；`20261228154500_rename_data_pose_add_video_link/`：`data`→`data_pose`、新增 `video_id` 与 `materialized` + `down.sql`；`20261231233000_add_role_vision_data/`：新增 `role.vision_data` 并把三项二级权限收敛为仅 super_admin + `down.sql`；`20270101150000_annotation_result_labeler_columns/`：`annotation_result` 放宽旧列并新增 `labeler_1..5` 与时间列 + `down.sql`
- `test/core-schema.test.ts`：五表（含改名后的 `data_pose`）约束与事务行为测试（9 项）
- `test/health.test.ts`：`/api/health`（真实 DB `SELECT 1`）、`/api/meta`（旧三角色）、未知路由 404（3 项）
- `test/auth.test.ts`：scrypt 哈希、三个 seed 账号、登录/错误密码/me/篡改 Cookie/退出清除 Cookie、未登录与标注员越权建号 401/403、超管建号、重名 409、入参校验（9 项）
- `test/profile-auth.test.ts`：修改密码（未登录 401、当前密码错误/非法参数/新旧相同 400、成功后旧密码失效、新密码可登录、当前 Cookie 被清除）与注销账号（未登录 401、事务删除本人 user/annotation_result/salary_counter、保留 data、其他用户记录不受影响、旧 Cookie 访问 /me 返回 401）（3 项）
- `test/profile-activity.test.ts`：未登录 401；返回当月截至今天逐日（含 0）、按天计数、累计/活跃天数；排除他人与上月结果（2 项）
- `test/video-split.test.ts`：源文件名时间戳/回退/命名；非超管操作者拒绝；真实 ffmpeg 生成小视频按 1 秒切分（文件落盘、命名递增、data 行、时长校验）；重复切分拒绝（3 项）
- `test/data-video.test.ts`：`data_video` 恰好九列（含 `materialized`）、`video_id` 自增、非法体型/窗口秒数/起止时间 CHECK 拒绝（2 项）
- `test/video-imports.test.ts`：未登录 401、admin/annotator 403、缺文件/非法参数 400；超管 multipart 202 → 轮询 completed 并验证 `data_video` 八字段/文件/秒数；坏视频进入 failed；当前任务恢复；**同源同参数换目录再次上传 409 `VIDEO_ALREADY_SPLIT` 且不建目录/不增行；同源改 2 秒/大体型允许并成功**（2 项）
- `test/byte-range.test.ts`：单段 `Range` 纯函数（5 项：无头、`start-end`/`start-`/`-suffix`、截断、非法/多段、空文件）
- `test/pose-groups.test.ts`：`(秒数, 体型)` 分组 key/排序/默认方案/成对参数校验（3 项）
- `test/pose-clips.test.ts`：未登录 401、三角色读列表/媒体、分组与默认、参数错误/未知组、全文与 Range 206/416、HEAD、未知 videoId/缺失文件/非法 ID、不泄露路径、`materialized=false` 过滤（10 项）
- `test/annotations.test.ts`（2027-01-01，统一身份 + 动态空列，13 项）：任何 can_label 账号（labeler_1..5、旧 annotator）身份一致可标注、按窗口动态占最小空列、每列写 label/时间/user_id、首次占列才 `salary_counter +1`、本人改标签不重复计数/幂等、满 5 列第 6 人 409 `WINDOW_FULL`、显式期望列被占 409 `SLOT_LOCKED` 后不带槽位重试成功、不同账号并发首次写同一新窗口分别占不同列、未登录 401 / admin 403、非法标签/编号/槽位 400 / 无 data_pose 404、列表按 user_id 投影与超管 `otherAnnotations` 真实显示名、labeler_1 月度活动统计
- `test/split-core.test.ts`（6 项）与 `test/split-plans.test.ts`（4 项）：CSV 解析/严格校验、2 秒窗规则、缺行不移位、121 行窗口、无效行整窗剔除、警告确认、扫描→审阅→确认→txt/data_pose/data_video 全流程及重复执行拒绝
- `test/role-permissions.test.ts`（2027-01-01，6 项）：GET/PATCH `/api/roles/permissions` 的未登录 401、非超管 403、超管读取三角色矩阵、一级权限开关与 `/auth/me` 同步、超管锁定与二级权限只读拒绝、非法入参 400；测试结束恢复 role 原值（vitest 已关闭跨文件并行避免权限位互相干扰）
- `test/data-assets.test.ts`（2027-01-01，2 项）：`GET /api/data-assets` 未登录 401、admin/annotator 403、超管聚合与 `data_video` 分组一致且音频为空占位
- 依赖：`@fastify/multipart@10.1.10`（上传）、`csv-parse`（标准 CSV 解析）
- 外部服务：`services/inference` FastAPI GPU 切片服务（`http://127.0.0.1:8001`，可用 `GPU_SPLIT_URL` 改；`GPU_ID` 在 `services/inference/.env` 设置，默认 0）；详见 [services/inference/README.md](../../services/inference/README.md)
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
pnpm dev:inference                           # FastAPI GPU 切片服务 http://127.0.0.1:8001（根 pnpm dev 会一并启动；dev:gpu-split 为兼容别名）
pnpm --filter @nine-axis-label/api seed:dev  # 写入/重置三个开发过渡账号（开发初始密码见 DEV_INITIAL_PASSWORD）
pnpm --filter @nine-axis-label/api test      # 需 PG 与 FastAPI GPU 服务运行（旧单 MP4 测试用）；隔离库 135 passed（23 files）；默认会读 .env 指向的库
pnpm --filter @nine-axis-label/api typecheck # 含 prisma generate
pnpm --filter @nine-axis-label/api build
pnpm --filter @nine-axis-label/api run prisma:validate

# 离线切片（正式入口是超管网页 /app/profile/permissions → /app/data/import；CLI 仅开发辅助）
pnpm --filter @nine-axis-label/api video:split -- --file "D:\path\DJI_20261201135614_0055_D.MP4" --out "D:\path\target-folder" --seconds 5 --size small
```

`GET http://127.0.0.1:3000/api/health` 期望返回 `status=ok`、`stage=db-connected` 与 `database.status=ok`。

## 数据库进度（2026-12-22 重置后）

- **2026-12-28 最新**：`data` 已更名 `data_pose`；`data_pose` 为 `role`/`user`/`data_pose`/`annotation_result`/`salary_counter`/`data_video`。`data_pose` 字段含 `txt_id`/`source_table`/`start_ms`/`end_ms`/`video_url`/`video_id`/`created_at`；`data_video` 增加 `materialized`。旧 185 条测试切片与 `media\slices` 文件已清理，`media\slice` 36 个旧文件保留；当前 `data_pose` 0 行、`data_video` 0 行、序列下一值 1。CSV 切分计划全流程通过 API 4 项与核心 6 项测试。
- **旧 6 张表已删除**：`auth_session`、`admin_permission`、`offboard_record`、`draft_archive`、`audit_log` 及旧结构 `user`；旧 schema/migration/测试备份在仓库外 `D:\nine-axis-label-data\backup-t03b1-20261222\`，不在仓库内。
- **个人账户口径（2026-12-23）**：改密与注销只作用于当前登录用户。签名 Cookie 无状态，改密/注销清除的是浏览器当前 Cookie，其他设备的旧令牌在 7 天有效期内仍可用；如需全局失效，后续加会话版本或会话表。开发期注销为硬删除本人结果、计数和 `user` 行，不删除 `data`；不设“最后一位超管不可注销”保护，注销超管后可用 `seed:dev` 重建三个开发过渡账号。
- **离线视频切分口径（2026-12-23）**：正式入口为超管在 `/app/profile/permissions` 点击「数据导入与切分」→ `/app/data/import` 上传 MP4、填写服务器本机 `outputDir`、秒数 1–10、体型 small/large；后端用 Cookie + `can_import_split` 校验；进程内任务进度轮询；成功后事务写 `data_video`，不再写 `data`。**不新增任务表**（`data_video` 只保留用户指定字段）；任务状态在 API 进程内存，重启丢失未完成任务。切片命名：`{small|large}_{hash12}_{源文件名14位时间戳}_{0001递增}.mp4`；正常段 `end_seconds = 下一段.start_seconds`，尾段结束为实际时长。暂不做切好的视频在页面播放/渲染；真实视频由用户本人在页面试切（测试只用临时小视频）。
- **去重口径（2026-12-24，ADR-0010）**：同一源文件哈希12位 + 相同 `pet_size` + 相同 `segment_seconds` 再次上传 → 409 `VIDEO_ALREADY_SPLIT` 并清理临时上传，不建任务/目录/切片/行；同源改秒数或体型允许（同一源可分别切 2 秒/5 秒，建议放不同输出目录避免同名文件冲突）。不新增 `source_hash` 字段或迁移：哈希取自 `file_path` 文件名的 `{petSize}_{hash12}_` 段。测试视频生成参数相互区分哈希，避免共享 DB 的并行测试误判。
- **GPU 切片口径（2026-12-24，ADR-0011；2026-12-25 ADR-0013 回退目录）**：`services/inference/main.py` FastAPI 提供 `GET /health` 与 `POST /api/split-clip`；GPU 编号 `GPU_ID` 环境变量（默认 0），NVDEC `-hwaccel cuda -hwaccel_device` + `h264_nvenc -gpu`；单进程 asyncio.Lock 串行，不引入 Redis；主 API 权限/去重/命名/事务写 `data_video` 保持；`GPU_SPLIT_URL` 默认 `http://127.0.0.1:8001`；根 `pnpm dev` 已包含 inference；与 TS 主链路 runtime/部署解耦的独立服务。当前是 Fastify 与 FastAPI 同机共享本地路径，远程算力服务器/共享存储/队列待后续。
- **数据状态（2026-12-24 11:10 用户试切后）**：用户已用 `gugugaga.mp4` 完成三次切分（5 秒/小体型 36 行 video_id 1–36；2 秒/小体型 89 行 37–125；3 秒/大体型 60 行 126–185），**共 185 行**，输出在 `D:\nine-axis-label-data\media\slices`；2026-12-25 测试后已把 sequence setval 回当前最大 185（下一次新切分 186；测试临时行已删）。旧的 `D:\nine-axis-label-data\media\slice` 36 个旧文件仍在，与当前 185 行无关。`data` 仍 0 行。测试未动用户数据。
- **ID 说明**：`video_id` 是 SERIAL。10:32 清空后第一次新切分从 1 开始；当前最大 185、sequence 185（下一新行 186）；不重编号现有主键。
- **姿态预览口径（2026-12-27，ADR-0014）**：`/app/pose` 读取 `data_video` 的实验切片做只读预览（三身份均可看；默认 2 秒/小体型；2s/small 89、3s/large 60、5s/small 36 实时分组；不建 N 张表）；`data` 字段/数据与 185 条 `data_video` 不改、不物化实验切片进 `data`。Windows 开发用 Fastify Range；Linux 上线仍用 Range，由 Nginx `/media/` 直出。`videoSplit.ts` 另修复“DB 提交后 staging 清理失败误删成品”的 bug（不改变输出/字段）。无头 Edge 三账号 E2E 72 项通过，见 `D:\nine-axis-label-data\pose-preview-20261227\pose-preview-e2e-report.json`。
- **下一步（2027-01-02 更新）**：音频标注（待排期）；RAG 知识库/向量检索；多 API 实例的 DB 计划租约/worker（当前仅单实例）；定时备份/PITR/恢复演练自动化；DB 角色分层与最小权限；`canViewProgress`、数据资产口径、旧 GPU 管线处置、测试隔离/CI 与正式导出契约。真实视频时钟校准仍未做。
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
