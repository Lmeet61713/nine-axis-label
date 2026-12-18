# AGENTS.md — 项目规则与项目地图

> 本文件是 AI 会话唯一入口。会话开始必读；修改本项目任何内容前先读完本文。
> 最后更新：2026-12-18 · 阶段：PRD v2.6 冻结；2–3 周任务流已获用户全部接收（未开始编码）

## 1. 项目一句话

将单机 PySide6 滑窗标注工具重构为可上线、≤10 人在线的犬类行为视频标注管理系统（2 秒分段、多人标注计数器离池、审核抽检、训练导出）。

关键口径速记：2 秒分段为标注单元 / 多人标注计数器满即离池（5（冻结））/ 审核抽检（10%（冻结））/ 聚合策略（max_confidence（冻结））/ ≤10 人在线 / PostgreSQL 唯一真值库 + Redis 辅助 / 单机 Docker 部署 + nginx/Caddy 媒体直出。

## 2. 当前阶段与下一步

- [x] PRD v2.4/v2.5 历史版本已清理（仅保留 v2.6 为唯一真值）
- [x] PRD v2.6 冻结并设为当前真值（`docs/PRD/`，M0 需求冻结）
- [x] 术语表 `docs/glossary.md`（21 条，含旧称映射）
- [x] ADR-0001~0005（`docs/adr/`，均 Accepted）
- [x] monorepo 目录骨架（apps / packages / services / scripts / tests）与各级 README
- [x] 根 AGENTS.md（本文件）建立
- [x] 已完成：M0 需求冻结（2026-12-17，用户第 3 轮确认 18 项全部回复并落地 v2.6）
- [x] 已完成：PRD v2.6 清理、docs/交接文档.md；`docs/tasks.md` 已重写为 2–3 周审核版（T01–T18 P0 + T19–T23 P1），含审核问题与 PRD 冲突清单
- [x] 用户审核 `docs/tasks.md` §6（Q1–Q12）：2026-12-18 回复「全部接收」，P0/P1 范围与建议默认生效
- [ ] T01 口径落地（评审记录/ADR-0006/环境预检）→ T02 工程骨架
- [ ] W1 地基 + 离线数据 + 鉴权 + 集群锁（T01–T06）
- [ ] W2 标注/保存/提交/聚合/审核/导出（T07–T12）
- [ ] W3 管理端/离职/审计/教学/分级决策链/验收（T13–T18）
- [ ] P1 第 4 周起：完整返工、推理与一键采纳、咨询助手、可视化划分等（T19–T23）

（按实际进展勾选维护：完成一项勾一项，不重写历史条目；新会话据此判断项目走到哪一步。）

## 3. AI 硬规则（违反即返工）

1. **语言边界**：主链路一律 TypeScript（`apps/web`=Vue3+TS、`apps/api`=Node+TS、`apps/worker`=Node+TS）；Python 仅允许存在于 `services/inference`（独立推理服务）；主后端禁止 import torch；不引入 C/C++ 媒体组件。详见 ADR-0004。
2. **真值口径**：PRD v2.6 是产品唯一真值（`docs/PRD/`）；数据库是在线提交真值，`labels_txt` / `win_XXXXXX.txt` 是训练导出真值；聚合结果与原始标注分区留存；禁止物理删除任何历史标注。
3. **目录约定**：代码只进 `apps/`、`packages/`、`services/`；一次性与运维脚本进 `scripts/`；文档进 `docs/`；权重、数据集、视频、日志、图等产物一律不进仓库。
4. **禁止事项**：不修改 `D:\Program Files\night_imu` 下任何文件（旧项目只读）；不把 `[待确认]` 参数当最终值写死。
5. **文档纪律**：新建任何文件夹必须同时写 README.md（渐进式披露）；重大架构 / 口径决策必须新增 ADR（编号顺延；Accepted 后修改需写新 ADR 取代并注明 Supersedes）；PRD 修订必须升版本号并写版本记录。
6. **会话收尾**：完成任务后更新受影响目录 README 的「当前内容」与本文第 2 节「当前阶段」；按全局规则追加 AI 工作日志（`C:\Users\Administrator\AI工作日志\<当天>.md`）。

## 4. 项目地图

### 4.1 阅读顺序（渐进式披露）

新会话：本文 → `docs/README.md` → 按任务类型深入：

