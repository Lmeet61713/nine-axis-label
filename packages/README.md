# packages
> 状态：规划中（尚未实现；子目录规划中，本 README 仅作导航）

## 目的
monorepo 内跨应用共享的代码包。凡是 web、api、worker 都要用的 DTO、类型、常量，统一放这里，避免三处各自定义后口径漂移。

## 当前内容
- [shared/](shared/README.md) —— 前后端共享 DTO、类型、常量（规划中）

## 规划内容
- 随 monorepo 结构定稿（ADR-0001，已就绪）可能新增构建工具、配置等共享包；新增包须同步更新本索引

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)
2. [PRD v2.6](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)（实体、状态机、字段口径）

## 约束
- 只允许 TypeScript；包之间不相互依赖业务应用代码
- 规划中，勿放无关文件
