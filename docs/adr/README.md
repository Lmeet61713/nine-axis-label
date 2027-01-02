# adr
> 状态：ADR-0001~0005（2026-12-17）+ ADR-0006（2026-12-18，v2.6 口径与首期技术栈）+ ADR-0007（2026-12-20，三角色与计件账本口径）+ ADR-0008（2026-12-22，首期五表最小核心模型）+ ADR-0009（2026-12-23，离线视频切分 data_video 表与网页导入边界）+ ADR-0010（2026-12-24，离线切片按源哈希+秒数+体型去重，不新增字段）+ ADR-0011（2026-12-24，离线切片改用 GPU + FastAPI，GPU_ID 环境变量）+ ~~ADR-0012（2026-12-24，GPU 切片提升为 `apps/gpu-split` 一级应用，修订目录边界；2026-12-25 由 ADR-0013 取代）~~ + ADR-0013（2026-12-25，GPU 切片服务回退到 `services/inference`）+ ADR-0014（2026-12-27，姿态标注实验切片预览读 `data_video`、按秒数/体型分组、Windows Fastify Range → Linux Nginx Range，暂不改 `data`）+ ADR-0015（2026-12-28，`data` 更名 `data_pose`；CSV 驱动 2 秒窗、严格行/窗口校验、计划文件存储、txt-only 与 data_pose/data_video 写入，不上 GPU/分布式）+ **ADR-0016（2027-01-01，权限分级：通用暂不做/一级 canLabel+visionData 双开关/二级仅超管；前端元数据显隐权限 vision_data；数据资产仅超管与 2/3/4/5 秒样例切分）** + **ADR-0017（2027-01-01，annotation_result 临时扩展 labeler_1..5 结果列 + labeler_1..5 账号固定列映射；原子条件写实现锁列；逐窗即时写+DB 基准；不做集群）** + **ADR-0018（2027-01-01，补充 labeler_1..5_user_id 工资/追责字段与外键/一致性 CHECK；读写/活动/注销按 user_id 归属；补充 ADR-0017）** + **ADR-0019（2027-01-01，标注员统一身份：任何 can_label 账号均可标注，按窗口动态占最小空列并记录 user_id；修订 ADR-0017 固定账号↔列映射）** + **ADR-0020（2027-01-01，普通管理员默认 can_label=true，可标注，受超管权限开关管理；修订 ADR-0019 中“仅普通管理员只读”）** + **ADR-0021~0024（2027-01-02：切分恢复/单实例、五人众数抄送管理员终判、单张审计与备份边界、AI问答浮窗）** + **ADR-0025（2027-01-02，查看他人结果改为一级可配置权限：admin 默认开、annotator 默认关、超管固定开；修订 ADR-0016 的二级分类与 ADR-0020 的默认值）** + **ADR-0026（2027-01-02，审计扩展：role 触发器 + 登录/账号/切分应用事件 + 仅超管审计查询页）** + **ADR-0027（2027-01-02，预留数据导出/账号创建管理两个二级固定权限）** + **ADR-0028（2027-01-02，`annotation_result.label` 改为当前最终标签快照：多数≥3/管理员终判写入，未决保持 NULL）** + **ADR-0029（2027-01-02，API 数据库连接会话固定 UTC，修复 Prisma 读/筛选时间快 8 小时；落实 ADR-0002）** + **ADR-0030（2027-01-02，音频 Phase 0：最小受管模型资产 + CC0 样例 + base/tuned 嵌入与相似度 CLI 实验；不建音频表/API/页面、不设正式阈值）**
>
> 2027-01-02 后续实现新增：**ADR-0031（音频两表与候选区间切分：embedding-only、两空间可选、文件夹扫描、GPU 默认、内存队列）** + **ADR-0032（姿态窗口小集群：每 5 窗一组、追加不重排、API/UI 集群导航）** + **ADR-0033（超管账号管理：建号/停用启用/重置密码/显示名，不做硬删除/改角色/会话吊销）** + **ADR-0034（数据库自动备份与 14 天保留：pg_dump 文件非表、每日 03:30 计划任务、恢复演练）** + **ADR-0035（毫秒级视频剪切脚本仅设计文档）** + **ADR-0036（本地 Milvus 只读连通与 RAG v0.2 规划）**。

