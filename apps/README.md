# apps
> 状态：规划中（尚未实现；三个子目录均为规划中，本 README 仅作导航）

## 目的
TypeScript 主链路的全部业务应用。前端工作台、后端 API、后台调度 worker 都在 `apps/` 下，是日常开发的主战场。

## 当前内容
- [web/](web/README.md) —— Vue3+TS 标注工作台与管理端（规划中）
- [api/](api/README.md) —— Node+TS 业务 API 服务（规划中）
- [worker/](worker/README.md) —— 调度 worker（规划中）

## 规划内容
- 三个应用均为独立可构建的 TS 工程；共享 DTO 与类型来自 [../packages/shared/](../packages/shared/README.md)
- 依赖与构建细节见 ADR-0001（monorepo 结构，已就绪），后续按需补入各子目录 README

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)（语言边界硬规则）
2. [PRD v2.6](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)（模块 M3~M5、M7、M11、M12、M15）
3. [ADR-0004 语言边界](../docs/adr/ADR-0004-语言边界.md)（已就绪，2026-12-17）

## 约束
- **语言边界：本目录只允许 TypeScript**；Python 一律放 [../services/](../services/README.md)
- 各应用间不直接 import 对方内部代码，跨应用复用走 packages/shared
- 规划中，勿放无关文件；新建文件前先读对应子目录 README 的约束
