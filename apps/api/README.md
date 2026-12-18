# api
> 状态：规划中（尚未实现，当前为空）

## 目的
Node + TypeScript 业务 API 服务：前端所有业务请求的唯一后端入口，负责鉴权、任务/集群分配、标注读写、计数、导出。

## 当前内容
- （空，尚未创建任何代码）

## 规划内容
- 鉴权与会话（M3）、集群领取与租约/锁（M4）、标注草稿与提交（M5）、计数与结算数据（M7）、labels_txt 导出
- PostgreSQL 主库访问（见 [ADR-0002](../../docs/adr/ADR-0002-postgresql-主库.md)）、Redis 锁与计数器支撑
- 共享类型来自 [../../packages/shared/](../../packages/shared/README.md)

## 入口文档
1. 模块 [M3 / M4 / M5 / M7](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)
2. [ADR-0002 PostgreSQL 主库](../../docs/adr/ADR-0002-postgresql-主库.md)（已就绪，2026-12-17）
3. 根 [AGENTS.md](../../AGENTS.md)

## 约束
- 只放 Node+TS 代码与配置；推理逻辑不进本目录（见 [../../services/inference/](../../services/inference/README.md)）
- 写库口径以 PRD 为准：DB 在线真值 + `labels_txt` 导出真值分区，不得直改他人标注
- 规划中，勿放无关文件