## 目的
记录架构决策（Architecture Decision Record）：为什么选这个方案、放弃了什么、后果是什么。供 AI 与开发者在改动架构相关代码前快速对齐口径。

## 当前内容
- 以下五篇已创建（2026-12-17，均为 Accepted）：
  - [ADR-0001-monorepo-结构.md](ADR-0001-monorepo-结构.md)
  - [ADR-0002-postgresql-主库.md](ADR-0002-postgresql-主库.md)
  - [ADR-0003-单机docker部署与媒体直出.md](ADR-0003-单机docker部署与媒体直出.md)
  - [ADR-0004-语言边界.md](ADR-0004-语言边界.md)
  - [ADR-0005-多标注计数器与聚合策略.md](ADR-0005-多标注计数器与聚合策略.md)
- 2026-12-18 新增：
  - [ADR-0006-v2.6口径对齐与首期技术栈.md](ADR-0006-v2.6口径对齐与首期技术栈.md) —— 取代旧 ADR 中与 PRD v2.6 冲突的备份/旧分级链/参数待确认条款；记录 Vue3+Element Plus / Fastify+Zod / 本地 PostgreSQL+Prisma 与「框架先行、不先上 Docker」
- 2026-12-20 新增：
  - [ADR-0007-三角色与计件账本口径.md](ADR-0007-三角色与计件账本口径.md) —— 用户决定：在线人员角色只有标注员/管理员/超管（取消 reviewer）；管理员审核/投票/抄送权限由超管逐项开关、超管全权且可绕过；计件账本改为进入待训练池（`export_ready`）时同事务写入；计件=计数器、不建金额薪资表；修订 ADR-0006 中与独立审核员/提交时计账相关的条款
- 2026-12-22 新增：
  - [ADR-0008-首期五表最小核心模型.md](ADR-0008-首期五表最小核心模型.md) —— 用户逐轮审阅后决定：旧 6 张账号表和旧 32 表设计作废；当前只保留 `role` / `user` / `data` / `annotation_result` / `salary_counter` 五张核心表；角色与权限合并、管理员仅看标注员进度、一人标注即完成、薪资仅纯计数；与 PRD v2.7 旧多标注/审核/计件口径的阶段性冲突以 ADR-0008 为准
- 2026-12-23 新增：
  - [ADR-0009-离线视频切分data_video表.md](ADR-0009-离线视频切分data_video表.md) —— 用户指定新增 `data_video` 最小字段表（自增主键、raw_video、起止秒数、file_path、url、pet_size、segment_seconds），不建任务表；超管通过权限总览 → `/app/data/import` 上传 MP4 并选择输出文件夹，切分进度仅保存在 API 进程内存，结果事务写 `data_video`；暂不做切片视频前端渲染/播放
- 2026-12-24 新增：
  - [ADR-0010-离线切片按源哈希秒数体型去重.md](ADR-0010-离线切片按源哈希秒数体型去重.md) —— 用户确认：去重键 = 源视频 SHA-256 前 12 位 + `pet_size` + `segment_seconds`，三者同才拒绝、不同秒数/体型允许；不新增 `source_hash` 列（哈希从 `file_path` 文件名中读取）；`POST /api/video-imports` 命中即 409 `VIDEO_ALREADY_SPLIT`，前端弹窗「该视频已经切分过」；不改 `data_video` 8 列
  - [ADR-0011-GPU离线切片FastAPI服务.md](ADR-0011-GPU离线切片FastAPI服务.md) —— 用户要求切片改用 GPU（NVDEC+NVENC）加速，切分模块落 FastAPI，`GPU_ID` 环境变量选卡；Fastify 仍负责权限/去重/命名/`data_video` 写入；不加 Redis 队列，暂不计划 CPU 回退，远程算力服务器与共享存储后续再说；**目录位置先由 ADR-0012 改为 apps/gpu-split、2026-12-25 由 ADR-0013 回退到 services/inference**
  - [ADR-0012-GPU切片提升为apps一级应用.md](ADR-0012-GPU切片提升为apps一级应用.md) —— ~~用户指出项目将作为模块接入别人系统，GPU FastAPI 至少应与 api/web/worker 同级；将应用从 services/inference 迁到 `apps/gpu-split`，修订 ADR-0004 目录边界~~（**2026-12-25 由 ADR-0013 取代**）
