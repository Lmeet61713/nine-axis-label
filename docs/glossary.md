# 术语表（Glossary）

> **2026-12-22 当前阶段说明**：数据模型已按用户审阅重置为五表最小核心（见 [数据模型对齐.md](数据模型对齐.md) 与 [ADR-0008](adr/ADR-0008-首期五表最小核心模型.md)）。下文关于分段/集群/5 人计数器/审核抽检/计件账本/离职状态机等术语为旧业务参考；与当前五表核心冲突的旧口径暂不适用于当前阶段，后续 PRD 升版时统一。

> 主术语旧口径以《PRD_视频标注管理系统_核心功能模块方案_v2.7》（`docs/PRD/`）为旧业务需求参考，本表是面向工程实现的速查口径，不替代 PRD 或当前五表模型；2026-12-22 起当前数据模型与阶段口径以 ADR-0008 + [数据模型对齐.md](数据模型对齐.md) 为准。

## 2027-01-02 当前实现术语（工程速查）

> 以下为当前实施口径；与下方旧 PRD 术语冲突时，以本表、[数据模型对齐.md](数据模型对齐.md) 与当前 ADR 为准。

| 术语 | 英文 / 字段名 | 定义 | 出处 |
|---|---|---|---|
| 当前最终标签 | `annotation_result.label` | 下游导出基字段：满五票最高众数≥3 时写多数标签；管理员终判后写最终标签；未定稿/抄送待终判保持 NULL；不是第六票，不替代五票原始列 | ADR-0028 |
| 管理员终判 | `admin_annotation_result` / `final_label` | 普通管理员对五票无多数抄送案件的一次性最终判定，独立成表、不改五票、不计件；终判同事务同步 `annotation_result.label`；当前不可改判/撤销 | ADR-0022、ADR-0028 |
| 共享审计 | `audit_log` | 单张只增审计表：标注/管理员终判/角色权限触发器 + 登录、改密、建号、注销、CSV 计划应用白名单事件；拒绝 UPDATE/DELETE/TRUNCATE（DB owner 仍可绕过） | ADR-0023、ADR-0026 |
| 审计操作者 | `actor_user_id` / `db_user` | 应用事务内设置 `app.actor_user_id`；直接 SQL 改库 actor 为空但记录数据库用户；已删账号历史 actor 仍保留 user_id（不建 FK） | ADR-0023、ADR-0026 |
| 超管审计记录页 | `/app/audit` / `GET /api/audit-logs` | 仅 active `super_admin` 可查询/查看（未登录 401、其他角色 403）；支持实体/动作/操作者/日期过滤、分页、展开 old/new JSON；只读 | ADR-0026 |
| 数据导出权限 | `can_export_data` / `canExportData` | 二级固定权限（预留），当前仅 `super_admin` 为 true；通用导出尚未实现。音频已定稿结果导出 `GET /api/audio/results/export` 暂按超管硬隔离，不使用此权限位 | ADR-0027、ADR-0031 |
| 账号创建管理权限 | `can_manage_users` / `canManageUsers` | 二级固定权限，当前仅 `super_admin` 为 true；`GET/POST/PATCH /api/auth/users` 与 `/app/accounts` 按此校验，支持建号、停用/启用、重置密码、改显示名；不硬删除/不改角色（见账号管理） | ADR-0026、ADR-0027、ADR-0033 |
| UTC 连接会话 | `options: '-c timezone=UTC'` | API 的 Prisma PG 连接固定会话 UTC，避免本地 +08 时区导致读取与日期筛选快 8 小时；不改服务器时区与历史数据，落实 ADR-0002 | ADR-0029 |
| 姿态小集群 | `pose_cluster` / `data_pose.cluster_id` / `cluster_seq` | 按 `(segment_seconds, pet_size)` 方案每 5 个连续窗口分一组（允许短尾），是导航与未来领取单位；旧/测试窗口可为空。追加切分只增新集群、不重排旧集群/不补短尾；不改变每窗五票，不做领取/租约/锁；业务库 227 窗回填 46 组 | ADR-0032 |
| 音频 Phase 0（历史） | `services/inference/audio_dog` | 2027-01-02 离线 POC：最小受管模型资产（BEATs+活跃 dog-v2 头+门控，SHA 校验）、17 段 CC0 样例、3 条临时参考、CLI 输出 base/tuned embedding/门控/四分类/pairwise/参考分与耗时；Phase 0 时未建音频表/API/页面。当前产品规则以音频 PRD v0.3 为准（不用门控/分类输出） | ADR-0030、音频 PRD v0.3 |
| base / tuned 嵌入 | `beats-as2m-frozen-12l-mean-768-v1` / `dog-v2-beats6-tuned-12l-mean-768-v1` | 两个不同的 768 维空间：base 为冻结 12 层 BEATs 均值池化；tuned 为冻结前 6 层 + 微调后 6 层尾部；不得混用/跨空间比较 | ADR-0030 |
| 临时参考集 | `temporary_reference` / `is_official_reference_set=false` | Phase 0 用 D02/D04/D10 三条 CC0 样例验证相似度管线，已从查询集排除；不是用户正式 10 条参考，不得用于阈值校准/验收 | ADR-0030、audio_samples README |
| 受管 Inbox（历史设计） | 受管根下 `inbox/` | PRD v0.2 的导入设想；v0.3 已按用户修订改为“只扫描受管文件夹、不传 CSV、不建来源/Inbox 表”，未实现也不作为当前路线 | 音频 PRD v0.2（历史）/v0.3 |
| 音频候选工作台 | `/app/audio`、`/api/audio/*` | 仅超级管理员的音频候选界面/接口：扫描受管文件夹、选择 base/tuned、调阈值/区间、默认 GPU 提交、轮询内存任务、查看候选并按源 Range 预览；不提供五票/终判/发布，不传 CSV、不落永久切片；任务队列重启丢失（候选保留） | ADR-0031、PRD v0.3 |
| 音频候选区间 | `data_audio` | 模型按 embedding 参考相似度找到的候选：`source` 受管路径、`start_ms`/`end_ms` 源时间轴、`score=(S+1)/2` 0–1、`embedding_space` base/tuned；同源同空间重跑可替换，但存在 `audio_result` 时整任务拒绝覆盖；不建 audio_source/策略表 | ADR-0031 |
| 音频结果宽表 | `audio_result` | 一音频候选一行：`audio_id` PK/FK、`labeler_1..5`、`labeler_1..5_user_id`、`label` 最终标签（12 列，仿姿态）；本轮只建表/审计触发器/导出接口，**未写入业务数据**；五票/终判待后续另立 ADR | ADR-0031 |
| segment（音频候选切分） | `audio_dog segment` | 只用 embedding（不用门控/四分类输出）；固定 3s 窗/1.5s 步长；对每条参考归一化余弦取均值 S、映射 `(S+1)/2`；低阈值以下丢弃、低–高/高档候选都保留、不自动发布；按覆盖率合并、最短丢弃、最长在最低分窗边界切开；结果可映射 data_audio，raw cosine 只留缓存 | ADR-0031、audio_dog README |
| embedding 空间 | `embedding_space` / `base` / `tuned` | base=冻结 BEATs 12 层均值 768d；tuned=活跃 dog-v2 尾部 768d；两个空间独立算分/存候选，不能混用或跨空间比较；界面默认都选，可只选一个 | ADR-0030、ADR-0031 |
| 逐窗分数缓存 | `runtime-data/audio-analysis/score-cache/` | 保存每源/空间的逐窗 raw cosine 与映射分，key 含源路径/大小/mtime、空间/模型/参考集/runtime，阈值与 min/max/gap 不参与 key；改阈值命中缓存不重跑模型；CPU/GPU 缓存不互通；缓存失败只 warning，不入库 | ADR-0031 |
| 自动备份 / 14 天保留 | `scripts/backup-db.mjs`、`NineAxisLabel-DailyBackup` | 每日 03:30 生成整库 `pg_dump -Fc` 外部文件（非表）+ `.sha256`，`pg_restore -l` 校验，失败不清理；只清理 automatic 下超过 14 天的 auto 命名备份，不删迁移前手工备份；媒体/模型/源文件不在 dump；无异地/加密/PITR | ADR-0034、备份指南 |
| 账号管理 / 停用 | `/app/accounts`、`PATCH /api/auth/users/:userId`、`user.status` | 超管可建号、停用/启用、重置密码、改显示名；不能硬删/改角色/自停用/停用最后一位 active 超管；审计 user/UPDATE 白名单；无状态 Cookie 不因重置密码吊销，停用期间 401、启用后未过期旧 Cookie 可恢复 | ADR-0033 |
| 毫秒级剪切设计 | `docs/毫秒级视频剪切脚本设计.md` | 仅设计文档（未实现）；拟议 `--input/--start-ms/--end-ms/--output`、默认重编码、ffprobe 校验、失败清理与帧率精度边界；现有姿态 clipper 已传三位小数秒、CSV planner 仍整秒，CSV 毫秒窗另立变更 | ADR-0035 |

