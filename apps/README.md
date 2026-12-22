# apps
> 状态：框架脚手架已就绪；`api` 已按 2026-12-22 五表最小核心 schema 重建数据库（旧 6 表作废）；`web` 为脚手架+演示页，`worker` 仅骨架

## 目的
TypeScript 主链路的全部业务应用。前端工作台、后端 API、后台调度 worker 都在 `apps/` 下，是日常开发的主战场。

## 当前内容
- [web/](web/README.md) —— Vue 3 + Element Plus 标注工作台与管理端（脚手架首页已通）
- [api/](api/README.md) —— Fastify 5 + TS 业务 API（`/api/health`、`/api/meta` 已通；当前五表最小核心 schema 已落地，业务接口待建）
- [worker/](worker/README.md) —— 后台调度 worker（仅占位骨架；T06 起接入）

## 技术栈与约定
- 前端：Vue 3 + Vite + TypeScript + Element Plus + Vue Router + Pinia + Axios
- 后端：Fastify 5 + TypeScript + Zod
- 共享 DTO 与常量来自 [../packages/shared/](../packages/shared/README.md)
- 详见 [ADR-0006](../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)、[任务流](../docs/tasks.md)

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)（语言边界硬规则）
2. [PRD v2.7](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（模块 M3~M5、M7、M11、M12、M15）
3. [ADR-0004 语言边界](../docs/adr/ADR-0004-语言边界.md)、[ADR-0006](../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)

## 约束
- **语言边界：本目录只允许 TypeScript**；Python 一律放 [../services/](../services/README.md)
- 各应用间不直接 import 对方内部代码，跨应用复用走 packages/shared
- 数据库（T03 起）：本机 PostgreSQL 16 + Prisma，不用 Docker
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