- 2026-12-25 新增：
  - [ADR-0013-GPU切片服务回退到services-inference.md](ADR-0013-GPU切片服务回退到services-inference.md) —— 用户确认 FastAPI 与 TS 后端解耦、服务器部署也解耦，回退到 `services/inference`；`apps/` 恢复纯 TypeScript（api/web/worker），根 `dev` 第三进程恢复 `inference` / `pnpm dev:inference`（`dev:gpu-split` 仅兼容别名）；GPU FastAPI 接口/GPU_ID/8001 端口与用户数据不变
- 2026-12-27 新增：
  - [ADR-0014-姿态标注实验切片预览与多切分方案.md](ADR-0014-姿态标注实验切片预览与多切分方案.md) —— 用户确认 `data` 字段先不改、不把 185 条实验切片物化为 `data`；姿态页只读 `data_video` 预览，不建 N 张表，按 `(segment_seconds, pet_size)` 实时分组（2/3/5 秒与体型）；三角色均可看；Windows 开发用 Fastify Range，Linux 上线仍用 Range 并改 Nginx；正式 `data` 与 `video_id` 外键待 CSV→切分文档→超管审核→执行切分/txt 流程；`segmentSeconds` 分配校验后续再做
- 2026-12-28 新增：
  - [ADR-0015-CSV切分计划与data_pose窗口写入.md](ADR-0015-CSV切分计划与data_pose窗口写入.md) —— 用户确认 `data` 更名 `data_pose`；CSV 驱动固定 2 秒窗/120 槽、窗口内现存行全部有效且有效行≥100；`data_pose.video_id` 唯一外键→`data_video.video_id`，新增 `data_video.materialized`；计划存 JSON 文件、同页审阅确认、单机串行、txt-only 不生成实体切片/不使用 GPU；真实视频时钟精度本轮不验证
- 2027-01-01 新增：
  - [ADR-0016-权限分级与前端元数据权限及数据资产.md](ADR-0016-权限分级与前端元数据权限及数据资产.md) —— 用户确认 `role.vision_data`（可视化前端元数据，默认开启，超管可关闭）；权限分通用（暂不做）/一级（canLabel、visionData，左右开关控制普通管理员/标注员）/二级（查看进度、查看他人结果、导入切分、数据资产，写死仅超管）；数据资产 `GET /api/data-assets` 仅超管、两圆盘；样例视频按 2/3/4/5 秒切分共 227 窗；其中查看他人结果已由 ADR-0025 从二级固定改为一级可配置
  - [ADR-0017-多标注员结果列与逐窗写入.md](ADR-0017-多标注员结果列与逐窗写入.md) —— 用户确认 `labeler_1..5` 不放 `data_pose`，临时给 `annotation_result` 扩 `labeler_1..5` 五列 + 时间列；创建 `labeler_1..5` 账号固定写各自列；用条件更新/唯一约束原子占列替代表锁/列锁；逐窗即时写 + DB 基准（单条 200 次 130.37 ms vs 5 条批量 40 次 31.27 ms）；不做集群
  - [ADR-0018-标注结果列补充user_id追责字段.md](ADR-0018-标注结果列补充user_id追责字段.md) —— 用户提出工资/追责需记录标注人 `user_id`；补 `labeler_1..5_user_id`（FK user、索引、与标签/时间同空同有 CHECK）、回填现有 `labeler_1` 结果；写入/读取/活动/注销按 user_id 归属；复测基准单条 200 次 121.36 ms vs 5 条 29.53 ms
  - [ADR-0019-标注员统一身份与动态空列占用.md](ADR-0019-标注员统一身份与动态空列占用.md) —— 用户纠正 `annotator` 与 `labeler_1..5` 同身份；任何 `can_label` 账号均可标注、动态占窗口最小空列并写 `labeler_N_user_id`；期望列被占 409 SLOT_LOCKED、满 5 列 409 WINDOW_FULL；清理测试结果归零
  - [ADR-0020-普通管理员默认具备标注权限.md](ADR-0020-普通管理员默认具备标注权限.md) —— 用户纠正普通管理员也有标注权限（受超管管理）：迁移把 `admin.can_label` 默认置 true；二级权限仍仅超管；管理员可在权限页被超管开关

