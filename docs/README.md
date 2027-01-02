# docs
> **2027-01-02 最新（四）**：按用户修订落地**音频候选工作台**（[ADR-0031](adr/ADR-0031-音频两表与候选区间切分.md)、[音频 PRD v0.3](PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md)）：只建 `data_audio` + `audio_result` 两表（迁移 `20270102150000_audio_two_tables`）、`source` 为区间字段、不用门控/分类输出、base/tuned 独立可选、只扫描文件夹不传 CSV、默认 GPU（独立 CUDA venv，失败不静默回退）、低/高阈值与区间可调且改阈值复用逐窗缓存、内存队列不建任务表、Range 源文件预览、`audio_result` CSV join 导出；真实两段本地视频（GPU，冷缓存墙钟 9.5–11.2s，170.24s/113 窗前向约 2.02s 对比 CPU 16.70s，显存峰值 789 MiB/4096 MiB）写入 31 条候选（base 15 / tuned 16），`audio_result` 为空，正式 10 条参考/阈值校准/五票/管理员终判仍未实现。同期落地**姿态小集群** `pose_cluster` + `data_pose.cluster_id/cluster_seq`（迁移 `20270102151000_pose_clusters`，227 窗回填 46 组；[ADR-0032](adr/ADR-0032-姿态窗口小集群.md)）、**超管账号管理** `/app/accounts` 与 `PATCH /api/auth/users/:userId`（[ADR-0033](adr/ADR-0033-超管账号管理.md)）、**自动备份** `scripts/backup-db.mjs` + Windows 每日 03:30 任务（保留 14 天，[ADR-0034](adr/ADR-0034-数据库自动备份与14天保留.md)）、**毫秒剪切仅设计文档**（[ADR-0035](adr/ADR-0035-毫秒级视频剪切脚本设计.md)）与 **Milvus 只读连通 + RAG v0.2 计划**（[ADR-0036](adr/ADR-0036-本地Milvus连通与RAG规划.md)）。验证：隔离库 API **27 文件/170 项**、Python `audio_dog` **145 项**、无头 Edge 账号+姿态 **31 项**、音频工作台 **32 项**通过；业务库 11 张业务表/14 迁移/8 账号/227 窗/46 集群/31 音频候选/0 音频标注。以下旧条目保留为历史。
>
> **2027-01-02 最新（三）**：审计扩展与超管审计查询（[ADR-0026](adr/ADR-0026-审计扩展与超管审计查询.md)）、预留数据导出/账号创建管理权限（[ADR-0027](adr/ADR-0027-预留数据导出与账号创建管理权限.md)）、`annotation_result.label` 作为当前最终标签（[ADR-0028](adr/ADR-0028-annotation_result-label作为当前最终标签.md)）、API 连接会话固定 UTC（[ADR-0029](adr/ADR-0029-数据库连接会话固定UTC.md)）已落地。迁移 `20270102034000_audit_reserved_permissions`、`20270102035000_annotation_final_label`、`20270102036000_table_column_comments` 已应用（备份 `runtime-data/backups/nine_axis_label-before-audit-label-comments-20270102-034040.dump`）；新增仅超管 `/app/audit` 与 `GET /api/audit-logs`、role 审计触发器和登录/账号/CSV 计划白名单事件；满五票多数≥3 与管理员终判写入 `label`（未决保持 NULL）；8 表/80 列/枚举 COMMENT 全覆盖；根 typecheck/build 通过；隔离测试库全量 API **24 文件 / 145 项通过**，无头 Edge **34 项通过**；业务库 8 账号/227 窗/8 标注（`label` 非空 1 条）/1 终判/6 计件/38 审计；临时测试库已删除。**音频 Phase 0 已完成并落盘**：最小受管模型资产（10 个运行时文件、536,499,630 字节、SHA 清单、LFS）、17 段 BigSoundBank CC0 样例、`services/inference/audio_dog` CLI 与 50 项测试、2 段真实视频本地只读验证（170.24 s/113 窗 CPU 前向约 16.7 s）；报告见 [音频 Phase 0](音频Phase0-模型相似度实验.md)，设计见 [音频 PRD v0.2](PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) 与 [ADR-0030](adr/ADR-0030-音频Phase0嵌入实验与模型资产入库.md)。临时参考 AUC 0.959 但 0.40/0.70 不能直接作为阈值；正式 10 条参考仍缺；**音频表/API/页面仍未实现**。
>
> **2027-01-02 最新（二）**：查看他人结果改为一级可配置权限（[ADR-0025](adr/ADR-0025-查看他人结果改为一级可配置权限.md)）——复用 `can_view_others_results`；迁移 `20270102023000_admin_view_others_results` 已应用，普通管理员默认开启、标注员默认关闭、超级管理员固定开启；全量 API 测试 **23 文件 / 135 项通过**，无头 Edge **9 项**通过；姿态页“其他标注员结果”按权限展示标签和显示名，五票锁定/管理员终判/抄送页未变。
>
> **2027-01-02 最新（一）**：切分中断恢复与单实例锁（[ADR-0021](adr/ADR-0021-CSV切分一致性与计划单实例并发.md)）、五人众数抄送与管理员终判（[ADR-0022](adr/ADR-0022-五人众数抄送与管理员终判.md)）、单张共享审计与备份边界（[ADR-0023](adr/ADR-0023-标注并发审计与备份边界.md)）、AI 问答浮窗（[ADR-0024](adr/ADR-0024-AI问答浮窗与外部模型接入.md)）已落地。迁移 `20270102000000_annotation_confuse_admin_review_audit` 新增 `role.can_handle_confuse`、`annotation_result.is_confuse/confuse_at/labeler_N_updated_at`、`admin_annotation_result`、共享 `audit_log`；新增 `/api/admin/annotations`、`/app/review`、`POST /api/assistant/ask` 与全局 AI 浮窗。全量 API 测试在独立临时测试库 **23 文件 / 133 项通过**；无头 Edge 界面 14 项通过（真实 AI 回答、权限开关、管理员/标注员布局）；业务库账号密码未被测试重置。RAG 知识库/向量检索仍未实现，当前只是无知识库的 AI 浮窗问答。详见下方索引与 `docs/架构评审-2027-01-01.md` 逐项修复复核。
>
> **2027-01-01 最新（五）**：普通管理员默认具备标注权限（[ADR-0020](adr/ADR-0020-普通管理员默认具备标注权限.md)）——迁移把 `role.admin.can_label` 置 true，普通管理员也可标注（仍受超管权限页开关管理，二级权限仍仅超管）；API 全量 **99 passed**。
>
> **2027-01-01 最新（四）**：统一标注员身份 + 动态空列（[ADR-0019](adr/ADR-0019-标注员统一身份与动态空列占用.md)）——`annotator` 与 `labeler_1..5` 同角色同身份，任何 `can_label` 账号均可标注（普通管理员口径见上条 ADR-0020）；每窗按 `labeler_N_user_id` 找本人列，无则动态占最小空列并写标签/时间/user_id；被占 409 `SLOT_LOCKED`、满 5 列 409 `WINDOW_FULL`；测试结果已清零（`annotation_result`/`salary_counter` 0 行，227 条数据保留）；API 全量 **99 passed**。
>
> **2027-01-01 最新（三）**：多标注员结果列补充 `labeler_1..5_user_id` 工资/追责字段（[ADR-0018](adr/ADR-0018-标注结果列补充user_id追责字段.md)）——每列 tags/时间/user_id 三者同空同有 CHECK、FK user、索引；回填现有 `labeler_1='站'` 的 user_id；写入/读取/活动/注销按 user_id 归属；他人 user_id 的列拒绝覆盖（409）；基准复测单条 200 窗 121.36 ms vs 5 条批量 29.53 ms；API 全量 **98 passed**。
>
> **2027-01-01 最新（二）**：多标注员结果列落地（[ADR-0017](adr/ADR-0017-多标注员结果列与逐窗写入.md)）——`labeler_1..5` 不放 `data_pose`；`annotation_result` 临时扩 `labeler_1..5` 与 `labeler_1_at..5_at` 五组列（旧 `annotator_id/label` 改可空兼容），新增 5 个 `labeler_1..5` 标注账号固定写各自列；用原子条件写/唯一约束实现“锁列”不用表锁；逐窗即时写入 + DB 基准（200 窗单条 130.37 ms vs 5 条批量 31.27 ms，见 [性能记录-标注写入.md](性能记录-标注写入.md)）后仍保持逐窗即时写；真实页面已用 `labeler_1` 标注首窗（`labeler_1='站'`）验证并保留 1 条结果。
>
> **2027-01-01 最新**：权限分级与数据资产已落地（[ADR-0016](adr/ADR-0016-权限分级与前端元数据权限及数据资产.md)）——`role` 新增 `vision_data`（前端元数据显隐，默认 true），一级权限 `canLabel`+`visionData` 由超管双开关控制普通管理员/标注员，二级权限（查看进度/查看他人结果/导入切分/数据资产）写死仅超管，通用权限暂不做；新增 `/api/roles/permissions` 与 `/api/data-assets`；个人主页新增“数据资产”双圆盘（仅超管可看），姿态页新增“隐藏/展开元数据”按钮；同一视频 2/3/4/5 秒样例共 227 窗（89/59/44/35）已切分入库。以下 2026-12-28 条目保留为历史。
>
> **2026-12-28**：CSV 切分计划第一版已落地（[ADR-0015](adr/ADR-0015-CSV切分计划与data_pose窗口写入.md)）——`data` 更名 `data_pose`，新增 `data_pose.video_id` 唯一外键与 `data_video.materialized`；`/app/data/import` 改为「上传 CSV + 视频文件夹 → 2 秒窗计划 → 同页审阅 → 确认后只输出 txt 并写两表」；旧 185 条 `data_video` 与 `media\slices` 对应文件已清理，当前 `data_pose`/`data_video` 0 行、序列下一值 1；API 61 passed，无头 Edge 15+9 项通过。下一步：真实视频时钟校准、物理视频切片与正式标注接入。以下旧行保留为历史，`data` 旧称见 ADR-0015。
>
> 状态（2026-12-27）：**2026-12-22 起当前核心数据模型按 ADR-0008 为五表最小核心**（`role` / `user` / `data` / `annotation_result` / `salary_counter`），**2026-12-23 按 ADR-0009 新增离线切片表 `data_video`**，**2026-12-24 按 ADR-0010 增加按源哈希12位+秒数+体型去重（不新增字段）**，**2026-12-24 按 ADR-0011 将切片编码迁到 FastAPI（NVDEC+NVENC，`GPU_ID` 环境变量；不引入 Redis 队列），2026-12-25 按 ADR-0013 回退为 `services/inference` 独立服务（与 TS 主链路解耦、可独立部署）**，**2026-12-27 按 ADR-0014 完成姿态标注实验切片视频预览**（`/app/pose` 读取 `data_video`，按 2/3/5 秒 + 体型切换，三角色可看，Fastify Range 206；`data` 字段与 185 条实验切片物化暂不做，待 CSV→切分文档→超管审核→执行切分/txt 流程）；旧 6 张账号表、旧 T03b 计划与旧 32 表参照稿已作废。框架脚手架 + 数据库连接 + 五表最小核心 schema + 开发登录/三过渡账号 + 内部首页三栏目骨架（`/app`）+ 个人主页第一版（`/app/profile`、修改密码、只读权限总览、开发期注销、月度标注折线图）+ 权限总览 → `/app/data/import` 超管网页上传/切分（1–10 秒、自选本地输出目录、进度、`data_video` 写入、同参数重复弹窗、GPU FastAPI 编码）+ 外部首屏三幕开场首版（第三幕逻辑待重做）已完成；PRD v2.7 保留为旧业务需求参考，后续统一升版。下一步：CSV 上传 → 切分文档 → 超管审核 → 执行切分/txt → 写入正确的 `data`（含 `data.video_id` 外键），随后正式标注、`segmentSeconds` 分配校验与超管分配标注权限（逐项先预告并等确认）

