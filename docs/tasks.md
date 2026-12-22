# 2–3 周实施任务流（审核版）

> 版本：v2 审核稿 · 2026-12-18（2026-12-20 按用户决定对齐 PRD v2.7 / ADR-0007）  
> 状态：**旧排期文档（2026-12-18 接收；2026-12-22 数据模型已重置，见文首重置说明）**。T03b-1 旧 6 表与 T03b-2/T03b-3 表清单不再作为当前实施依据；当前进度以 [数据模型对齐.md](数据模型对齐.md)、[ADR-0008](adr/ADR-0008-首期五表最小核心模型.md) 与 [交接文档.md](交接文档.md) 为准。
> 产品唯一真值：[PRD v2.7](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（下称 PRD）；术语速查见 [glossary.md](glossary.md)；架构约束见 [ADR](adr/README.md)、[ADR-0007](adr/ADR-0007-三角色与计件账本口径.md) 与 [AGENTS.md](../AGENTS.md)。  
> 说明：本稿替代 2026-12-18 上午的初版 `docs/tasks.md`。初版备份在 `C:\Users\Administrator\.dsh\backups\nine-axis-label-tasks.md.before-review-20261218-164525.bak`。  
> 估时口径：**1 天 = 1 个专注开发日**（含自测与必要文档），AI 辅助、单人顺序推进的**偏紧估算**；不含等待答复、评审和返工缓冲。

> **Git 协作约定（2026-12-18 用户指示）**：所有 git 指令（含 `status` / `log` / `diff` 等只读命令）由用户操控；AI 不执行任何 git 命令，只产出文件变更和建议提交信息，由用户审核后自行 commit/push。

> **2026-12-18 晚修订（用户指示：框架先行）**：先搭框架，不拉 Docker、不先装数据库；T02 提前并与 T01 文档同批完成（T02 = T01 + T02 的脚手架交付）；T03 改为本机 PostgreSQL 16 + Prisma（不用 Docker）；Q9 已按此更新。Docker 仅保留为后期部署/验收选项。

> **审核结论（2026-12-18）**：用户回复「全部接收」——接受 P0/P1 范围与 §6 Q1–Q12 的建议默认值；后续按本稿执行，未写业务代码前先完成 T01。

> **2026-12-20 用户决定（已落地，见 ADR-0007 / PRD v2.7）**：① 在线人员角色只有三种——标注员、管理员、超管（取消独立审核员）；超管全权、可绕过普通管理员，管理员审核/投票/抄送权限由超管逐项开关；② 薪资按计件=计数器口径；`annotation_count_ledger` 改为进入待训练池（`export_ready`）时同事务写入该段 5 位贡献者各 1 条，提交时只增 `annotation_count`，不写计件账本；不建金额薪资表；③ 每一步先说明并等用户确认后动手（AGENTS §3 第 10 条）。

> **2026-12-22 数据模型重置（用户逐轮审阅）**：旧 6 张账号表与旧 T03b-2/T03b-3 表清单作废；当前只保留五张核心表 `role` / `user` / `data` / `annotation_result` / `salary_counter`，一人标注即完成，普通管理员仅看标注员进度，超管全权限，薪资仅纯计数（无金额/良率）。本轮已落地新 baseline migration 与 9 项约束测试。**本文件 T03–T23 中有关旧表清单、5 人计数器、审核抽检、计件账本、集群锁、离职/审计等旧设计与排期，均暂不适用于当前阶段；后续业务恢复时由用户重新审阅并升版 PRD/tasks。** 现以 [数据模型对齐.md](数据模型对齐.md) + [ADR-0008](adr/ADR-0008-首期五表最小核心模型.md) 为准。

---

## 0. 先看结论（给审核人）

- 2026-12-18 晚：T01/T02 框架脚手架已完成；2026-12-20：T03a 数据库连接 + Step 1 规则/三角色/计件口径对齐已完成；T03 起进入本地 PostgreSQL + Prisma 数据模型（T03b 待用户确认）。Git 提交/推送由用户执行。
- **推荐 3 周做 P0 核心闭环**：`T01–T18`，合计约 **14.5 净人天**，外加 0.5 天机动。**2 周可演示到 `T12`**（约 10 个净人天，无缓冲）。
- **3 周内必须保住**：M1/M2 轻量离线导入与集群校验、M3 鉴权、M4 集群锁、M5 工具台、M6 自动保存、M7 计数账本、M11 个人统计、M12 最小管理端、M13 媒体、M14 基础审计、M15 推送/封存、M17 聚合/分级决策/审核抽检、M20 离职注销、ON-30 训练导出。
- **第 4 周起（P1）**：M16 完整返工闭环、M15 推送体验完善、M9/M10 推理与一键采纳、M18 咨询助手、M2 可视化划分/重划保护/长视频重切、M14 可观测性完善。
- **搁置/最后**：M19 薪资结算订单（PRD v2.6 已搁置，不建表不实现）；备份（PRD 最后考虑，本期不做）；对象存储、多模型、ICP 等上线前另议。
- **开工前最需要你拍板的**：① 三周范围是否接受（Q1）；② 任务/标签 `payload` 与 `confidence` 从哪来（Q2）；③ ≥3 种标签与决策投票的终局规则（Q3）；④ 10% 抽检怎么抽、未抽中怎么办（Q4）；⑤ 有效数量口径（Q5）；⑥ 环境用 Docker 还是原生兜底（Q9）。其余问题见 §6。

---

## 1. 一页读懂项目

### 1.1 是什么

把单机 PySide6 滑窗标注工具重构为可上线的 Web 标注管理系统：面向 ≤10 名临时标注员工，围绕 **2 秒分段** 做犬只行为标注；核心变化是「多人独立标注 + 计数器满 5 离池 + 审核抽检 + training labels 导出」，并用 **集群级数据库独占写锁** 保护同一集群不被多人同时操作。

两条主线：

1. **离线**：M1 切分/登记 2 秒分段并写 `auto_tag_seq` → M2 按「同 `dog_id`、同 `source_video_id`、时间连续」人工划分 ≤20 段小集群 → 导出带 checksum → 幂等导入在线库。
2. **在线**：邀请制登录 → 领集群/自动推送 → 集群锁（10 分钟租约）→ 2 秒分段播放与打标 → 自动保存草稿 → 提交（每段最多 5 个不同用户）→ 满 5 聚合 → 分歧升级 → 审核抽检 → 封存 → `labels_txt` 导出；并覆盖返工、推理、教学、个人统计、管理端、离职注销、审计。

### 1.2 一条主链（先把这段跑通，其他模块围绕它长出来）

1. **登录**：管理员开户（无公开注册）→ 首次登录强制改密 → 单会话（新登录挤掉旧会话，旧数据保留）→ 仅 `active` 可业务写入。
2. **领锁**：标注员领取/被推送一个集群 → 原子创建**集群级独占写锁**（同一集群同一时刻只有一个 `held`）；租约 10 分钟，可续租，过期自动回收；每人最多 1 个 active 集群。
3. **标注**：工具台播放 2 秒分段，标签来自任务配置；上一段/下一段严格按 `order_in_cluster`；本地草稿队列按 N/T/切换/提交/租约到期批量保存；自动保存不计数。
4. **提交**：短事务内：幂等查重 → 复核用户 active 且持有集群锁 → `segment` 行 `SELECT ... FOR UPDATE` → 复核 `annotation_count < 5` → 插入唯一贡献 `(segment_id, user_id)` → 计数 +1（仅提交人数）→ 写审计 → 满 5 时置 `aggregating` 并写唯一聚合任务 → 全部成功才提交。**提交时不写计件账本**。
5. **聚合/决策**：Worker 按冻结策略 `max_confidence` 聚合；同一分段 5 人提交出现 **≥3 种不同标签结果** → 交管理员初审（需 `can_review`；超管可直接处理或绕过普通管理员）→ 判定需升级 → 随机 3 名有投票权限的管理员互盲投票（24h 超时弃权）；**3 人结果全不一致才升级超级管理员终审**；决议结果落库、封存。
6. **审核/导出**：聚合后按冻结 `review_sample_rate = 10%` 抽检；抽中通过 / 未抽中免审 → **进入待训练池（`export_ready`）并同事务写入该段 5 位贡献者的计件账本**；不通过 → `review_failed` + 返工/纠错（不写账）；只导出 `export_ready` 分段，格式兼容旧 `labels_txt` / `win_XXXXXX.txt`，人工原始与聚合结果分开。
7. **离线生命周期**：离职：管理员发起 → 超管审批 → 冻结（立即撤销会话、回收集群锁、未完成集群进优先预加载池、未提交草稿归档）→ 7 天 → `resigned`；**不复职**。

### 1.3 角色（PRD §2）

| 角色 | 一句话 |
|---|---|
| 标注员 `annotator` | 登录、领集群/接推送、标注、提交、看本人统计、使用教学/咨询（咨询 P1） |
| 普通管理员 `admin` | 用户/集群/标签任务/教学/模型管理、强制释放锁、计数、导出；经超管开启 `can_review` 后可执行 10% 抽检/返工/≥3 标签分歧初审；`can_vote`/`can_view_cc` 由超管逐项赋权 |
| 超级管理员 `super_admin` | 全部管理能力 + 创建管理员、配置管理员权限（`can_review`/`can_vote`/`can_view_cc`）、可直接处理或绕过普通管理员执行审核抽检、终审、审批离职、看全部角色操作日志（7 天）、一键采纳总开关 |
| 离职人员 | 非独立 role，是 `status=resigned` 的历史归属只读态；不可登录；`role` 保持原值 |
| 离线任务账号 / 推理服务账号 | 系统服务身份；推理只写推理结果表，不得改人工标注/计数/锁 |

> **实现约定（2026-12-20 用户决定，见 ADR-0007 / PRD v2.7）**：在线人员角色**只有三种**——`annotator / admin / super_admin`；取消独立审核员 `reviewer`。普通管理员由超管逐项开关权限，超管全权且可绕过普通管理员。

### 1.4 不可违背的硬约束（验收底线）

- **集群锁**：同一集群同一时刻只有一个 `held` 集群锁；不同用户只能**串行接力**；`annotation_count` 满 5 前若锁释放/过期，集群回池；用户冻结立即释放，未完成集群进**优先预加载池**（先于普通池 `push_seq` 推送）。
- **计数器与账本**：`0 ≤ segment.annotation_count ≤ 5`；仅「已接受提交」按 `(segment_id, user_id)` 去重计数（只增提交人数，不写计件账本）；贡献、计数、审计、聚合任务在**同一提交事务**；**计件账本 `annotation_count_ledger` 只在分段进入待训练池（`export_ready`）时同事务写入 5 条**（每人每段 1 条，唯一防重），用户总数由账本求和派生；草稿、重复提交、失败/回滚均不计数/不计件；重复触发聚合不得重复。
- **成果保护**：原始标注按人独立留存，任何人不得覆盖/静默合并/物理删除；聚合结果是显式计算、单独存储、可复算；封存发生在聚合与决策完成后，封存后拒绝写入/推送/重连续写/推理覆盖；返工先快照、生成新版本、通过 `count_adjustment` 调整账本而非改历史。
- **审核/决策**：抽检 10%（冻结）；未抽中按规则直接进入待训练池并计件；抽中需管理员（`can_review`）或超管审核通过才入池计件；审核不通过走返工且不改写原始标注、不计件；≥3 种标签 → 管理员初审（超管可绕过）→ 3 管理员互盲投票；24h 未投按弃权；仅 3 人全不一致才升级超管；`resolved` 前不得封存/导出。
- **账号/审计**：仅 `active` 可登录、领锁、提交；单会话；不复职；离职冻结后 7 天自动注销；业务数据与审计永久保留（操作日志明细仅超管看最近 7 天）；`username`/`user_id` 永久不复用。
- **工程**：主链路 TypeScript；Python 只在 `services/inference`；PostgreSQL 是唯一真值库；媒体本地磁盘直出 + Range 206；不引入 Kafka 等多余中间件；不做自动备份（最后考虑）；薪资订单搁置。

---

## 2. 范围取舍：M1–M20 分别放在哪

> 原则：**3 周保「保护他人成果」主链路正确性（锁、计数、幂等、聚合、审核、导出）与管理最小可信版本；体验型/外接型整体后置，不每个模块做一半。** 这是对 PRD 全量范围的裁剪建议，需你审核（Q1）。

| 模块 | 本期（3 周 P0）做到什么 | 任务卡 | 取舍/说明 |
|---|---|---|---|
| M1 离线视频切分与序号写入 | 当前最小：接管既有 2 秒切片入库 + `auto_tag_seq` + `media_status` + 统计校验 | T05 | 11/05、11/21 原始长视频不可达（E: 盘 junction 失效），只复用已有切片；12/01 长视频重切列 P1 |
| M2 集群划分与导出 | 自动起草 + **可编辑划分计划文件** + 校验 + checksum 导出 + 幂等导入 + 版本 | T05 | 可视化拆/并 UI、完整 OF-07 重划保护 → P1；本期保守校验「已有成果不静默覆盖」 |
| M3 鉴权与用户管理 | 邀请制、首登强制改密、单会话、登录限流、角色守卫、用户管理 API | T04、T13 | 不做 OAuth/短信/找回密码/refresh token |
| M4 任务/集群锁服务 | 集群独占写锁、10min 租约、续租、过期回收、强制释放、提交短事务行锁 | T06、T07 | 核心正确性，不缩水 |
| M5 标注工具台 | 最小可用：2 秒播放、标签选择、集群内上一段/下一段、提交、进度、锁状态 | T08 | 不做旧工具分帧 `left/right`、三层标签复刻、时间轴拖拽（需确认 Q2/Q12） |
| M6 自动保存与草稿队列 | 本地草稿 + N/T/切换/提交/锁到期 flush + 刷新恢复 + 断网重连最小版 | T09 | 不做跨设备/多端合并；N=5、T=30s 建议默认 |
| M7 计数与有效数量统计 | 提交只增 `annotation_count`；**进入待训练池（export_ready）时同事务写 ledger 计件**；个人/全员计件由账本派生 | T07、T10、T11、T13 | 计件=计数器口径（ADR-0007）；模型推理阈值不用于计件；不生成工资订单；M19 搁置 |
| M8 标注教学 | 最小：示例视频 + 标准答案 + 标签说明 + 按任务/schema 切换 | T16 | 管理端在线编辑后置；默认不强制教学后才可领任务 |
| M9 Python 批量推理 | **第 4 周起 P1** | T21 | 现成推理包可复用，但标签集合/输入映射未定；不阻塞核心上线 |
| M10 推理结果展示 / 一键采纳 | **第 4 周起 P1** | T21 | 默认关闭；仅超管总开关；采纳不覆盖人工贡献 |
| M11 个人应用 | 最小：本人已标/已提交/有效/进行中；仅本人可见 | T13 | 工资/结算周期只留占位，不展示 |
| M12 管理端 | 最小：用户/角色/管理员权限、集群总览/强制释放、计数、审核/决策队列、导出、审计入口 | T13、T17 | 模型/标签/教学/知识库后台 UI 后置；标签任务可用 seed/配置 |
| M13 数据与媒体服务 | 本地媒体只读挂载 + nginx/Caddy 静态直出 Range/206 + 短时签名或最小访问控制 | T08 | 不代理媒体字节；不把原长视频当分段播放 |
| M14 审计与监控 | 基础：关键写操作 `audit_log` + 超管专属操作日志（7 天） + 审计查询 | T15 | 指标看板/告警/可观测性完善 → P1 |
| M15 自动推送与封存 | 核心：优先池优先 → 普通池 `push_seq` 升序；每用户 max 1 active；释放/完成/过期触发；聚合/决策后封存 | T06、T10、T11、T17 | `auto_push_rule` 可配置 UI 与体验打磨 → P1；推送口径需确认 Q6 |
| M16 集群返工 | 本期**入口**：`review_failed` → `rework_order` + `annotation_snapshot`；完整返工闭环 P1 | T11；T19 | 不物理删除；P0 不交付重标→新版本→计数调整→重封存全链 |
| M17 多人聚合与分级决策 | 本期：`max_confidence` 聚合、≥3 标签 → 管理员初审（`can_review`；超管可绕过）、管理员升级 → 3 管理员盲投 → 全不一致 → 超管终审；10% 抽检；入待训练池计件 | T10、T11、T17 | 具体终局/弃权/不足 3 人规则见 Q3/Q4 |
| M18 标注咨询助手 | **第 4 周起 P1** | T22 | 简单 RAG、无 Agent；知识库/小模型来源待定 |
| M19 薪资结算订单 | **搁置** | — | 不建表、不做生成/导出；其他模块不得引用工资验收（PRD v2.6 已搁置） |
| M20 账号生命周期与离职注销 | 发起 → 超管审批 → 冻结（会话撤销/锁回收/preload/草稿归档）→ 7 天 → `resigned`；不复职 | T14 | 7 天内手动解冻默认不做（Q8）；不匿名化 |

**明确不做（本期）**：M19、自动备份/恢复演练、对象存储迁移、多模型上传/热更新、多聚合策略、每任务参数配置、Kafka/RabbitMQ、完整返工、M9/M10、M18、M12 的模型/标签/知识库管理 UI、旧工具分帧标注与三层标签复刻。

---

## 3. 三周节奏与排期

### 3.1 三个里程碑

- **W1（D1–D5）「地基 + 数据 + 人 + 锁」**：可登录/首登改密/单会话；真实数据子集入库；20 段/尾集群、校验、导出与幂等导入；两个账号抢同一集群只有一人成功、租约到期可接管。**周末仍无完整标注 UI**，以 API/脚本/DB 证据演示。
- **W2（D6–D10）「能标、能存、能交、能聚合、能审、能导」**：浏览器完成标注；5 人接力 → 聚合 → 10% 抽检 → 通过/不通过 → `labels_txt` 导出。**2 周截断点 = T01–T12（10.0 净人天，无缓冲）**。
- **W3（D11–D15）「能管、能离职、能追溯、能教、决策链闭环、能验收」**：管理端、个人统计、离职全链、操作日志、教学、3 管理员投票链、终验。0.5 天机动用于溢出/彩排/修复。

### 3.2 每日排期（单人 + AI 辅助基线）

| 日 | 周 | 任务卡（净估） | 净估合计 | 当日可验收增量 | 2 周内 |
|---|---|---|---|---:|---|
| D1 | W1 | T01 口径/文档/ADR-0006（0.25）+ T02 框架脚手架（0.75，**不接 DB、不装 Docker**） | 1.0 | `pnpm dev` 起 API+Web；Element Plus 首页显示 `/api/health` 与冻结参数；测试/构建绿 | ✓ |
| D2 | W1 | T03 本地 PostgreSQL 16 + Prisma 数据模型 v1（1.0） | 1.0 | 本机 PG 可连；迁移 up/down/up；核心唯一/CHECK 约束；种子 | ✓ |
| D3 | W1 | T04 M3 鉴权 + 用户管理（1.0） | 1.0 | 邀请制登录、首登改密、单会话、限流、角色守卫、审计 | ✓ |
| D4 | W1 | T05 M1/M2 离线导入 + 集群校验/导出/幂等（1.0） | 1.0 | 12/01 子集 243 窗 → 14 集群；checksum；重复导入幂等 | ✓ |
| D5 | W1 | T06 M4 集群锁/租约/候选/推送基础（1.0） | 1.0 | 并发抢锁只 1 成功、续租、过期回收、强制释放；**W1 演示** | ✓ |
| D6 | W2 | T07 提交事务 + 计数 + 账本 + 幂等（1.0） | 1.0 | 并发/幂等/回滚测试绿；`0≤count≤5` | ✓ |
| D7 | W2 | T08 M5 工作台 + M13 媒体（1.0/1.5） | 1.5 | 登录→任务→工具台→2s 播放/切换/标签/提交/锁倒计时 | ✓ |
| D8 | W2 | T08 余 0.5 + T09 自动保存/恢复 0.5 | 1.0 | 自动保存、刷新恢复、断网冲突提示；**首次浏览器标注** | ✓ |
| D9 | W2 | T10 聚合/分歧/封存 0.5 + T11 审核 0.5 | 1.0 | 聚合可复算、≥3 标签升级件、审核队列、通过/不通过 | ✓ |
| D10 | W2 | T11 余 0.5 + T12 导出 0.5 | 1.0 | `labels_txt` 导出（人工/聚合分开）、`export_record`、旧格式 diff；**W2 演示/2 周截断** | ✓ |
| D11 | W3 | T13 管理端最小 + 个人统计 + 计数看板（1.0） | 1.0 | 用户/权限/集群/强制释放/计数/审核/导出入口；个人统计 | — |
| D12 | W3 | T14 M20 离职全链（1.0） | 1.0 | 发起→审批→冻结副作用→preload→草稿归档；回填时间验 7 天注销 | — |
| D13 | W3 | T15 操作日志/审计/7 天（0.5）+ T16 教学（0.5） | 1.0 | 操作日志权限、审计查询、保留期清理；教学页 | — |
| D14 | W3 | T17 分级决策完整链：3 管理员互盲投票/24h/超管终审（1.0） | 1.0 | 管理员初审升级→抽 3 人→2:1 或全不一致→超管；测试证据 | — |
| D15 | W3 | T18 验收/演示/回归/交接（0.5）+ 0.5 机动 | 1.0 | E2E 回归、验收记录、交接文档；**W3 终验** | — |

> 合计：W1 5.0 + W2 5.0 + W3 4.5 = **14.5 净人天**，加 0.5 天机动 = 15.0。若 W1/W2 延期，先用机动，仍不足则把 W3 的 T16 教学或 T17 投票链明确顺延，**不压缩 T03/T07/T11 的正确性验证**。  
> Docker、数据库安装时间未计入；T03 前需在本机安装 PostgreSQL 16（不用 Docker，见 Q9）。

### 3.3 每周演示脚本

- **W1（D5）**：① `migrate up/down/up` + `GET /health`；② 导入 12/01 子集并重复导入验证幂等；③ 初始密码登录 → 强制改密 → 同账号二次登录使旧会话失效；④ 两账号并发抢同一集群只有一人成功、另一个 `CLUSTER_BUSY`；⑤ 回填租约过期 → worker 回收 → 另一人领取；⑥ 强制释放写审计。**说明：浏览器标注 UI 在 W2。**
- **W2（D10，2 周截断的完整演示）**：① 标注员 A 登录→领锁→工具台播放/切换/选标签/提交→进度 1/20；刷新后草稿恢复；**提交后检查 ledger 仍为 0（只增 annotation_count）**；② A 释放（或过期）→ B 接力，看到同段已有计数 1/5，B 不能重复提交同一段；③ 用 `seed-demo` 走真实提交 API 预置 5 人×20 段→worker 聚合→2 段被 10% 抽中、其余 `export_ready`（进入待训练池并写 ledger）；预置 ≥3 种标签段→管理员审核队列；④ 有 `can_review` 的管理员通过 1 条、不通过 1 条（`review_failed` + `rework_order` + 快照，原标注仍在），≥3 标签段处置/升级；通过后待训练池 ledger 增加该段 5 条；⑤ 导出 `export_ready` 的 `labels_txt`（聚合/人工分开）+ `export_record` + checksum，对照旧格式样例；⑥ 个人/全员计件数 = ledger 求和一致。
- **W3（D15）**：① 管理端新建/禁用/重置用户、看集群锁与进度、强制释放；② 离职：发起→审批→持锁用户立即失效、锁进 preload、草稿归档、其他用户优先领到；回填 8 天 → `resigned`；历史可查、不复职；③ 超管看操作日志、普通管理员看不到明细；④ 教学页随任务/schema 切换；⑤ 升级案例：管理员初审升级 → 3 管理员盲投 → 2:1 直接定论 / 3 票全不同 → 超管终审；⑥ 全量 PRD §11 验收记录：通过/部分/延后。

---

## 4. 任务卡（P0，T01–T18）

> 每张卡含：估时、前置、做什么/交付物、验收。`映射` 中的 PRD 代码（ON/OF/PE/CR、M 编号）指向 **PRD v2.7** 对应章节（2026-12-20 角色与计件账本时点已按用户决定修订，见 ADR-0007）。  
> 通用要求：任何写操作记审计；SQL 迁移必须有 down；时间 UTC；媒体/数据库/导出目录在仓库外（`DATA_ROOT`/`MEDIA_ROOT`/`EXPORT_ROOT`）；不修改 `D:\Program Files\night_imu`；**每个源码模块文件顶部必须有「模块注释」（AGENTS §3 第 9 条、[模块注释规范](guides/模块注释规范.md)）**。

### W1 — 地基 + 离线数据 + 鉴权 + 锁

#### T01 · 口径定稿、文档纠偏与 ADR-0006（与 T02 同批） — 0.25 天 · D1
- **映射**：AGENTS 文档纪律；CR-03；ADR 规则。
- **前置**：用户审核本任务流。
- **交付**：① 记录用户对 §6（Q1–Q12）的答复与「框架先行」修订；② 新增 **ADR-0006**，记录 v2.6 对旧 ADR 冲突条款（备份、旧分级链、参数待确认、审核员角色等）的取代，并记录首期技术栈（Vue 3 + Element Plus / Fastify + Zod / 本地 PostgreSQL + Prisma）与「第一步只搭框架、不先上 Docker」；旧 ADR 正文不直接改，只在索引注明由 ADR-0006 补充；③ 按用户指示新增 **开发过程可见** 规则（AGENTS §3 第 8 条）与 `docs/开发过程记录.md`；④ 更新各级 README/任务流顺序。**（2026-12-20 补充：ADR-0006 中审核员相关条款由 ADR-0007 取代：三角色，无 reviewer。）**
- **验收**：决策记录与审核结论入库；ADR-0006 已接受并加入索引；AGENTS §3 第 7、8 条生效；README 无 v2.5 死链。

#### T02 · 框架脚手架：pnpm workspace + Fastify API + Vue3/Element Plus — 0.75 天 · D1（**先行，不接 DB、不装 Docker**）
- **映射**：ADR-0001/0004；PRD §1.2；CR-03；初版 `T0-02/T0-03/T1-08`。
- **前置**：T01。
- **交付**：pnpm workspace（根配置 + `tsconfig.base.json` + `packages/shared` + `apps/web` + `apps/api` + `apps/worker` 骨架）；`@nine-axis-label/shared` 导出 6 个冻结常量（`5 / 0.1 / max_confidence / 20 / 10min / 7d`）与**三角色枚举**（v2.7 修订：`annotator / admin / super_admin`）；`apps/api`（Fastify 5 + TS + Zod）：`GET /api/health`、`GET /api/meta`（无 DB 依赖）、Vitest 路由测试、`.env.example`；`apps/web`（Vue 3 + Vite + TS + Element Plus + Vue Router + Pinia + Axios）：Element Plus 首页展示后端状态与 6 个冻结参数，Vite 代理 `/api` → `127.0.0.1:3000`；`apps/worker` 仅占位骨架；根 `README.md`；`docs/开发过程记录.md` 记录本轮流水。
- **验收**：`pnpm install`；`pnpm dev` 同时起 API 3000 / Web 5173；浏览器首页显示 `status=ok` 与冻结参数，「重新检测」可刷新；`pnpm test`、`pnpm typecheck`、`pnpm build` 通过；无数据库/Docker/Redis/nginx/密钥；**不运行 git**（由用户提交）。截图存档于仓库外。

#### T03 · 数据模型 v1（本机 PostgreSQL 16 + Prisma；不用 Docker） — 1.0 天 · D2
> **进度（2026-12-20）**：T03a 数据库连接已完成；**T03b-1 账号/权限表已完成**——新增 `user`、`auth_session`、`admin_permission`、`offboard_record`、`draft_archive`、`audit_log` 6 张表 + migration + `down.sql` + 约束测试，6 表均为 0 行、无 seed；尚未建离线/集群/标注/计件表。下一步 T03b-2 待用户确认；口径按 **PRD v2.7 / ADR-0007**。
- **映射**：PRD v2.7 §6.2、§7.1–7.7；ON-28/31/32/34；PE-24；CR-01/03/12；初版 `T1-01`。
- **前置**：T02。
- **交付**：先与用户确认本机 PostgreSQL 16 安装方式（官方安装器 / winget / choco，**不用 Docker**）并配置 `DATABASE_URL`；再建 Prisma schema + 迁移覆盖本期实体：`user`（**三角色：annotator/admin/super_admin，无 reviewer**）、`auth_session`、`admin_permission`（含 `can_review`、`can_vote`、`can_view_cc`）、`offboard_record`、`draft_archive`、`dataset`、`source_video`、`segment`、`cluster`、`cluster_segment`、`cluster_lock`、`preload_queue`、`annotation`、`autosave_batch`、`annotation_contribution`、`annotation_count_ledger`、`count_adjustment`、`aggregation_job`、`aggregation_result`、`decision_escalation`、`decision_vote`、`review_record`、`rework_order`、`rework_segment`、`annotation_snapshot`、`cluster_seal`、`cluster_push_queue`（最小）、`export_record`、`audit_log`，以及补 PRD 缺口的 `task_config` / `label_schema`（见 Q2）。
- **关键约束**：`cluster_lock` 使用 `UNIQUE(cluster_id) WHERE status='held'` 部分唯一索引；`annotation_contribution` 的 `(segment_id,user_id)` 唯一 + `idempotency_key` 唯一；`(cluster_id, order_in_cluster)`、`(cluster_id, segment_id)` 唯一；`(segment_id, aggregation_version)` 唯一；`CHECK (annotation_count BETWEEN 0 AND 5)`；**`annotation_count_ledger` 的 `training_pool_credit` 每人每段唯一（部分唯一索引），且只在入池事务写入**；`review_record.reviewed_by_user_id`；`timestamptz`；业务历史禁级联删除；`audit_log`、计件账本追加式。
- **实现约定（可审核调整）**：优先池以 `preload_queue` 表为唯一真相，`cluster_lock.status` 只保留 `held/released/expired/force_released` 等，不再把 `preload_pool` 同时塞进锁状态；封存时点按「聚合与决策完成后」。
- **验收**：空库 up→down→up；SQL 直接验证重复/并发插入被唯一约束拒绝；种子：`super_admin`、演示 `task_config`/`label_schema`、演示账号（脚本生成）；不建 `payroll_order` 等搁置表。

#### T04 · M3 邀请制鉴权、会话与用户管理 API — 1.0 天 · D3
- **映射**：M3；ON-01/02/33；PE-01/05/07/18/20；CR-07；初版 `T1-03`（去掉 refresh token）。
- **前置**：T03。
- **交付**：登录/登出；初始密码一次性 + 首登强制改密；**单会话**（新登录撤销旧 session，旧数据不销毁）；失败限流（5 次 / 15 分钟，通用错误提示）；服务端 session + token hash + HttpOnly/SameSite Cookie（本地 HTTP 的 `Secure` 例外只写进开发配置，不改正式要求 HTTPS）；角色守卫（`annotator / admin / super_admin`）；用户管理 API：创建（admin 可建 annotator；super_admin 可建 admin/annotator）、一次性重置密码、禁用/启用；`admin_permission` 由超管逐项开关 `can_review` / `can_vote` / `can_view_cc`，超管全权；登录成功/失败、改密、重置、禁用、权限变更写 `audit_log`；无注册路由。
- **验收**：首登未改密不能进业务；同账号第二次登录让第一次 token 失效（旧 token 401）；5 次失败锁定；frozen/resigned/disabled 不能登录/领取/提交；越权 403 且记审计；测试覆盖。**不做**：refresh token、找回密码、邮件邀请、第三方登录。

#### T05 · M1/M2 离线导入、集群划分校验、导出与幂等入库 — 1.0 天 · D4
- **映射**：M1、M2；OF-01~OF-08；PRD §5.1；初版 `T2-01/T2-02`。
- **前置**：T03（可与 T04 并行）。
- **数据依据（已只读核实）**：旧 `night_imu/assets/raw/annot/20261201_test` 有 1,159 窗 / 16 个视频、步长 2 秒不重叠、全部未标注（占位 txt），适合做演示；建议首期子集 `0055`(42)+`0059`(64)+`0062`(137)=**243 窗 → 11 个满 20 集群 + 3 个尾集群（尾 2/4/17）**。`20261105_103008`（2,165 窗 / 11 视频 / 1,556 个旧 labels_txt）与 `20261121_095543`（2,889 窗 / 5 视频 / 1,191 个旧 labels_txt）仅作只读 golden；其原始长视频因 E: 盘 junction 不可达，不重切。
- **交付**：`scripts/offline/`：只读读取 `windows_index.csv` + 切片目录（可选旧 `labels_txt`）→ 生成 `dataset/source_video/segment` 导入清单（`auto_tag_seq`、`start_ms/end_ms`、`media_path`、`media_status`、quality、row_start/row_end、`legacy_win_id`）；`--videos/--limit` 选子集；缺失/异常媒体标记 `media_status` 且不进入候选；媒体**拷贝或硬链**到 `DATA_ROOT/media/...`（绝不改源）；`dog_id` 由导入映射表给出（演示建议 `taidi-demo`）；`source_video_id` 稳定 slug；`auto_tag_seq` 建议=源视频内 0-based 顺序（Q7）。
- **M2**：同 dog 同 source 连续、每 20 段、尾不补、`push_seq`、`order_in_cluster`、`division_version`；**本期人工划分 = 自动起草可编辑的划分计划 CSV/JSON → 管理员改边界 → validate → import**（不做可视化拆并 UI，Q7）；校验跨 dog/跨 source/断档/乱序/尾段不在末尾/重复；导出 `export_record` + JSON/CSV（区间、有序 segment IDs、数量、push_seq、版本、checksum、操作者、时间）；导入幂等、失败整体回滚；已有锁/草稿/标注成果的集群禁止同版本静默覆盖。
- **验收**：真实子集导入两次结果一致；所有非法夹具明确失败且无部分写入；checksum 可复算且与 DB 映射一致；异常媒体不进候选；合成夹具覆盖跨 dog 场景（真实数据只有一只狗）。

#### T06 · M4 集群锁、租约、候选与推送基础 — 1.0 天 · D5
- **映射**：M4、M15；ON-12/17/31、PE-11/23、CR-02/08；PRD §5.6/§5.12；初版 `T1-04/T1-05`。
- **前置**：T03、T04。
- **交付**：① 手动领锁 `POST /api/clusters/:id/lock`：事务校验 `cluster.status=in_pool`、无 held 锁、用户 active、存在 `annotation_count<5` 的段、用户当前无 held 集群；PG 部分唯一索引兜底，冲突返回 `CLUSTER_BUSY`；租约 `lease_expires_at = now()+10min`、`version`；② 续租（心跳，建议每 2 分钟或自动保存时触发）；③ 主动释放/完成当前集群；④ 管理员强制释放（审计）；⑤ Worker 每 30 秒回收过期锁（提供可注入 clock/单次执行便于测试）；⑥ 候选：`preload_queue` 优先 → 普通池 `status=in_pool`、无 held 锁、有 `count<5` 段，按 `push_seq ASC, cluster_id ASC`；⑦ **推送按 PRD PE-11：用户完成/释放当前集群后，若 active 且无 held 锁，系统直接为下一候选原子创建集群锁（无需确认）**；无候选提示；首次/无锁时用户也可手动领取；⑧ 集群状态流转 `in_pool ↔ locked` 与审计。
- **验收**：两用户并发抢同一集群**恰好 1 成功**、另一个 `CLUSTER_BUSY`；过期后回收可被接管；续租延长；同用户第二集群被拒；非 active 领锁 403；强制释放有审计；候选 preload 优先、`push_seq` 升序；释放后自动领下一候选只发生在 active 且无锁用户。**真实 PG 并发测试**。推送/首集群细节见 Q6。

### W2 — 标注闭环 + 聚合 + 审核 + 导出

#### T07 · 提交事务、提交计数与草稿接口（计件账本由 T11 入池时写） — 1.0 天 · D6
- **映射**：M4/M5/M7；ON-28/32、CR-01/12、PE-21/23/24；PRD §5.12；初版 `T1-06`。
- **前置**：T03、T04、T06。
- **交付**：`POST /api/segments/:id/submit` 单事务：① 幂等键查重（已成功直接返回首次结果，不加计数）→ ② 校验用户 active 且持有当前集群锁（`held`、未过期）→ ③ `SELECT ... FOR UPDATE` 锁目标 `segment` → ④ 复核属于当前集群、可提交、`annotation_count < 5`、本用户未贡献 → ⑤ 写 `annotation` + `annotation_contribution`（唯一 `(segment_id,user_id)`、唯一幂等键）→ ⑥ `annotation_count+1`（仅提交人数，**不写计件账本**）→ ⑦ 写 `audit_log` → ⑧ 到 5 时置 `aggregating` 并写唯一 `aggregation_job` → COMMIT；任一步失败全部回滚。错误码 `SEGMENT_FULL / LOCK_INVALID / FORBIDDEN` 等。草稿保存接口 `POST /api/annotations/draft`（带客户端/服务端版本，不计数、不写 ledger）。**计件账本只在 T11 进入待训练池（`export_ready`）时同事务写 5 条（ON-34）。**
- **口径**：`label_payload_json` 按 Q2 确认（建议 `{ label, confidence, ... }` + `schema_version`）；**不删旧标注、不改历史版本**。
- **验收（硬门禁）**：① 同用户同幂等键重放/双击 → 1 条贡献、1 次计数、**0 条计件账本**；② 同用户换幂等键重复提交 → 仍只 1 条贡献；③ 事务中注入失败 → 无半条 annotation/contribution/计数/聚合任务，无 ledger；④ 计数到 4 后第 5 个不同用户（租约到期/注销接力）提交 → 5 且唯一 aggregation_job；⑤ 租约已过期/被他人接管后旧用户提交被拒；⑥ `0≤count≤5`；⑦ 提交后账本仍未写；后续入池时才生成每段 5 条 credit（T11 测试）。**不再测试 v2.5 的「A/B 同时持同一集群提交」——v2.6 不可能发生。**

#### T08 · M5 标注工作台 v1 + M13 媒体直出 — 1.5 天 · D7–D8
- **映射**：M5、M13；ON-05/06/07/14；PE-02/05；ADR-0003；初版 `T1-07/T1-08`。
- **前置**：T04、T05、T06、T07。
- **交付**：Vue3 前端：登录页（含首登改密）→ 标注员任务页（当前/推荐集群、领取/释放）→ 工具台：当前集群、进度（已提交 x/20、百分比）、当前分段、2 秒播放器（播放/暂停/重播）、上一段/下一段严格按 `order_in_cluster`（首尾禁用，不跨集群）、上下文标识、标签选择器（从 `task_config` 读取，不硬编码）、提交按钮与结果提示（成功/已满/冲突）、锁倒计时/续租、主动释放；`GET /api/media/...` 短时签名 URL（HMAC、分钟级过期，或等效最小访问控制）；nginx/Caddy 只读挂载媒体目录静态直出 `Accept-Ranges`/206（不经过 Node 代理字节）；越权访问他集群/他段 403。
- **验收**：浏览器实测登录→看到/领取集群→播放→选标签→提交→进度 +1→下一段→末段禁用且不跨集群；刷新状态保持；无标签不能提交；Range 请求 206；无签名/过期 URL 被拒；`apps/api` 不代理媒体字节。**不做**：推理展示、教学门禁、分帧、时间轴拖拽。

#### T09 · M6 自动保存、草稿恢复与断网重连最小版 — 0.5 天 · D8
- **映射**：M6；ON-11/20、CR-04/05；PRD §5.3。
- **前置**：T07、T08。
- **交付**：前端本地草稿队列（按用户+集群隔离）；触发：累计 N=5 段、距上次 T=30 秒、切换前、提交前、租约将到期前 flush；批量保存 API（幂等 + `client_draft_version`/`server_version` 冲突检测）；刷新/重开恢复当前段与未提交草稿；断网本地排队，重连先校验账号状态/是否仍持锁/分段状态与版本 → 通过续传，不通过保留草稿并提示冲突（不静默覆盖）；不增计数；`autosave_batch` 状态与失败原因可查。
- **验收**：填 5 段未提交→刷新→草稿还在可继续；断网→继续标→重连→自动 flush；锁被释放/分段已满/他端已提交→冲突提示且草稿保留；自动保存请求数显著少于逐段保存；草稿操作不改 `annotation_count`/ledger；同批重放不重复。

#### T10 · M17 聚合（`max_confidence`）、≥3 种标签分歧与封存 — 0.5 天 · D9
- **映射**：M17、M15；ON-23/24（触发段）、ON-18、§5.8；PE-21；初版 `T3-01`。
- **前置**：T07（+T06）。
- **交付**：Worker 消费 `aggregation_job`：读该段 5 条已提交贡献（原始独立留存）→ 按冻结 `max_confidence` 计算（confidence 定义/并列按 Q2）→ 写 `aggregation_result`（contributor_count、top_class、score/probability_payload、aggregation_version、computed_at；可复算；原始与聚合分区）→ 对「5 人标签结果去重后 ≥3 种」建 `decision_escalation`（`pending_admin_review`，交管理员初审；超管可绕过）→ 幂等（重复任务不重复写）→ 全部分段聚合完成且分歧 resolved 后写 `cluster_seal`（`sealed`）；封存后拒绝 submit/draft/重推/重连覆盖；进入审核抽检。
- **验收**：一致场景聚合=最高置信度标签、可逐段复算；≥3 标签生成 1 条 escalation 且原始 5 条不变；并列规则有测试；重复任务幂等；封存后写入被拒并审计；封存不早于聚合/决策。

#### T11 · M17/M16 入口：10% 审核抽检、管理员/超管处置、入待训练池计件、返工单与快照 — 1.0 天 · D9–D10
- **映射**：M17、M7、M16（入口）；ON-29、ON-24（管理员初审）、ON-34（入池计件）、PE-22、PE-24、CR-10；§5.8/§5.13；初版 `T4-01/T7-02（入口）`。
- **前置**：T10、T04。
- **交付**：聚合后按冻结 10% 抽样（**推荐：每批聚合段 `round(n×0.1)`，固定 seed 可复现；抽中→`pending_review`；未抽中→直接 `export_ready`**；以 Q4 为准）→ 写 `review_record`（`reviewed_by_user_id`）+ `sample_batch_id`；**管理员/超管审核工作台**（普通管理员需 `can_review`，超管全权且可直接处理/绕过）：待审列表、原视频 + 5 条独立标注 + 聚合结果、通过/不通过 + 意见；**通过/免审→待训练池 `export_ready`，同一事务按该段 5 位贡献者写 5 条 `annotation_count_ledger`（`training_pool_credit`，唯一键防重）并写审计**；不通过→`review_failed` + 建 `rework_order`（created）+ 写 `annotation_snapshot`（原标注不删，**不写计件账本**）；≥3 标签抄送件：管理员（`can_review`）/超管可见全部原始/聚合，可「维持聚合结果并归档」或「升级」→ `pending_admin_vote` 交 T17；**未 resolve 的段不得进 `export_ready`**；无 `can_review` 且非超管访问 403；不得改原始标注；全流程审计。
- **验收**：20 段聚合→按确认公式产生抽样记录（如 2 段）；**提交后 ledger=0；通过/免审入池后每段恰好 5 条 ledger，重复调用不重复计**；不通过→review_failed + rework_order + snapshot（原 annotation 逐字段仍在），ledger 不增加；批次/意见留痕；≥3 标签段出现在有 `can_review` 的管理员/超管队列并可处置；权限 403；抽样/结果/入池计件写审计。**完整返工闭环**（重标→新版本→count_adjustment→重审→重封）在 P1 T19；本卡只交付入口与不可丢的证据。

#### T12 · ON-30 训练真值导出（`labels_txt` 兼容）与 `export_record` — 0.5 天 · D10
- **映射**：ON-30/16、OF-05、CR-03；PRD §7.2/7.7；初版 `T7-01`。
- **前置**：T10、T11。
- **交付**：管理端导出命令/API：`labels_txt/win_XXXXXX.txt`，字段对齐旧格式（`win_id`、`video_name`、`row_start`、`row_end`、`t_start`、`t_end`、`quality`、`n_rows`、`mode`、`split`、`split_sec`、`left`、`right`、`whole`、`window_label`、`has_label` 等）；**人工原始标注与聚合结果分文件/分目录不混排**；本期整段标签 → `mode=whole`、`whole/window_label` 填充、`left/right` 留空，旧 `p_*`/`partial` 等兼容策略按 Q10 确认；默认只导 `export_ready`（可另导全部人工贡献）；`export_record`（导出类型、参数、路径、checksum、操作者、时间、division_version）；导出到 `EXPORT_ROOT`，不进仓库；校验脚本对照旧 `frozen_v6` 样例字段集。
- **验收**：synthetic fixture 快照测试；与旧 `win_*.txt` 字段级 golden diff；人工/聚合不混排；export_ready 范围正确；重复导出幂等/版本化；checksum 可复算并写 `export_record`；真实训练脚本读取由用户/训练侧最终确认（Q10）。

### W3 — 管理 + 离职 + 追溯 + 教学 + 决策链 + 验收

#### T13 · M12 管理端最小 + M11 个人统计 + M7 全员计数 — 1.0 天 · D11
- **映射**：M12、M11、M7；ON-15/25/03/13、PE-02/05/12；初版 `T5-01/T4-02`。
- **前置**：T04、T07、T11、T12。
- **交付**：按角色路由的管理端：① 用户列表 + 新建标注员/管理员（仅超管可建管理员；仅超管配置 `admin_permission` 的 `can_review`/`can_vote`/`can_view_cc`）+ 一次性重置密码 + 禁用/启用；② 集群总览（状态、锁持有者、进度、计数、push_seq、媒体状态）+ 强制释放/回池；③ 计数看板：按用户/集群展示 `submitted / effective / invalid / rework`（**计件数只从 `annotation_count_ledger` 入池后的 `training_pool_credit` 求和派生**，不是可改总数；`annotation_count` 提交人数仅作进度）；④ 审核/决策队列入口（复用 T11/T17）；⑤ 导出入口（复用 T12）；⑥ 个人应用「我的统计」：本人已标/已提交/计件/进行中，仅本人可见；⑦ 审计查询入口（权限见 T15）。
- **验收**：角色菜单与接口 403；计数看板与 ledger 聚合 SQL 一致；标注员看不到他人计数；强制释放写审计；新建账号可首登改密并领任务；个人统计与看板同源一致。**不做**：物理删除账号（禁止）、模型/标签/教学/知识库后台 UI（后置）。

#### T14 · M20 离职注销：发起 → 超管审批 → 冻结 → 7 天 → 自动注销 — 1.0 天 · D12
- **映射**：M20、M4、M14；ON-27、PE-06/17/18/19、CR-16；§5.11；初版 `T5-02`。
- **前置**：T04、T06、T09、T13（入口）。
- **交付**：管理员发起离职（`offboard_record`: `pending_approval` + reason）→ 超管审批 → `frozen`：撤销全部 `auth_session`（立即不可登录/提交）、立即释放所持集群锁、未完成集群进 `preload_queue`（reason=`user_offboard`）、未提交草稿归档 `draft_archive`（payload/schema_version/archived_at/disposition）、写审计；Worker 每日扫 `frozen` 超 7 天（`DATA_RETENTION_DAYS=7` 硬编码）→ `resigned`（不复职）；frozen/resigned 在登录/领锁/提交统一拦截；历史 annotation/contribution/ledger/audit 不删、author_id 不变；管理员只读查看离职单与历史；验证用回填 `frozen_at`/可注入 clock，不改业务天数。
- **验收**：A 持锁 + 有草稿 → 发起 → 审批 → A 会话立即失效、锁释放、集群进 preload 并被下一用户优先领到、草稿入 `draft_archive`、历史贡献/计数可查；A 无法再登录；回填 8 天后 worker 置 `resigned`；username/user_id 不复用；**不复职**；7 天内手动解冻默认不做（Q8）。

#### T15 · M14 操作日志（超管专属）、7 天保留清理与审计查询 — 0.5 天 · D13
- **映射**：M14；ON-21、CR-02、PE-12；初版 `T5-03`。
- **前置**：T04、T06、T07、T13、T14。
- **交付**：`audit_log` 追加写覆盖：登录成功/失败、改密、重置、建/禁用用户、管理员权限变更、领锁/续租/释放/强制释放/过期回收、提交、草稿冲突、审核、决策、入池计件入账、离职、导出、封存；查询 API/页面：**仅 super_admin 看「操作日志」明细（最近 7 天查询窗口）**；普通管理员只能看脱敏的**业务审计**（排除 operation 明细）；worker 每日清理/归档超过 7 天的 operation 日志（业务审计长期保留，**不物理删除业务审计**）；日志不含密码/token/完整 Cookie；查询动作可记审计。
- **验收**：代表动作各执行一次 → `audit_log` 字段齐全（actor/action/resource/before_hash/after_hash/ip/time）；普通管理员访问操作明细 403、超管可见；回填 8 天前操作日志 → 清理生效且不动业务审计；admin 仍可看业务审计视图（进入待训练池时 `training_credit` 入账也写审计）。

#### T16 · M8 教学最小版（示例视频 + 标准答案 + 标签说明） — 0.5 天 · D13
- **映射**：M8；ON-04、CR-03、RK-13；初版无对应（补齐）。
- **前置**：T03、T08、T13。
- **交付**：`teaching_material` 表 + 种子（标题、示例 segment、标准 label payload、说明、`schema_version`、dataset/task 绑定）；标注员「教学」页：示例视频播放、标准标注结果、标签说明、常见错误（可选）；按当前任务/schema 切换；本期管理维护用 seed/JSON（在线编辑后置）；绑定 `schema_version`。
- **验收**：教学页可播放示例、展示标准答案与标签说明；两份 fixture 切换任务/schema 内容随之切换；教学材料 `schema_version` 与任务一致；不参与计数；不强制先学后领任务（默认）。

#### T17 · M17 分级决策完整链：3 管理员盲投、24h 超时、超管终审 — 1.0 天 · D14
- **映射**：M17；ON-24、PE-15、§5.8、§6.2 聚合决策单；初版 `T3-02`（修正）。
- **前置**：T11、T13。
- **交付**：管理员（需 `can_review`）或超管对 `pending_admin_review` 件选择「维持聚合结果 / 升级」→ `pending_admin_vote`：从有 `can_vote` 权限的普通管理员（抽签池是否含超管按 Q3）随机抽 3 名；管理员投票界面（互盲：只能看到自己的票；公开前不显示他人）；投票选项来自该段 5 条提交中的标签；24h 未投=弃权（worker 扫描/可注入 clock）；**至少 2 票一致 → 采用该标签；3 票全不一致或有效票 < 2 → `pending_super_review`**；超管终审判定最终标签；全部写 `decision_vote`、`decision_escalation` 状态与审计；结果回写聚合/最终结果，`resolved` 后才允许封存/进入审核抽检；驳回/升级等状态机按 PRD §6.2。超管可直接处理或绕过普通管理员。
- **验收**：3 票 2:1 → 直接定论；3 票分别 A/B/C → 待超管；超管终审后 resolved；24h 超时/弃权计入；可投票人不足 3 人按 Q3 兜底；越权/重复投票被拒；全流程留痕；未 resolve 不封存/不导出。

#### T18 · 端到端验收、演示脚本、回归测试与交接 — 0.5 天 · D15（+0.5 天机动）
- **映射**：全部；PRD §11；AGENTS 会话收尾；初版 `T1-09`。
- **前置**：T01–T17（按 P0 完工）。
- **交付**：可重复 `scripts/demo/seed-demo`（建演示账号、导入子集、走真实提交 API 预置 5 人×20 段等）；E2E 脚本/Playwright；`docs/验收记录.md`（逐条对照 PRD §11：通过/部分/延期 + 证据）；更新 AGENTS 第 2 节、docs/README、交接文档、相关 README；残留缺陷清单；W3 演示。
- **验收**：干净环境按 runbook 从零跑通演示；测试全绿；验收记录逐条有结论与证据；无未记录的 P0 阻断缺陷；交接文档列明下一步 P1。**0.5 天机动优先用于 W1/W2 溢出修复与彩排，未用则做 T20 或提前开 T19。**

---

## 5. 第 4 周起（P1）与暂缓（P2）

> P1 是「三周 P0 之后下一迭代」，不是本期 P0 的隐含欠账；每项完成后再写进验收记录。P0 的 `review_failed` 只到 `rework_order + snapshot`，**不能说完整返工已实现**。

| ID | 任务 | 主要内容 | 估时 | 依赖 |
|---|---|---|---:|---|
| T19 | M16 完整返工闭环 | 返工单 created→snapshotted→locked→assigned→in_progress→submitted→adjusted→closed；返工专用锁；返工标注复用工具台；新版本记录 `from/to_annotation_version`、`rework_id`；`count_adjustment` 冲正账本；返工后 100% 复检/重封存；历史可查；不物理删除 | 1.0–1.5 天 | T11 |
| T20 | M15 推送体验与规则完善 | 自动推送更完整的触发/过期处理、任务页「下一集群/优先接力」标识、`auto_push_rule` 配置只读/管理（若需要）；push 记录与失败提示；不改变核心锁语义 | 0.5 天 | T06、T14 |
| T21 | M9/M10 推理服务 + 展示 + 一键采纳 | `model_registry`/`inference_job`/`inference_result`；Python 独立推理服务（复用 `night_imu_pose_infer_20261130` 包，先只读冒烟、独立 venv）；批量任务/幂等/写回；工具台展示推理结果与模型/schema 版本；超管总开关（默认关闭）；采纳=生成新 annotation 版本 `source=model_adopted`，需人工确认、记录模型/schema/审计，不覆盖人工贡献 | 2–3 天 | T03、T08；Q2 标签对齐 |
| T22 | M18 标注咨询助手 | 知识库条目（版本、来源：标注规范 + FAQ）、简单 RAG 检索、小模型回答带出处、问答日志；无 Agent/工具调用/多步规划；模型来源按 PRD Q-QA-03 | 1–1.5 天 | 推理通道（可与 T21 复用） |
| T23 | P1 收尾/加固 | M2 可视化集群拆并 UI、OF-07 重划保护完整化、12/01 长视频重切（ffmpeg）、M14 可观测性/指标、导出扩展（推理/计数导出）、权限矩阵自动化测试补全、教学/标签后台 UI | 1–2 天 | 各相关 |

**P2 / 搁置 / 最后**：

- **M19 薪资结算订单**：PRD v2.6 已搁置，不建 `payroll_order`/`payroll_order_item`，不做工资导出、结算周期验收；M7 只保留原始/有效数量统计。
- **备份/恢复演练**：PRD CR-06「不做备份（最后考虑）」；旧 ADR-0002/0003 的「每日备份」由 ADR-0006 处理（Q11）；上线前如需手工快照另说。
- **对象存储迁移、多模型上传/热更新、多聚合策略（average/majority_vote）、可配置冻结参数、Kafka/RabbitMQ、通知系统、ICP/公安备案**：不纳入本期；PRD 未冻结或明确搁置/最后考虑。

---

## 6. 审核问题（请拍板；可直接回复「全部按建议默认」或逐项改）

> 建议默认是**如你不否决，我就按此开工**的默认值；最晚时点见括号。标 ★ 的项最影响数据结构、核心正确性或能否开工。

| # | 待确认 | 建议默认 | 最晚 |
|---|---|---|---|
| **Q1** ★ | **三周范围**：是否接受 P0 = T01–T18（不含 M9/M10、M18、完整返工、M2 可视化拆并、长视频重切；M19 搁置）？ | **接受**。若必须把「完整返工/推理/咨询」之一拉进三周，需等量移出 T16 教学或压缩 T13 管理端范围，或增加 1–2 天 | 开工前 |
| **Q2** ★ | **标签与 `max_confidence` 的置信度来源**：`label_payload_json` 结构？人工 confidence 从哪来（界面默认 1.0？标注员选择？旧软标签）？`max_confidence` 是取整条提交中 confidence 最高的 payload，还是逐类/平均？并列规则？ | 新增 `task_config`/`label_schema`；payload=`{label, confidence}`，P0 界面默认 `confidence=1.0`；取整条最高 confidence 的完整 payload；并列取最早 `submitted_at`，再按 contribution_id；原始 5 条全部保留可看 | D6 前 |
| **Q3** ★ | **≥3 种标签与投票终局**：按标签集合去重判定？管理员可「维持/升级」还是只能升级？管理员投票选项与计票（2:1 直接出结果？）？24h 超时/全弃权/有效票不足/合格管理员不足 3 人怎么处理？抽签池含超管吗？ | 按规范化主标签（P0 单标签）去重 ≥3；**管理员（需 `can_review`）或超管**可「维持聚合结果 / 升级」，不改原始标注；超管可直接处理/绕过普通管理员；管理员从本段已出现标签中选；**≥2 票一致即采用该标签；3 票全不同、有效票<2、或 24h 全弃权 → 超管终审**；抽签池=有 `can_vote` 的普通管理员 + 超管，不足 3 人全取，仍按上述兜底；超管直接选定最终标签 | D8 前 |
| **Q4** ★ | **10% 抽检与返工入口**：逐段独立概率还是每批固定 10%？未抽中的 90% 去哪？审核不通过返工范围（段/集群）？返工后是否 100% 复检？谁可抽检？ | 每批聚合段 `round(n×0.1)`（20→2）固定 seed 可复现；抽中→`pending_review`，未抽中→直接进入待训练池 `export_ready`；不通过→`review_failed` + `rework_order`（范围由管理员/超管选，默认段级）+ 快照；返工重提 100% 复检通过才 `export_ready`；管理员有 `can_review` 才可抽检，超管全权且可直接处理/绕过普通管理员 | D8 前 |
| **Q5** ★ | **有效数量 `[2026-12-20 已确认，按 v2.7]`**：怎么统计？ | 提交只增 `annotation_count`（0–5，满 5 人离池，不写计件账本）；**进入待训练池（`export_ready`）时同事务为该段 5 位贡献者各写 1 条 `annotation_count_ledger`（`training_pool_credit`，`effective_count=1`）**；用户计件数由账本求和派生；未抽中免审入池同样计件；审核不通过/返工不入池不计件；返工不重复计件，纠错只追加 `count_adjustment`；模型推理阈值不用于 P0 计件；薪资字段与工资订单不做 | D9 前 |
| **Q6** | **锁/推送行为**：自动推送按 PE-11 直接建锁，还是返回推荐让用户点领取？首次集群怎么来？10 分钟租约是否可按心跳/自动保存续租？释放/过期后怎么推送？登出/关页是否释放？ | **按 PRD：释放/完成当前集群后，若用户 active 且无 held 锁，系统直接为下一候选原子建锁**；首次由用户点「领取集群」；续租心跳建议 2 分钟或自动保存时；过期先回收，可被他人领；登出/关页不自动释放，由租约回收；每用户最多 1 held；手动领取始终允许 | D4 前 |
| **Q7** | **离线数据与人工划分**：确认复用现有 2 秒切片，不重切 11/05、11/21（原片不可达）；`auto_tag_seq` 语义；`dog_id` 映射；M2 用可编辑计划文件替代可视化拆并 UI？ | 是：2 秒固定；`auto_tag_seq`=源视频内 0-based 顺序；`dog_id` 由导入映射表，演示用 `taidi-demo`；集群只 20、尾不补齐；首期 12/01 子集 243 窗→14 集群；M2 用「自动起草 + 可编辑 CSV/JSON + 校验导入」 | D3 前 |
| **Q8** | **用户状态/离职/日志**：`locked` 与 `disabled` 语义？`frozen` 7 天内是否可手动解冻？7 天后什么变化？操作日志和审计日志怎么分？ | `locked`=登录失败 15 分钟临时锁（自动解除，非持久业务状态）；`disabled`=管理员临时停用可恢复（撤会话、释放锁，不进 preload）；`frozen` 不可解冻、不复职；7 天后仅 status→resigned，业务数据/草稿归档/审计永久保留；`audit_log` 全量永久，operation 类别仅超管看最近 7 天，业务审计 admin 可看（脱敏，无 reviewer），7 天清理只清 operation 日志 | D10 前 |
| **Q9** ★ | **环境（2026-12-18 晚已修订）**：先不装 Docker/DB；T03 时数据库怎么起？ | **第一步框架先行**：不拉 Docker、不装数据库；T03 时本机安装 PostgreSQL 16（官方安装器/winget/choco，不用 Docker）+ Prisma；Redis P0 可暂不跑（全落 PG）；Docker 仅保留为后期部署/验收选项。若改 MySQL 作最终库需新 ADR 并调整约束 | 已定 |
| **Q10** | **ON-30 训练导出验收**：聚合/人工分开、只导 `export_ready`？`left/right` 留空，`whole/window_label` 填主标签？真实训练脚本谁验收？ | 接受：`aggregated/` 与 `human/` 分目录；只导 export_ready（另可导全部人工贡献）；P0 整段标签 `mode=whole`、`left/right` 留空，旧 `p_*`/`partial` 等按旧样例对齐；先做字段级 golden diff，真实训练脚本读取由你/训练侧最终确认 | D10 前 |
| **Q11** | **文档冲突处理**：PRD 旧口径残留 & 旧 ADR 与 v2.6 冲突，是否以主口径为准并新增 ADR-0006？ | 是：以 PRD v2.6 §5.8/§10.1/ON-24 及 AGENTS 冻结项为准；新增 ADR-0006 Supersedes 旧 ADR 的冲突条款（不直接改 Accepted 正文）；PRD 正文勘误另列清单，必要时升 v2.6.1（不擅自改冻结语义） | D1 |
| **Q12** | **其他默认值**：自动保存 N/T；演示标签集；M5 是否做旧工具分帧/三层标签；一键采纳默认；教学是否门禁 | N=5、T=30s；演示任务用 4–5 类小集（旧 10 类仅做 golden；具体标签请给或按旧数据选）；M5 只做整段主标签，不做分帧 `left/right`/三层；一键采纳默认关闭（P1）；教学不强制 | D4 前 |

---

## 7. PRD v2.6 / ADR 文档冲突清单（审核参考；不擅自改 PRD 正文）

> 审计依据：PRD v2.6 929 行版。以下多为 v2.2/v2.5 旧口径残留，**实现一律按 §3/§5/§10 主口径与冻结项**；开工前由 T01 出勘误清单/ADR-0006。

| 编号 | 冲突/残留 | 位置（PRD v2.6 行号） | 本稿采用口径 |
|---|---|---|---|
| C1 | 旧分级决策链「50%–55% / 70%」残留 | CR-13 L253；`decision_escalation` 字段 L730；§11 L888 | 以 ON-24、§5.8、§10.1 为准：≥3 种标签 → 管理员初审（`can_review`，超管可绕过）→ 3 管理员互盲 → 全不一致 → 超管（v2.7 起无 reviewer） |
| C2 | `max_confidence` 与「平均概率/平均策略」混用；`aggregation_result` 仍写 `top_average_probability`；`annotation`/`contribution` 没有 confidence 字段 | L728、L766、L799、L887；ON-23 L221 | 以 `max_confidence` 为唯一策略；confidence 来源待 Q2 确认，不臆造 |
| C3 | 集群大小仍写「可选 10/20 `[待确认]`」 | OF-04 L189、§5.1 L310、OM-03 L745、RK-02 L779、§11 L870 | 按 §10.1 L828 与 AGENTS §6：**固定 20，尾不补齐** |
| C4 | 角色枚举与独立审核员 `[v2.7 已解决]` | v2.7 §2.1/§7.1；原 v2.6 §7.7 L722 | **已按用户决定统一为三角色 `annotator / admin / super_admin`**，取消 reviewer；见 ADR-0007 |
| C5 | 锁口径残留：旧 claim 时代「播放与编辑期间不持有长锁」；「移除心跳」与 §5.3「标注期间心跳续期」矛盾；`cluster_lock.status` 三套、`preload_pool` 与 `preload_queue` 双真相 | §1.4 L98、ON-12 L210 vs L14、§5.3 L358、§6.2 L642、§7.3 L684/L688 | v2.6 集群独占写锁覆盖整个标注期；短锁只在提交事务；租约可续；**优先池以 `preload_queue` 表为唯一真相**（Q6） |
| C6 | 封存时点：§6.2 写「计数满→sealed 进入聚合」；§5.8/§1.4/ON-18 写聚合与决策后封存 | §6.2 L640 vs §5.8 L480、§1.4 L95、ON-18 L216 | 以聚合与决策完成后封存为准；中间态在实现状态机中补全 |
| C7 | 自动推送旧待确认/预占字段残留；L234 仍是 v2.5 候选口径全文 | PE-11 L618、§5.6 L416/L427/L428、`auto_push_rule` L712、`cluster_push_queue` L713、L234 | 按 PE-11：推送直接建锁，无待确认；L234 作历史废弃；字段裁剪 |
| C8 | 「有效数量」三口径并存；账本字段/状态三套不一致 | ON-28 L226、ON-29 L227、§10.1 L846、§7.4 L694、§6.2 L647 | 按 Q5 确认：P0 先 `submitted` + 抽检/返工调整；模型阈值随 M9 |
| C9 | `task` / `label_schema` 无实体，payload 结构未定义；教学 `task_id` 悬空 | ON-07 L205、M12 L275、L675、L704、ON-10 L208 | T03 补最小 `task_config`/`label_schema`；payload 按 Q2 |
| C10 | 操作日志 vs 审计日志：单表 `audit_log` 无分类；7 天是查询窗口还是删除不明 | v2.7 §2.2、§5.11、§7.5 | `audit_log` 全量永久 + `category`；operation 仅超管近 7 天；业务审计脱敏给 admin（v2.7 无 reviewer；Q8） |
| C11 | 旧 ADR 与 v2.6 冲突：ADR-0002/0003 每日备份+恢复演练；ADR-0001 备份任务；ADR-0005 参数 `[待确认]`、旧分级链、审核由管理员质检承担 | ADR-0002 L27/L43、ADR-0003 L30、ADR-0005 L11/L17/L20/L24–28 | PRD v2.6 为准；T01 新增 **ADR-0006** Supersedes，旧 ADR 正文不改 |
| C12 | 旧文档残留：AGENTS §6 残留 v2.5「PII 90 天/备份轮转/单会话待定」；13 个 README 引用已删除的 v2.5；`docs/README` 曾写 v2.5 是唯一真值；glossary 有「试运行后回调」「播放不持长锁」旧句 | AGENTS L131–133、docs/README、各子 README、glossary L24/L26/L27/L40/L45 | 本次文档维护已先修复 README 死链与 docs/README；其余在 T01 清理，不阻塞本任务流审核 |

---

## 8. 数据、环境与测试夹具（只读核实）

### 8.1 本机环境（影响 D1）

- 已有：Node `v24.19.0`、pnpm `11.7.0`、git、ffmpeg/ffprobe `9.0.1`、winget、choco。
- **缺失**：`docker`、`podman`、`psql`、`redis-server`、`nginx`、`caddy` 均不在 PATH；未检测到 Docker 服务；未发现可用的 WSL/Hyper-V/Docker 运行环境（安装需管理员权限，可能重启）。
- 项目目录 `D:\Program Files\nine-axis-label` 已初始化为 Git 仓库并关联 GitHub `origin`（`main` 跟踪 `origin/main`）；仓库内只有 docs/README，无业务代码。
- 方案：见 Q9（先试 Docker；不可用走原生 PG + Caddy/nginx；Redis P0 可暂省，全部真值落 PG）。

### 8.2 旧 `night_imu` 只读事实（只读检查，不改任何文件）

- `assets/raw/annot/20261201_test`：**1,159 窗 / 16 个视频**，2 秒步长不重叠，**全部未标注**（占位 txt，`TEST_MODE.json`），适合演示；选 `0055`(42)+`0059`(64)+`0062`(137)=**243 窗 → 14 集群（11 满 20 + 尾 2/4/17）**。
- `20261105_103008`：2,165 窗 / 11 视频 / 1,556 个 `labels_txt`；`20261121_095543`：2,889 窗 / 5 视频 / 1,191 个 `labels_txt`；`assets/frozen/frozen_v6/` 存旧 `labels_txt` 与 `windows_index.csv`，可作导出 golden；其 11/05、11/21 原始长视频不可达（`assets/raw/video` → `E:\样本\...` 不存在），**只复用已切 2 秒片段，不重切**。
- `assets/raw/raw_20261201/` 有 17 个 MP4 + 1 个 session CSV（唯一可做长视频重切/原始 IMU 输入），重切放 P1 T23。
- 旧标签集合不统一：`frozen_v6` 的 `label_names.json` 是 **10 类**（含「坐」）；另有标注规范 v5、推理包 4–5 类的口径。**系统标签必须来自 `task_config`/`label_schema`，不硬编码**（Q2/Q12）。
- 旧索引无 `dog_id`、无 task/schema 版本：必须由导入映射/任务配置显式给出，不能从文件名猜。

### 8.3 数据与夹具原则

- `night_imu` 全程只读；不写、不移动、不重命名；导入前后核对源文件数/大小；不运行会在源目录写 `__pycache__` 的脚本。
- 数据根放仓库外（建议 `D:\nine-axis-label-data\`，env `DATA_ROOT` / `MEDIA_ROOT` / `EXPORT_ROOT`）；视频、真实数据、导出产物不进 git。
- 演示子集：12/01 的 243 窗对应切片拷贝/硬链到数据根（约 1.4 GB 量级，需确认磁盘空间）；仓库只放**合成元数据夹具** + 运行时用 ffmpeg `lavfi testsrc` 生成的小 2s MP4；真实旧 `win_*.txt` 只放脱敏小样例/只读路径对照。
- 夹具：`offline/valid_20seg`、`tail_22seg`、`invalid_cross_dog`、`invalid_cross_source`、`invalid_gap`、`invalid_out_of_order`、`invalid_tail_not_last`、`missing_media`；`annotations_5users_consistent/divergent/tie_confidence`；`review/aggregated_20` 抽样期望；`lifecycle/` 回填时间；`golden/labels_txt/`。`tests/README` 写明合成/无隐私。
- `seed-demo`：建超管/管理员/5 个标注员（**无 reviewer**），导入子集，通过**真实提交 API** 预置部分/全部提交（非伪造真值）；仅经审核/免审入池后写 ledger，E2E 每次从干净 DB 重跑。
- 时间加速：10 分钟租约、7 天注销、24h 投票通过**回填 DB 时间戳/可注入 clock** 测试；冻结常量不改成环境变量、不放宽。

---

## 9. 变更记录（相对初版）

- 2026-12-18 v2 审核稿：按 PRD v2.6 重排为 3 周 P0（T01–T18）+ P1（T19–T23）；初版阶段名「M1 最小闭环」与 PRD 模块 M1 混淆，改 W1/W2/W3；补上 M8、M11、M13、M15 封存、M16 入口、M17 完整决策链、M20、ON-30、测试夹具；移除与 v2.6 冲突的旧 claim 并发测试、推荐列表式推送、refresh token、Kafka、物理删除账号、7 天删除审计等；新增环境/旧数据实测、PRD 冲突清单与 12 个审核问题。初版原文备份于 `C:\Users\Administrator\.dsh\backups\nine-axis-label-tasks.md.before-review-20261218-164525.bak`。