- 2027-01-02 新增：
  - [ADR-0021-CSV切分一致性与计划单实例并发.md](ADR-0021-CSV切分一致性与计划单实例并发.md) —— 逐窗 staging/进度哈希与可续切，manifest、同卷硬链接发布、最后单 DB 事务、启动对账与三态 DB；生命周期互斥 + PostgreSQL session advisory 单实例锁；仅支持单 API 实例；组快照校验 clips/posters，diffWindows 改真实 endMs。
  - [ADR-0022-五人众数抄送与管理员终判.md](ADR-0022-五人众数抄送与管理员终判.md) —— 五个不同账号各一票；最高众数≤2 抄送、≥3 多数定稿；满 5 票冻结；行锁 + expectedUpdatedAt + 首次/最近修改时间分离；新权限 can_handle_confuse（admin on/annotator off）；独立 admin_annotation_result（label_type 0 姿态/1 音频预留）；管理员非第六票。
  - [ADR-0023-标注并发审计与备份边界.md](ADR-0023-标注并发审计与备份边界.md) —— 一张共享只增 audit_log + 标注/终判触发器与 actor；审计≠应用/代理日志；备份不建表、按全库+媒体/计划文件，提供迁移前备份与指南；DB owner 仍可绕过是残留。
  - [ADR-0024-AI问答浮窗与外部模型接入.md](ADR-0024-AI问答浮窗与外部模型接入.md) —— 用户决定先做无知识库的简单问答：内部页 AI 浮点/浮窗、单轮、`/api/assistant/ask`，服务端调 OpenAI 兼容 API（默认 DeepSeek deepseek-flash），密钥仅本地 env，超时/限流/错误脱敏；RAG/知识表/向量库本轮不做；因 4GB 显存不在本机跑 LLM。
  - [ADR-0025-查看他人结果改为一级可配置权限.md](ADR-0025-查看他人结果改为一级可配置权限.md) —— 用户验收后按日常管理分工调整：复用 `canViewOthersResults`（姿态页其他槽位标签与标注人显示名），从二级固定改为一级可配置；普通管理员默认开、标注员默认关、超管固定开；迁移 `20270102023000_admin_view_others_results` 把 admin 置 true（down 回 false）；不改五票/终判，不在抄送页显示账号名。
  - [ADR-0026-审计扩展与超管审计查询.md](ADR-0026-审计扩展与超管审计查询.md) —— 补齐账号/权限/登录/改密/建号/注销/CSV 切分计划审计：单张 `audit_log` 不变；`role` 触发器 + 应用白名单事件（不记密码/哈希/Cookie/密钥）；新增仅超管 `GET /api/audit-logs` 与 `/app/audit`；权限变更/建号/注销/改密同事务，CSV 计划审计 best-effort。
  - [ADR-0027-预留数据导出与账号创建管理权限.md](ADR-0027-预留数据导出与账号创建管理权限.md) —— `role` 新增 `can_export_data`、`can_manage_users`（二级固定仅超管，迁移 `20270102034000`）；账号列表/建号接口改为按 `canManageUsers` 校验；导出与完整账号管理页面本轮不做。
  - [ADR-0028-annotation_result-label作为当前最终标签.md](ADR-0028-annotation_result-label作为当前最终标签.md) —— 用户要求下游导出基于 `label`：满五票多数≥3 同事务写多数标签；管理员终判同事务写最终标签；抄送待终判/未定稿保持 NULL；不新增改判，不改五票/终判表/计件；迁移 `20270102035000` 回填 1 条并建索引。
  - [ADR-0029-数据库连接会话固定UTC.md](ADR-0029-数据库连接会话固定UTC.md) —— 修审计日期筛选时发现 Prisma PG 适配器按会话时区读 `timestamptz`，API 时间快 8 小时；在 `db/prisma.ts` 连接传 `options: '-c timezone=UTC'`，只影响应用连接，不改服务器/历史数据；落实 ADR-0002。
  - [ADR-0030-音频Phase0嵌入实验与模型资产入库.md](ADR-0030-音频Phase0嵌入实验与模型资产入库.md) —— 音频 Phase 0：最小受管资产（BEATs+活跃 dog-v2+两门控，10 文件、SHA 清单、LFS）、17 段 BigSoundBank CC0 样例、3 条临时参考、`audio_dog` CLI（base/tuned 768d、门控/四分类、pairwise/raw cosine/(S+1)/2、JSON/JSONL/CSV）；数值对拍/耗时/局限已记录；未建音频表/API/页面，未定正式阈值/提取器，正式 10 条参考仍缺；模型包无 LICENSE，对外再分发前需确认。
  - [ADR-0031-音频两表与候选区间切分.md](ADR-0031-音频两表与候选区间切分.md) —— 用户修订后只建 `data_audio` + `audio_result`；不建 `audio_source`/`audio_policy`/任务表；只用 embedding（base/tuned 独立可选，不用门控/四分类）；只扫描文件夹不传 CSV；默认 GPU、CUDA 失败不静默回退；阈值/区间可调、候选不自动发布；内存队列、事务写库与标注冲突拒绝、Range 预览、导出 join；测试/GPU 证据。
  - [ADR-0032-姿态窗口小集群.md](ADR-0032-姿态窗口小集群.md) —— 新增 `pose_cluster` 与 `data_pose.cluster_id/cluster_seq`，每 5 个连续窗口一组；事务内追加只增新集群、不重排旧集群/不补旧短尾；227 窗回填 46 集群（2s 18、3s 12、4s 9、5s 7）；API clusters 与前端集群内导航；不改变每窗五票，不做领取/租约。
  - [ADR-0033-超管账号管理.md](ADR-0033-超管账号管理.md) —— 新增 `/app/accounts`、账号列表安全字段、PATCH 仅支持状态/重置密码/显示名；不硬删除/不改角色/不强制首次改密；自停用与最后一位 active 超管保护；审计白名单；明确 `sessionsRevoked=false`（无状态 Cookie 不吊销的已接受限制）。
  - [ADR-0034-数据库自动备份与14天保留.md](ADR-0034-数据库自动备份与14天保留.md) —— 备份是外部 pg_dump 文件不是表；`scripts/backup-db.mjs` 全库 dump + sha256 + pg_restore -l；只清理 automatic 下 14 天前 auto 命名备份；恢复临时库演练；Windows `NineAxisLabel-DailyBackup` 每日 03:30 已注册并试跑；媒体不在 dump。
  - [ADR-0035-毫秒级视频剪切脚本设计.md](ADR-0035-毫秒级视频剪切脚本设计.md) —— 只写设计文档不实现脚本；现有姿态参数已到毫秒、CSV planner 仍整秒；拟议 `--start-ms/--end-ms` CLI、默认重编码、ffprobe 校验与帧率精度边界；CSV 毫秒窗另立变更。
  - [ADR-0036-本地Milvus连通与RAG规划.md](ADR-0036-本地Milvus连通与RAG规划.md) —— 本机 Milvus v2.4.0 只读连通成功（pymilvus 2.4.15、list_collections 已有旧演示 collection，未建/未写/未删）；按“PostgreSQL 真值 + Milvus 可重建向量索引、只检索 active、混合检索带出处”写 RAG v0.2 计划；不建知识表/API/UI/collection。

