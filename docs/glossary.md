# 术语表（Glossary）

> **2026-12-22 当前阶段说明**：数据模型已按用户审阅重置为五表最小核心（见 [数据模型对齐.md](数据模型对齐.md) 与 [ADR-0008](adr/ADR-0008-首期五表最小核心模型.md)）。下文关于分段/集群/5 人计数器/审核抽检/计件账本/离职状态机等术语为旧业务参考；与当前五表核心冲突的旧口径暂不适用于当前阶段，后续 PRD 升版时统一。

> 主术语旧口径以《PRD_视频标注管理系统_核心功能模块方案_v2.7》（`docs/PRD/`）为旧业务需求参考，本表是面向工程实现的速查口径，不替代 PRD 或当前五表模型；2026-12-22 起当前数据模型与阶段口径以 ADR-0008 + [数据模型对齐.md](数据模型对齐.md) 为准。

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

## 口径冲突说明

本文档仅为术语与字段口径速查。任何术语定义、参数默认值或状态机命名与《PRD_视频标注管理系统_核心功能模块方案_v2.7》不一致时，**一律以 PRD v2.7 为准**；M0 需求冻结（2026-12-17）的参数仍有效，2026-12-20 用户决定（三角色、入待训练池才计件、计件=计数器）见 ADR-0007。
