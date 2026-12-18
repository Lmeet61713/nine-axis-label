# adr
> 状态：初始五篇 ADR 与术语表已就绪（2026-12-17）

## 目的
记录架构决策（Architecture Decision Record）：为什么选这个方案、放弃了什么、后果是什么。供 AI 与开发者在改动架构相关代码前快速对齐口径。

## 当前内容
- 以下五篇已创建（2026-12-17，均为 Accepted）：
  - [ADR-0001-monorepo-结构.md](ADR-0001-monorepo-结构.md)
  - [ADR-0002-postgresql-主库.md](ADR-0002-postgresql-主库.md)
  - [ADR-0003-单机docker部署与媒体直出.md](ADR-0003-单机docker部署与媒体直出.md)
  - [ADR-0004-语言边界.md](ADR-0004-语言边界.md)
  - [ADR-0005-多标注计数器与聚合策略.md](ADR-0005-多标注计数器与聚合策略.md)

## 规划内容
- 上述 0001~0005 五篇初始 ADR；后续随项目演进的重大决策（缓存策略、部署扩容、媒体存储等）陆续追加

## 入口文档
1. 根 [AGENTS.md](../../AGENTS.md) → 本目录
2. 当前需求背景见 [PRD v2.6](../PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)；各篇 ADR 正文保留其决策时的历史版本引用
3. 术语见 [glossary.md](../glossary.md)

## 约束
- **新增 ADR 规则**：编号顺延（下一篇 0006），文件名格式 `ADR-XXXX-短标题.md`，每篇含背景/决策/备选/后果
- 已 Accepted 的 ADR 不允许就地修改；需要变更时写新 ADR 并注明取代（Supersedes）旧篇，旧篇标注 Superseded
- ADR-0001~0005 写作于 v2.4/v2.5 时期，其中与 PRD v2.6 冲突的条款（备份、旧分级决策链、参数待确认、审核员角色等）将在开工前由 ADR-0006 取代，详见 [tasks.md](../tasks.md) §7
- 只放 Markdown；与需求无关的细节留在 PRD，与实现无关的取舍不在 ADR 展开