## 规划内容
- 上述 0001~0005 五篇初始 ADR + 0006~0036；后续随项目演进的重大决策（缓存策略、部署扩容、媒体存储、RAG 等）陆续追加

## 入口文档
1. 根 [AGENTS.md](../../AGENTS.md) → 本目录
2. 当前需求背景见 [PRD v2.7](../PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)；各篇 ADR 正文保留其决策时的历史版本引用
3. 术语见 [glossary.md](../glossary.md)

## 约束
- **新增 ADR 规则**：编号顺延（下一篇 0037），文件名格式 `ADR-XXXX-短标题.md`，每篇含背景/决策/备选/后果
- 已 Accepted 的 ADR 不允许就地修改；需要变更时写新 ADR 并注明取代（Supersedes）旧篇，旧篇标注 Superseded
- ADR-0001~0005 写作于 v2.4/v2.5 时期，其中与 PRD v2.6 冲突的条款已由 ADR-0006 部分取代；ADR-0006 中审核员/计件相关条款由 ADR-0007 修订；**2026-12-22 起，涉及旧 6 表/T03b 数据模型及旧多人标注/审核/计件口径的条款由 ADR-0008 阶段性取代**；其余冲突项详见 [tasks.md](../tasks.md) §7、PRD v2.7 与 [数据模型对齐.md](../数据模型对齐.md)
- 只放 Markdown；与需求无关的细节留在 PRD，与实现无关的取舍不在 ADR 展开