| 你要做什么 | 先读 | 再读 |
|---|---|---|
| 理解产品 / 改需求 | `docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md` 一/二/三节 | `docs/glossary.md`、`docs/交接文档.md` |
| 架构 / 选型决策 | `docs/adr/README.md` | 对应 ADR 正文 |
| 开发前端 | `apps/web/README.md` | PRD 3.2 ON 需求、M5/M11/M12 |
| 开发后端 | `apps/api/README.md` | PRD M3/M4/M5/M7、ADR-0002 |
| 开发调度 | `apps/worker/README.md` | PRD M4/M15 |
| 开发推理 | `services/inference/README.md` | PRD M9、ADR-0004 |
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
│   │   └── PRD_视频标注管理系统_核心功能模块方案_v2.6.md  # 产品唯一真值（M0 需求冻结）
│   ├── adr/
│   │   ├── README.md          # ADR 索引（0001~0005 已就绪）
│   │   ├── ADR-0001-monorepo-结构.md
│   │   ├── ADR-0002-postgresql-主库.md
│   │   ├── ADR-0003-单机docker部署与媒体直出.md
│   │   ├── ADR-0004-语言边界.md
│   │   └── ADR-0005-多标注计数器与聚合策略.md
│   ├── glossary.md            # 术语表（v2.6 同步）
│   ├── 交接文档.md             # 会话交接进度、临时决策、下一步
│   ├── tasks.md                # 详细任务流（按阶段拆解，不编码）
│   └── guides/                 # 部署/回滚/接口手册（规划中）
│       └── README.md
├── apps/                      # 主链路 TypeScript 应用
│   ├── README.md
│   ├── web/                   # Vue3+TS 前端（规划中）
│   │   └── README.md
│   ├── api/                   # Node+TS 后端服务（规划中）
│   │   └── README.md
│   └── worker/                # Node+TS 调度（规划中）
│       └── README.md
├── packages/                  # TS 共享包
│   ├── README.md
│   └── shared/                # 共享类型与常量（规划中）
│       └── README.md
├── services/                  # 独立服务
│   ├── README.md
│   └── inference/             # Python 推理服务（规划中；全仓唯一允许 Python 处）
│       └── README.md
├── scripts/                   # 一次性与运维脚本（规划中）
│   └── README.md
├── tests/                     # 测试（规划中）
│   └── README.md
└── .trae/specs/               # 变更 spec（spec.md + tasks.md + checklist.md）
    └── establish-project-doc-system/
```

（各目录均已配置 README.md；后续新建目录须同步补 README，并更新本树与 `docs/README.md` 索引。）

## 5. 会话记忆纪律

1. **会话开始**：读本文 → `docs/README.md` → `docs/交接文档.md` → `docs/tasks.md` → 按上表深入；不要凭旧印象回答口径问题，以 PRD v2.6 与 ADR 为准。
2. **会话中**：发现文档与代码 / 实际不符，先修文档再动代码；口径类问题无法自决时向用户提问，不要臆造。
3. **长任务**：按 `.trae/specs/<change-id>/` 的 spec.md + tasks.md + checklist.md 流程执行；完成后勾选 tasks/checklist。
4. **参数冻结**：M0 冻结（v2.6）后，`required_annotations_per_segment`(5)、`review_sample_rate`(10%)、`aggregation_strategy`(max_confidence)、`cluster_segment_size`(20) 均为冻结值，代码可直接硬编码；如需变更必须开新 PRD 版本。
5. **全局日志**：每完成任务按全局规则向 `C:\Users\Administrator\AI工作日志\<当天>.md` 追加 DSH 条目；会话开始先读当日日志避免重复劳动。

## 6. M0 冻结记录（2026-12-17，v2.6）

以下项目于 PRD v2.6 冻结，代码可直接硬编码：

- [x] 计数器阈值 `required_annotations_per_segment` = 5
- [x] 审核抽检比例 `review_sample_rate` = 10%
- [x] 聚合策略默认 `aggregation_strategy` = `max_confidence`
- [x] 集群大小 `cluster_segment_size` = 20，尾集群不补齐
- [x] claim 机制 → v2.6 废弃，改用集群级数据库独占写锁（`cluster_lock`，租约 10 分钟）
- [x] 审核员角色独立（`role = reviewer`），类似组长，独立于管理员和标注员
- [x] 离职状态机简化为 `active → frozen → resigned`，移除复职与匿名化独立状态
- [x] 分级决策升级链重写：≥3 种标签结果 → 审核员 → 3 管理员互盲投票 → 全不一致才升级超管

残留待定项（不阻塞 M0；详见 PRD v2.6 §10.2 与 `docs/tasks.md` §6）：

- [ ] `auto_tag_seq` 语义、自动保存 N/T 默认值、一键采纳默认状态等 PRD 残留待定项
- [ ] 任务流审核问题 Q1–Q12：置信度来源、10% 抽检语义、决策链兜底、有效数量、锁/推送行为、环境方案等
- [ ] 文档冲突清理：PRD 旧口径残留、旧 ADR 与 v2.6 冲突（T01 以 ADR-0006 取代处理）

冻结后如需变更任何冻结项，必须开新 PRD 版本并更新 glossary 与本文。
