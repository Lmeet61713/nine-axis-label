# worker
> 状态：最小 TypeScript 骨架（2026-12-18）；尚未启用任何后台任务

## 目的
后台调度 worker：不面向用户，后续承担集群锁租约过期回收、自动推送、聚合触发、离职 7 天注销扫描、操作日志清理等定时/事件任务。

## 当前内容
- `src/index.ts`：仅占位日志「worker 尚未启用，当前仅保留工程骨架」
- `package.json` / `tsconfig.json`：可 `typecheck` / `build` / `start` 的 TS 包；本轮不加入根 `pnpm dev` 并发启动

## 规划内容（按任务流）
- T06：集群锁租约过期回收（可注入 clock / 单次执行便于测试）
- T10：`aggregation_job` 消费与聚合触发
- T14：`frozen` 满 7 天 → `resigned` 定时扫描
- T15：超过 7 天的 operation 日志清理/归档
- 后续：自动推送触发、可观测性

## 入口文档
1. [PRD v2.7 §5.6 / §5.11 / §5.12](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)
2. 模块 M4 任务/集群锁服务、M15 自动推送与封存服务、M20 账号生命周期
3. [ADR-0006 首期技术栈](../../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)
4. 根 [AGENTS.md](../../AGENTS.md)、[任务流](../../docs/tasks.md)

## 约束
- 只放 Node+TS 代码与配置；M15 不得直接写 `annotation` 表，必须调用 M4 锁与既有服务口径
- worker 内不实现业务 API，HTTP 接口一律归 [../api/](../api/README.md)
- 设计上先保持 `src/index.ts` 可独立运行，待 T06 再引入运行循环
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
