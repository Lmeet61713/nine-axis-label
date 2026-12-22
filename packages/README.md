# packages
> 状态：`shared` 已建立并导出冻结常量/角色（2026-12-18）

## 目的
monorepo 内跨应用共享的代码包。凡是 web、api、worker 都要用的 DTO、类型、常量，统一放这里，避免三处各自定义后口径漂移。

## 当前内容
- [shared/](shared/README.md) —— `@nine-axis-label/shared`：冻结常量与角色枚举（已可用）；DTO/Zod 随 T03+ 补齐

## 规划内容
- 随 monorepo 结构定稿（ADR-0001，已就绪）可能新增共享配置/工具包；新增包须同步更新本索引

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)
2. [PRD v2.7](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（实体、状态机、字段口径）
3. [ADR-0006](../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)、[任务流](../docs/tasks.md)

## 约束
- 只允许 TypeScript；包之间不相互依赖业务应用代码
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