## 旧称映射说明

| 旧称 / 旧口径 | 现行术语 | 生效版本 |
|---|---|---|
| 2 秒切片 / 2 秒窗口 / 120 槽窗口 | **分段**（segment） | v2.4 统一 |
| 多人标注固定「取平均」 | **聚合策略**（aggregation_strategy）参数化，默认 `max_confidence` | v2.4 替代 v2.2 口径 |
| 离职人员按 role 流转 / `deleted` 状态 | **离职状态机**：`status` 单维流转，`role` 保持原值；`deleted` 废弃 | v2.3/v2.4 |
| 集群独占锁阻止他人标注 | v2.6 最终定为**集群级数据库独占写锁**（同一时间一个集群仅一个标注员操作）；移除 claim 机制；分段提交仍用短事务行锁保证计数原子性 | v2.1 → v2.5 claim 并行 → **v2.6 集群级独占写锁** |
| 单一 `total_count` 总数 | **计数账本**（annotation_count_ledger）追加式明细账 | 沿用并强化 |
| 分段固定时长旧称（切分粒度描述混用） | 统一以「分段（2 秒）」表述播放与标注单元 | v2.4 |

## 术语表

| 术语 | 英文 / 字段名 | 定义 | 备注（旧称与出处章节） |
|---|---|---|---|
| 分段 | segment / `segment_id` | 2 秒视频分段，是在线播放、切换与标注的基本单元，与 120 槽 IMU 分析窗 1:1 对应；由离线切分生成，含 `segment_id`、`source_video_id`、`start_time_ms`/`end_time_ms`、`media_path`、`media_status`、`auto_tag_seq` 等元数据 | 旧称「2 秒切片 / 120 槽窗口」，v2.4 统一为「分段」；出处 §1.2 继承约束、§3.1 OF-01、§5.1、§5.4、§7.2、§12 版本记录 |
| 数据集 | dataset / `dataset_id` | 分段的最外层来源集合（如 `taidi_data`），含 `storage_root` 等元数据；离线统计与集群划分按数据集 / 犬只 / 源视频维度展开 | 出处 §3.1 OF-03、§7.2 |
| 源视频 | source_video / `source_video_id` | 原始长视频，离线切分为多个分段；可按犬只（`dog_id`）与视频统计分段数量级差异（如 200 与 2000 段）；在线不流式播放原始长视频 | 出处 §1.2、§3.1 OF-03、§7.2 |
| 集群 | cluster / `cluster_id`、`cluster_segment_size`、`order_in_cluster` | 管理员按**同 `dog_id`、同 `source_video_id`、时间连续**区间人工划分的小集群，是最小任务分配与自动推送粒度；默认 20 个分段（冻结，v2.6），尾集群不补齐；禁止任何跨犬只、跨源视频或跨时间断档混合；分段按 `order_in_cluster` 有序排列，含 `push_seq`、`division_version` | v2.5 调整；同一犬只同一源视频可拆为多个连续集群；出处 §3.1 OF-04~OF-07、§5.1、§5.6、§7.2、Q-OF-06 |
| 分段标注计数器 | `annotation_count`（分段字段）/ `required_annotations_per_segment`（任务级参数，分段快照字段 `required_annotations`） | 每分段维护的「已提交独立标注人数」计数器；默认阈值 5（冻结，v2.6）（Q-CT-09）；并发更新必须原子；计数满即自动离池 | v2.4 新增；阈值与比例建议上线试运行一周后回调；出处 ON-28、§5.12、PE-21、§7.2 |
| 集群级独占写锁（v2.6 新设计） | `cluster_lock` | **集群级数据库独占写锁**：同一时间一个集群仅一个标注员能持锁（`status = held`）；默认租约 10 分钟，到期自动释放；用户注销 / 离职时锁立即释放，标注中集群进入**优先预加载池**（高优先级）；分段提交仍用 PostgreSQL 短事务行锁保证计数原子性；**v2.6 废弃 claim 机制** | v2.6 重写；替代 v2.5 的 claim 并行设计；出处 ON-12、ON-31/32、§5.12、§6.2、§7.3 |
| 聚合策略 | aggregation_strategy / `aggregation_strategy` | 任务级参数，控制计数满后的聚合计算方式：`max_confidence`（取最大置信度标注）/ `average`（最高姿态概率平均）/ `majority_vote`（多数投票）；默认 `max_confidence`（冻结，v2.6）；聚合为显式计算，原始标注与聚合结果分区留存 | v2.4 参数化，替代 v2.2 固定「取平均」口径；出处 ON-23、§5.8、§5.12、§12 版本记录 |
| 审核抽检 | review_sample_rate / `review_record` | 分段聚合后进入待审核池，管理员（需 `can_review`）或超管按默认 10%（冻结，v2.6）随机抽样复核；未抽中按规则免审直接进入待训练池（`export_ready`）；抽中通过 → 待训练池 `export_ready` 并写计件账本；不通过 → `review_failed` 生成返工/纠错记录并走 §5.7 返工流程，不改写原始标注、不写计件账本 | v2.4 新增；v2.7 调整：取消独立审核员，审核抽检归管理员（经超管开启 `can_review`）或超管（可直接处理/绕过普通管理员）；抽样批次、结果、意见全部留痕；出处 ON-29、ON-34、PE-22 |
| 管理员（v2.7 调整） | role = `admin` | **普通管理员**；可执行用户/集群/标签任务/教学/模型管理、计数、导出等管理；审核抽检、返工、≥3 标签分歧初审需超管开启 `can_review`；参与投票需 `can_vote`；查看抄送需 `can_view_cc`；三项权限由超管逐项开关 | v2.7 起取消 reviewer；角色定义见 §2.1；权限见 §2.2 |
| 标注池 / 离池 | `in_pool` / `counting` / `aggregating` / `pending_review` / `export_ready` / `review_failed` | 分段审核计数状态机：`in_pool`（计数未满、可领可推）→ `counting`（有人提交、计数中）→ `aggregating`（计数满、聚合中）→ `pending_review`（待抽检）→ `export_ready`（抽检通过，待导出）/ `review_failed`（抽检不通过，走返工后重入流程） | 「离池」指计数满后自动离开标注池：不再出现在可领取入口、不再进入自动推送候选；出处 §5.12 计数器与离池流程、§6.2 分段审核计数、ON-17/ON-28 |
| 完成封存 | sealed / `cluster_seal`（集群状态 `sealed`） | 聚合与决策完成后对集群加完成封存锁，保护已确定结果；封存后不可被普通租约续租、自动推送或推理结果覆盖，仅管理员可通过返工流程解封（解封需审计） | 旧口径 v2.1 用于阻止多人标注，v2.2 起作用时点后移至聚合与决策完成之后；出处 §1.4、ON-18、§5.6、§6.2、PE-09 |
| 自动推送（v2.6 重写） | auto_push / `auto_push_rule`、`cluster_push_queue`、`preload_queue` | 当前集群释放 / 提交 / 过期后，系统**优先从优先预加载池**推送「标注中注销集群」，再从普通池按 `push_seq` 升序推送；每位用户最多 1 个 active 集群；推送直接原子创建**集群级独占写锁**，无需待确认；候选筛选：优先池集群 → 普通池中 `in_pool`、无活跃锁、至少一个分段计数未满 | v2.6 重写（替代 v2.5 的非独占 assignment + 待确认推送）；出处 ON-17、§5.6 |
| 集群返工 | rework / `rework_order`、`rework_segment` | 对已提交 / 已封存集群发起返工：先快照（`annotation_snapshot`），再返工生成新标注版本（记录 `from_annotation_version` / `to_annotation_version` / `rework_id`）；计数通过 `count_adjustment` 冲正，不重复计工资，不物理删除历史 | 出处 ON-19、§5.7、§7.6、CR-10 |
| 待训练池（v2.7 新增术语） | `export_ready` / `training_pool_credit` | 分段完成 5 人提交、聚合及必要审核/分歧决策后的可训练状态（`export_ready`）；**进入该状态的同一事务**为该段 5 位贡献者各写 1 条 `annotation_count_ledger`（`event_type='training_pool_credit'`、`effective_count=1`，每人每段唯一）；审核不通过/返工不入池、不计件 | v2.7 新增；出处 ON-29、ON-34、§5.13 |
| 计数账本 | annotation_count_ledger / `annotation_count_ledger` | **追加式计件明细账**，只在进入待训练池时写入 `training_pool_credit`（每个贡献者每段 1 条，`effective_count=1`）；用户计件数量 = `SUM(effective_count)`；无效/返工/管理员调整只追加 `count_adjustment` 或冲正，不覆盖历史 | v2.7 调整：提交时不再写账本；`annotation_count`（0–5）仅提交人数/离池用；出处 ON-34、§5.13、§7.4、RK-04 |
| 薪资结算订单（v2.6 搁置） | payroll_order / `payroll_order`、`payroll_order_item` | **薪资结算暂搁置**；当前按计件（计数器）口径，仅提供进入待训练池后的计件数量统计；**不建薪资金额表**，后续若做金额结算另行 ADR | v2.6 搁置；v2.7 计件口径；出处 ON-22、§5.9 |
| 离职状态机 | `active` → `frozen` → `resigned`（`user.status`）；**不复职、不匿名化** | 账号离职处理的状态单维流转：`frozen`（立即封禁不可登录、**回收集群锁**、归档草稿、标注中集群进优先预加载池）→ **数据保留 7 天** → `resigned`（永久注销，权限清零）；**不复职**；业务数据（标注、计数账本、审计）永久保留；`role` 保持原值，权限按 `status` 拦截 | v2.6 简化；移除复职、匿名化、legal hold、观察期；`disabled` / `locked` 为独立管理动作状态；注销不删除业务历史，`username` 与 `user_id` 不跨人复用；出处 §5.11、§6.2、§7.1、PE-17~PE-20 |
| 训练真值导出 | labels_txt / `win_XXXXXX.txt` | 唯一训练导出真值结构，字段含 `win_id`、`video_name`、`row_start`、`row_end`、`t_start`、`t_end`、`quality`、`n_rows`、`mode`、`split`、`split_sec`、`left`、`right`、`whole`、`window_label`、`has_label` 等；训练脚本零改动读取；人工标注与聚合结果分文件或分字段导出，不混排 | v2.4 恢复兼容；出处 ON-30、§11 验收口径 |
| 标签 schema 版本 | label_schema_version / `label_schema_version`（实体字段多作 `schema_version`） | 标签集合的版本标识；标注记录、教学材料、推理结果、模型注册表均绑定，保证训练真值不静默漂移、历史结果可复现 | 出处 ON-07/ON-10、CR-03、RK-09、§7.5 |
| 模型版本 | model_version / `model_version` | 模型注册表中模型文件版本，与 `label_schema_version`、`framework_version` 绑定；每条推理结果与模型采纳的标注均记录，模型更换时标签集合与推理框架随之变化 | 出处 ON-10、§7.5 `model_registry`、RK-09 |
| 推理结果 | inference_result / `prediction`（`predicted_label_payload_json` + `confidence`） | 独立 Python 推理模块批量推理产生的预标参考结果，绑定 `model_id` / `model_version` / `label_schema_version`；独立存储，与人工标注分区，不得静默覆盖人工标注真值 | 推理服务账号仅写推理结果表（PE-03）；出处 M9/M10、ON-08/ON-09、§5.4、RK-08 |
| 数据锁体系（v2.6） | `cluster_lock`（集群级独占写锁）/ `lock`（长业务锁）/ PostgreSQL `SELECT ... FOR UPDATE`（提交短事务行锁） | 三层锁分工：① **集群级独占写锁**（v2.6 新设计）：同一时间一个集群仅一个标注员能持锁（`status = held`），租约 10 分钟，到期自动释放；用户注销/离职时锁立即释放，标注中集群进优先预加载池；② **长业务锁**：仅用于结果封存、状态流转等串行化环节；③ **提交短事务行锁**：仅在毫秒级 PostgreSQL 事务内锁定 segment 计数/状态行。**播放、编辑与自动保存期间不持有长锁**；分段提交仍用短事务行锁保证计数原子性；**v2.6 废弃 claim 机制** | v2.6 重写（替代 v2.5 的 claim 并行设计）；出处 ON-12、ON-31/32、§5.12、§6.2、§7.3 |
| 分级决策升级链（v2.6 重写，v2.7 调角色） | decision_escalation / ≥3 种标签结果 | 触发条件：**同一分段 5 人提交中 ≥3 种不同标签结果** → 交管理员初审（需 `can_review`；超管可直接处理/绕过）；判定升级 → 随机抽 **3 名有投票权限的管理员互盲投票**（`can_vote` 由超管赋权）；**3 人结果全不一致**才升级超级管理员终审；24 小时超时按弃权处理 | v2.6 重写；v2.7 取消 reviewer；状态 `pending_admin_review`；出处 ON-24、§5.8 |

