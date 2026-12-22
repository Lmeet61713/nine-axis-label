# shared
> 状态：已建立 `@nine-axis-label/shared` 包（2026-12-18）；当前导出冻结常量与角色枚举

## 目的
前后端共享包：常量、TS 类型、DTO 与纯函数，让 web / api / worker 引用同一份口径，是防止字段与状态机漂移的单一来源。

## 当前内容
- `src/constants.ts`：PRD v2.7 M0 冻结参数（硬编码、不从环境变量读取）
  - `REQUIRED_ANNOTATIONS_PER_SEGMENT = 5`
  - `REVIEW_SAMPLE_RATE = 0.1`
  - `AGGREGATION_STRATEGY = 'max_confidence'`
  - `CLUSTER_SEGMENT_SIZE = 20`
  - `LOCK_LEASE_MINUTES = 10`
  - `DATA_RETENTION_DAYS = 7`
  - `FROZEN_PARAMS` 汇总对象
- `src/roles.ts`：`ROLES = ['annotator', 'admin', 'super_admin']` 与 `Role` 类型（2026-12-20 用户决定取消 reviewer，见 ADR-0007）
- 构建输出 `dist/`（JS + `.d.ts`）；`apps/api` 通过 workspace 依赖引用

## 命令
```powershell
pnpm --filter @nine-axis-label/shared build
pnpm --filter @nine-axis-label/shared typecheck
```

## 规划内容（T03 起逐步补）
- 实体 DTO、状态机枚举、错误码、Zod schema（请求/响应校验）
- 不提前放未定业务结构；改动须先核对 PRD

## 入口文档
1. [PRD v2.7](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（实体表、状态机、字段定义为唯一口径）
2. [ADR-0006 首期技术栈](../../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)
3. [ADR-0007 三角色与计件账本口径](../../docs/adr/ADR-0007-三角色与计件账本口径.md)
4. 根 [AGENTS.md](../../AGENTS.md)、[任务流](../../docs/tasks.md)

## 约束
- 只放类型、常量与纯函数，不放带副作用的业务逻辑与数据库访问
- 冻结值必须与 PRD v2.7 §10.1/AGENTS §6 一致；变更冻结项须开新 PRD 版本
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
