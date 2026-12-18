# shared
> 状态：规划中（尚未实现，当前为空）

## 目的
前后端共享包：DTO、TS 类型与常量，让 web / api / worker 引用同一份口径，是防止字段与状态机漂移的单一来源。

## 当前内容
- （空，尚未创建任何代码）

## 规划内容
- 标签 schema 常量（标签配置、分段结构）
- 状态机枚举：集群与分段状态流转（`in_pool → counting → aggregating → pending_review → export_ready` 等）
- 实体 DTO：cluster / segment / annotation / annotation_count_ledger / inference_result 等
- 共享校验工具与错误码

## 入口文档
1. [PRD v2.6](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)（实体表、状态机、字段定义为唯一口径）
2. 根 [AGENTS.md](../../AGENTS.md)

## 约束
- 只放类型、常量与纯函数，不放带副作用的业务逻辑与数据库访问
- 字段与枚举改动须先核对 PRD；与 PRD 不一致时以 PRD 为准
- 规划中，勿放无关文件
