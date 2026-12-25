# apps
> 状态：框架脚手架已就绪；`api` 已按 2026-12-22 五表最小核心 schema 重建数据库（旧 6 表作废）并完成开发登录/建号接口与离线切片编排；`web` 已完成品牌首屏、开发登录、内部首页三栏目骨架、个人主页与超管导入页；`worker` 仅骨架

## 目的
TypeScript 主链路的全部业务应用。前端工作台、后端 API、后台调度 worker 都在 `apps/` 下，是日常开发的主战场。

## 当前内容
- [web/](web/README.md) —— Vue 3 + Element Plus 前端（品牌首屏 `/`、开发登录 `/login`、内部首页三栏目骨架 `/app`、旧脚手架 `/scaffold`；实际标注/管理页面待建）
- [api/](api/README.md) —— Fastify 5 + TS 业务 API（`/api/health`、`/api/meta`、开发登录/退出/me 与超管建号接口；当前五表最小核心 schema 已落地，数据/标注业务接口待建）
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
- **语言边界**：本目录只允许 TypeScript；Python（GPU 切片 FastAPI、后续推理）一律放 [../services/](../services/README.md)（ADR-0013 已恢复原边界）
- 各应用间不直接 import 对方内部代码，跨应用复用走 packages/shared
- 数据库（T03 起）：本机 PostgreSQL 16 + Prisma，不用 Docker
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