## 2027-01-02 当前实现术语（ADR-0021~0025）

| 术语 | 英文 / 字段名 | 当前定义 |
|---|---|---|
| 五人标注 / 五票 | `labeler_1..5`、`labeler_N_user_id` | 每个姿态窗口最多五个**不同账号**各占一列各投一票；任何 `can_label` 账号均可标注；首次占空列计入 `salary_counter`，同账号改标签不重复计数；满五票后不能再改。 |
| 最高众数 | mode | 五票中某个标签出现的最高次数。满五票且最高众数 ≥3 → 多数定稿，最终标签即该多数标签；≤2 → 触发抄送。平票或无多数不会自动定稿。 |
| 抄送 | `annotation_result.is_confuse`、`confuse_at` | 满五票且最高众数 ≤2 时由第 5 票写入 `is_confuse=true` 并进入管理员待处理队列；已处理通过管理员终判行是否存在推导，不改写该旗标。 |
| 管理员终判 | `admin_annotation_result`、`adminAnnotation` | 具备 `canHandleConfuse` 的账号对已抄送案件提交的独立最终标签；写入共享表（`label_type=0` 姿态，`1` 音频预留，默认 0；`source_id` 为来源窗口/区间 ID 的字符串形式）。不改五票、不写第六列、不计件、不是第六票；同一来源同一类型唯一，当前无改判接口。 |
| `canHandleConfuse` | `role.can_handle_confuse` / `permissions.canHandleConfuse` | 一级权限，控制抄送处理页 `/app/review` 与 `/api/admin/annotations`；迁移后普通管理员/超管默认开、标注员默认关，超管自身固定开且可通过权限页开关 admin/annotator。音频未来共用该权限。 |
| 查看他人结果 | `role.can_view_others_results` / `permissions.canViewOthersResults` | 一级可配置权限（ADR-0025）：开启时姿态页 `otherAnnotations` 返回其他槽位的标签和标注人显示名；普通管理员默认开、标注员默认关、超管固定开。只影响查看，不授予改票/终判；关闭时仍可看到占用数、票数状态、最终标签与本人结果。 |
| 满票冻结与乐观更新时间 | `labeler_N_at`、`labeler_N_updated_at`、`expectedUpdatedAt` | 满五票后改标签返回 409 `WINDOW_FROZEN`；同标签重试幂等。未满五时改本人已有标签必须带当前 `labeler_N_updated_at` 作为 `expectedUpdatedAt`，不符返回 409 `ANNOTATION_OUT_OF_DATE`。`labeler_N_at` 是不可变首次完成时间（活动统计口径），`updated_at` 是最近修改时间（仅乐观 token）。 |
| 共享只增审计 | `audit_log` | 单张全库共享审计表，记录标注结果（含已提交标注）与管理员终判的 INSERT/UPDATE/DELETE 前后值（`entity_type`、`entity_id`、`action`、`old_row`、`new_row`、`actor_user_id`、`db_user`、`changed_at`）。数据库触发器在请求事务内写 actor；应用无改删接口，触发器阻止 UPDATE/DELETE/TRUNCATE；数据库 owner/超级用户仍可绕过。应用/代理日志与备份不是这张审计表。 |
| 单实例锁 | `db/instanceLock.ts` | `server.ts` 在监听前用独立 PostgreSQL 连接获取 session advisory lock；仅一个 API 实例可运行，第二个实例拒绝启动，连接丢失退出。计划创建/确认/取消等在本进程内另用生命周期互斥。不代表多实例高可用。 |
| 逐窗 staging / 执行清单 | `execution-manifest.json`、staging 进度标记、`RECOVERY_PENDING` | CSV 切分按窗口把 txt/clips/posters 写入输出根外的 staging 并记录三份哈希；重启可续切/续发布。最终文件以同卷硬链接发布并逐文件校验后，才用一个数据库事务写 `data_video`/`data_pose`；DB 全有/全无/部分或不明按三态对账，部分或不明或清单损坏时保留现场并阻塞，不猜删。 |
| AI 问答浮窗 | `AssistantWidget.vue`、`POST /api/assistant/ask` | 内部页 `/app` 右下角的全局单轮问答入口；仅 active 登录可用、每用户每分钟 10 次、20 秒超时；服务端调用外部 OpenAI 兼容模型（当前配置默认 DeepSeek `deepseek-flash`，密钥仅本地环境变量）。关闭即清空，不保存历史、不写业务数据、不返回引用/来源。**没有知识库、向量库、Markdown 入库或 RAG**；未配置密钥返回 503。 |
| RAG（仍未实现） | Milvus / PostgreSQL 真值 | 计划中的受管知识条目、检索、出处与拒答能力；本机 Milvus v2.4.0 已只读连通（pymilvus 2.4.15，既有旧演示 collection 未动、未建新 collection/向量），按 RAG v0.2 计划以 PostgreSQL 存知识真值、Milvus 只做 active 版本的可重建向量索引，混合检索带出处；当前仍只有通用模型问答浮窗，不得对外称已具备知识库问答 | ADR-0036、RAG v0.2 |

## 口径冲突说明

本文档仅为术语与字段口径速查。上表为 2027-01-02 当前实现口径，与旧版《PRD_视频标注管理系统_核心功能模块方案_v2.7》中多人标注/审核/计件/集群等旧术语冲突时，以当前 ADR-0008、ADR-0021~0036、音频 PRD v0.3 与 [数据模型对齐.md](数据模型对齐.md) 为准；旧术语保留在上表作历史参考。2026-12-20 用户决定（三角色、入待训练池才计件、计件=计数器）见 ADR-0007。

