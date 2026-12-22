# AGENTS.md — 项目规则与项目地图

> 本文件是 AI 会话唯一入口。会话开始必读；修改本项目任何内容前先读完本文。
> 最后更新：2026-12-22 · 阶段：T01/T02 脚手架 + T03a 数据库连接 + **五表最小核心 schema 已按用户审阅重置落地**（旧 6 表/旧 T03b 计划已作废）+ **开发登录/三个过渡账号已完成**；下一步按五表核心推进角色工作台/超管建号界面、数据导入与切分、标注流程（每步先预告并等用户确认）

## 1. 项目一句话

将单机 PySide6 滑窗标注工具重构为可上线、≤10 人在线的犬类行为视频标注管理系统（2 秒分段、多人标注计数器离池、审核抽检、训练导出）。

关键口径速记：2 秒分段为标注单元 / 多人标注计数器满即离池（5（冻结））/ 审核抽检（10%（冻结））/ 聚合策略（max_confidence（冻结））/ ≤10 人在线 / PostgreSQL 唯一真值库 + Redis 辅助 / 单机 Docker 部署 + nginx/Caddy 媒体直出。

> **2026-12-22 阶段性重置**：用户审阅后决定先做核心最小 schema，后续再拓展兼容。旧 6 张账号表与旧 T03b-2/T03b-3 表清单全部作废；当前数据库只有五张核心业务表：`role`（角色+权限合并）、`user`、`data`、`annotation_result`、`salary_counter`。当前口径为“一人标注即完成、普通管理员仅可看标注员进度、超管全权限、薪资仅纯计数器”。与旧 PRD v2.7 多标注/审核/计件/集群/离职/审计等条款的冲突部分，当前阶段以 [ADR-0008](docs/adr/ADR-0008-首期五表最小核心模型.md) 与 [docs/数据模型对齐.md](docs/数据模型对齐.md) 为准；PRD 全文待后续业务恢复时统一升版。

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
- [ ] 下一步（按五表核心逐项预告并确认）：角色工作台/超管建号界面 → 数据导入与切分 → 标注 API/UI → 管理员按人权限/多人标注/审核/计件/离职/审计等按需扩展
- [ ] 旧 P0/P1 排期与 T04–T23 旧任务卡（5 人/审核/计件/集群/向量推理等）暂不作为当前实施依据，待 PRD 升版与用户重新确认

（按实际进展勾选维护：完成一项勾一项，不重写历史条目；新会话据此判断项目走到哪一步。）

## 3. AI 硬规则（违反即返工）

1. **语言边界**：主链路一律 TypeScript（`apps/web`=Vue3+TS、`apps/api`=Node+TS、`apps/worker`=Node+TS）；Python 仅允许存在于 `services/inference`（独立推理服务）；主后端禁止 import torch；不引入 C/C++ 媒体组件。详见 ADR-0004。
2. **真值口径**：PRD v2.7 是旧业务需求基线（`docs/PRD/`；v2.6 仅作历史保留）；**2026-12-22 起当前阶段的数据模型与实现口径以 ADR-0008 + `docs/数据模型对齐.md` 为准**；与旧 PRD 多标注/审核/计件/集群等条款冲突部分待 PRD 升版统一。旧口径中的数据库在线真值、`labels_txt` / `win_XXXXXX.txt` 训练导出真值、聚合结果与原始标注分区、禁止物理删除历史标注等原则在后续业务恢复时继续适用。
3. **目录约定**：代码只进 `apps/`、`packages/`、`services/`；一次性与运维脚本进 `scripts/`；文档进 `docs/`；权重、数据集、视频、日志、图等产物一律不进仓库。
4. **禁止事项**：不修改 `D:\Program Files\night_imu` 下任何文件（旧项目只读）；不把 `[待确认]` 参数当最终值写死。
5. **文档纪律**：新建任何文件夹必须同时写 README.md（渐进式披露）；重大架构 / 口径决策必须新增 ADR（编号顺延；Accepted 后修改需写新 ADR 取代并注明 Supersedes）；PRD 修订必须升版本号并写版本记录。
6. **会话收尾**：完成任务后更新受影响目录 README 的「当前内容」与本文第 2 节「当前阶段」；按全局规则追加 AI 工作日志（`C:\Users\Administrator\AI工作日志\<当天>.md`）。
7. **Git 指令由用户操控**：所有 git 指令（包括 `init`、`add`、`commit`、`push`、`pull`、`fetch`、`checkout`、`reset`、`branch` 等）仅由用户执行；AI 不得运行任何 git 命令（含只读的 `status` / `log` / `diff` / `remote` 等），只可产出文件变更与建议提交信息，由用户审核后自行提交与推送。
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
│   ├── web/                   # Vue3 + Element Plus 前端（脚手架已就绪）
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
5. **全局日志**：每完成任务按全局规则向 `C:\Users\Administrator\AI工作日志\<当天>.md` 追加 DSH 条目；会话开始先读当日日志避免重复劳动。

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