## 目的
项目全部文档的统一入口与索引。AI 或新人先读根 [AGENTS.md](../AGENTS.md)，再按需进入本目录查文档。

## 当前内容
- [PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md) —— 旧业务需求基线（2026-12-20 定向修订：三角色、无 reviewer；计件账本入待训练池后写入；ADR-0007）；**其中旧 5 人/审核/计件/集群等数据模型口径已被 ADR-0008 阶段性取代**
- [PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md) —— 历史版本（保留追溯）
- [PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md](PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md) —— **音频当前实现口径（2027-01-02）**：用户修订为 `data_audio`/`audio_result` 两表、embedding-only（无门控/分类输出）、base/tuned 可选、只扫描文件夹不传 CSV、默认 GPU、阈值/区间可调、候选不自动发布、内存队列、Range 预览与导出 join；五票/管理员终判/正式参考/阈值校准尚未实现。
- [PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md](PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) —— **历史版本（2027-01-02，已被 v0.3 取代）**：Phase 0 后三表/门控/受管 Inbox/自动发布评审稿，保留追溯。
- [PRD/PRD_音频标注系统_核心功能模块方案_v0.1.md](PRD/PRD_音频标注系统_核心功能模块方案_v0.1.md) —— 音频标注 v0.1 草案（2027-01-01，历史版本，待评审/不动代码）：一个身份两个路由；超管导入完整源音频、模型+人工确认区间；三张表、不落永久切片、区间即时取流（视频+音频）；五票最高众数抄送管理员；2027-01-02 只补共享管理员终判表/权限口径，音频实现仍未开始
- [PRD/PRD_标注知识助手_RAG_v0.2.md](PRD/PRD_标注知识助手_RAG_v0.2.md) —— **RAG 设计计划 v0.2（2027-01-02，仅计划、未实现、暂不排期）**：核实本机 PostgreSQL 16.10 与 Milvus v2.4.0；Milvus 只读连通成功（pymilvus 2.4.15，既有旧演示 collection 未动，未建新 collection/向量）；PostgreSQL 存知识真值，Milvus 存可重建 active 向量索引，关键词+向量混合检索、带出处、证据不足拒答、不自动索引全量历史文档；不建知识表/API/UI。
- [PRD/PRD_标注知识助手_RAG_v0.1.md](PRD/PRD_标注知识助手_RAG_v0.1.md) —— **RAG 历史草案（2027-01-01）**：保留追溯，方向见 v0.2。
- [PRD/](PRD/README.md) —— PRD 目录
- [tasks.md](tasks.md) —— **2–3 周实施任务流**（旧排期；2026-12-22 数据模型重置说明见文首）；含 M1–M20 覆盖、审核问题与 PRD 冲突清单
- [数据模型对齐.md](数据模型对齐.md) —— **当前数据模型（已落地）**：11 张业务表（五表核心 + `data_video` + `admin_annotation_result` + 共享 `audit_log` + 音频两表 `data_audio`/`audio_result` + `pose_cluster`）字段字典、权限矩阵、`label` 最终标签、五人抄送/行锁/CAS、集群关系、审计与扩展边界；14 个迁移；11 张业务表全表/列与枚举中文 COMMENT
- [开发过程记录.md](开发过程记录.md) —— 每个编码阶段的人工可读流水（命令、改动、验证、截图说明；敏感值不记录）
- [性能记录-姿态窗口切换.md](性能记录-姿态窗口切换.md) —— 姿态标注“点下一段”实测耗时、预取效果与复现方法
- [性能记录-标注写入.md](性能记录-标注写入.md) —— 标注写入 DB 层基准（逐窗单条 vs 5 条批量，2027-01-01）与“保持逐窗即时写”结论
- [视频切片参数取舍指南.md](视频切片参数取舍指南.md) —— 分辨率 / 帧率 / 码率 / preset / 音轨怎么选、怎么判断（含 720p 码率临界点与 preset 实测）
- [切分测试用例清单.md](切分测试用例清单.md) —— 手动测试“去重 / 冲突 / 不合规”的步骤与预期（配套 `model_data/split-test/` 小样例）
- [架构评审-2027-01-01.md](架构评审-2027-01-01.md) —— 2027-01-01 架构评审与设计风险清单（首评 12:13；2027-01-02 修复复核：已在 §3.1~§3.4 写出修复结果/验证/残留，执行恢复、并发/时间口径、计划互斥已修复或限定单实例，生产化事项仍部分保留）
- [音频Phase0-模型相似度实验.md](音频Phase0-模型相似度实验.md) —— **音频 Phase 0 历史离线 POC 报告（2027-01-02）**：模型资产/数值对拍、17 段 CC0 样例与 3 条临时参考、门控/相似度/AUC/两两余弦、真实视频 CPU 耗时、许可与局限；**当前音频规则以 PRD v0.3 为准（不用门控/分类输出，临时参考与 0.40/0.70 未校准）**
- [毫秒级视频剪切脚本设计.md](毫秒级视频剪切脚本设计.md) —— **仅设计文档（2027-01-02）**：拟议毫秒起止剪切 CLI 参数、ffmpeg/ffprobe 示例、校验/失败清理与帧率精度边界；本轮未实现脚本，CSV 毫秒窗口另立变更（ADR-0035）
- [交接文档.md](交接文档.md) —— 会话交接进度与下一步
- [glossary.md](glossary.md) —— 术语表（分段/集群/计数器/聚合策略/封存/返工/离职状态机，含英文字段名对照）
- [adr/](adr/README.md) —— 架构决策记录（ADR-0001~0036；新增 **ADR-0031 音频两表与候选区间切分**、**ADR-0032 姿态窗口小集群**、**ADR-0033 超管账号管理**、**ADR-0034 数据库自动备份与14天保留**、**ADR-0035 毫秒级视频剪切脚本设计**、**ADR-0036 本地 Milvus 连通与 RAG 规划**；此前 0026~0030 为审计/预留权限/最终标签/UTC/音频 Phase 0）
- [guides/](guides/README.md) —— 运维与开发手册；已含 [模块注释规范.md](guides/模块注释规范.md) 与已更新的 [数据备份与恢复.md](guides/数据备份与恢复.md)（自动备份/14 天保留/恢复演练）；异机/加密/部署手册等仍规划中
- 部署层边界占位：[../deploy/README.md](../deploy/README.md)（Nginx 草案；Nginx/Redis/PostgreSQL/Worker 职责划分；当前未启用）

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)（AI 硬规则 + 项目地图）
2. [数据模型对齐.md](数据模型对齐.md)（**当前 11 张业务表/14 迁移/全部字段与关系口径**）
3. [PRD v2.7](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（旧业务需求基线；与 ADR-0008 冲突的旧数据模型/流程口径暂不适用）
4. [tasks.md](tasks.md)、[开发过程记录.md](开发过程记录.md)、[glossary.md](glossary.md)、[adr/](adr/README.md)、[交接文档.md](交接文档.md)

## 约束
- **PRD v2.7 是旧业务需求基线**；2026-12-22 起当前五表最小核心模型与阶段口径以 [ADR-0008](adr/ADR-0008-首期五表最小核心模型.md) 与 [数据模型对齐.md](数据模型对齐.md) 为准，旧多标注/审核/计件/集群等设计待后续 PRD 升版统一
- 只放 Markdown 文档；不放代码、配置或运行产物
- 新增文档须在本 README 补索引
- 历史阶段（2026-12-27）：`/app/pose` 只读 `data_video` 做实验切片预览；该描述已被后续实体切片/正式标注取代，仅作历史追溯。
- 当前阶段（2027-01-02 最新）：`/app/pose` 读 `data_video` 实体切片并做五人标注（行锁 + `expectedUpdatedAt` + 满票冻结；众数≥3 定稿、≤2 抄送），并按 `pose_cluster` 每 5 窗一组做集群内导航（ADR-0032）；满五票多数≥3 或管理员终判同事务写 `annotation_result.label`（ADR-0028）；管理员终判在独立 `admin_annotation_result` 且同步 `label`；共享 `audit_log` 覆盖标注/终判/角色/音频两表触发器与登录/改密/建号/账号管理/注销/CSV 计划/音频分析事件，超管可在 `/app/audit` 查询（ADR-0026/0033/0031）。`/app/audio` 为超管音频候选工作台（扫描文件夹、embedding-only、base/tuned 可选、默认 GPU、阈值/区间可调、内存队列、Range 预览），只写 `data_audio` 候选；`audio_result` 与五票/终判接口尚未实现；正式 10 条参考/阈值仍缺（ADR-0031、PRD v0.3）。`/app/accounts` 仅 `canManageUsers`，支持建号/停用启用/重置密码/显示名，不硬删除/不改角色/不吊销现有 Cookie（ADR-0033）。自动备份 `scripts/backup-db.mjs` + 每日 03:30 任务、14 天清理、恢复演练（ADR-0034）；毫秒剪切仅设计文档（ADR-0035）；Milvus 只读连通、RAG 仅 v0.2 计划（ADR-0036）。CSV 切分按“staging 续切 → 文件发布校验 → 最后单一 DB 事务”执行并做启动对账（ADR-0021~0023）；旧 ADR-0015 的“只输出 txt/固定 2 秒/不物化”描述为历史，执行实现以 ADR-0021 为准；查看他人结果为一级可配置（ADR-0025）。
