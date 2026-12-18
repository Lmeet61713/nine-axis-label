# ADR-0001: 采用 pnpm Monorepo 组织前后端与推理服务代码

## 状态

Accepted（2026-12-17）

## 背景

本项目是将单机桌面标注工具重构为 Web 系统的工程，团队 ≤10 人同时在线、用户规模封顶 10 人，无高并发要求（PRD v2.4 §1.1、§1.2）。技术形态天然存在三类代码：

1. 前端：Vue3 + TypeScript（标注工具台、管理端、个人应用）；
2. 后端：Node + TypeScript 业务 API 与异步调度（鉴权、任务 / 集群 / 锁、计数、聚合、审核、导出）；
3. 推理：Python / PyTorch 独立批量推理模块（PRD 明确 Python 仅作为独立推理模块，主后端不 import torch，见 §1.2 语言边界、ON-08）。

标注 payload、状态机枚举（如分段审核计数状态机 `in_pool`…`review_failed`）、PRD 第七节字段清单需要在前后端之间保持一致。若前后端各自建仓，类型契约靠口头或文档同步，改一处漏一处的风险随人数增长线性上升；若全部塞进单包，TS 与 Python 的边界很快会被脚本、公共函数模糊化。团队规模小，仓库治理成本必须可控。

## 决策

采用 **pnpm monorepo**，目录结构如下：

```
nine-axis-label/
├── apps/
│   ├── web/        # Vue3 + TS 前端：标注工具台、管理端、个人应用、教学页
│   ├── api/        # Node + TS 业务 API：鉴权、任务/集群/锁、计数账本、聚合、审核抽检、导出、审计
│   └── worker/     # Node + TS 异步 worker：租约超时回收、自动推送候选检查与预占、
│                   #   接近完成/完成封存触发、计数满触发聚合、抽检批次生成、备份任务
├── packages/
│   └── shared/     # 前后端共享：DTO、状态机枚举、PRD 第七节字段契约、zod/类型定义
└── services/
    └── inference/  # Python/PyTorch 独立推理服务（M9），通过 HTTP/队列与 api 交互
```

要点：

1. `packages/shared` 是唯一类型真值来源：状态机、label payload 结构、`required_annotations_per_segment` / `aggregation_strategy` / `review_sample_rate` 等参数契约均定义于此，`apps/web` 与 `apps/api` 只能引用不能复制。
2. `apps/worker` 独立于 `apps/api` 部署但共享同一套数据访问与类型包，避免把定时任务塞进 API 进程导致重启相互影响。
3. `services/inference` 不使用 pnpm workspace 的 JS 工具链，仅作为独立 Python 项目放在仓库内，边界用目录与 CI 规则锁死（详见 ADR-0004）。
4. CI 按 package 过滤执行（`pnpm -r --filter` 变更检测），避免 10 人团队每次提交全量构建。

## 备选方案

1. **单仓单包**（单个 package.json + 一个 src 目录）：前期最简单，无需 workspace 工具；但 TS 与 Python 代码混放，语言边界只能靠约定维持，前端复用后端工具函数会逐步发生，PRD 继承约束（主后端不 import torch）缺乏结构性保障。且 worker 与 api 难以独立部署。
2. **多仓（polyrepo）**：web、api、worker、inference 各自建仓。并行开发互不干扰、权限隔离干净；但 10 人规模下跨仓改动（改一个共享 DTO 需要同时改 2~3 个仓）协调成本高于收益，类型无法原子同步，版本对齐靠人。
3. **Nx / Turborepo 等任务编排工具**：能力更强，但对当前规模属于过度投资，pnpm workspace + 少量脚本即可满足。

## 后果

**正面：**

- 前后端共享 DTO 与状态机枚举原子变更，一次提交同步两端，契约漂移风险显著降低。
- 语言边界由目录结构物理隔离：TS 主链路在 `apps/` 与 `packages/`，Python 只出现在 `services/inference`，与 PRD §1.2 继承约束一致。
- worker 可独立重启 / 扩缩（单机部署下即独立容器），不拖累 API 进程。
- 仓库单一真值，代码评审、标签、发布均在同一处，10 人团队沟通成本最低。

**负面：**

- 引入 pnpm workspace 与包管理学习成本；CI 需要按包过滤否则构建时间随仓库增长。
- `packages/shared` 会成为热点文件，需要评审纪律约束其只放契约不塞业务逻辑。

**权衡：**

以一次性结构搭建成本（约半天 + CI 配置）换取语言边界的结构性保障与并行开发效率。相比单包方案，防住了「边界被约定慢慢侵蚀」这一更贵的后期成本；相比多仓方案，牺牲了仓库级权限隔离——10 人内部团队无此需求。

## 关联

- PRD v2.4 §1.2 继承约束（语言边界、部署形态）、§1.3 本期范围
- PRD v2.4 §四 模块边界（M1–M20 与本次目录映射）
- ON-08 独立 Python 推理模块、§5.4 批量推理流程
- ADR-0003（部署形态：api / worker / web 分容器）、ADR-0004（语言边界细则）
