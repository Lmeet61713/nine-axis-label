# scripts
> 状态：已有一个一次性脚本（`recut-pose-assets.mjs`）；其余规划中

## 目的
离线运维与数据处理脚本集合：切分、导出、导入等一次性或周期性操作，与在线业务代码分离。

## 当前内容
- `recut-pose-assets.mjs`（2027-01-01）：清理 `data_pose`/`data_video` 中 11 条 split-test 残留行（仅 `annotation_result` 为 0 时），再以超管身份调用 `/api/split-plans` 对同一份 `qiqi_large_20261228123023.csv` + 视频切出 3/4/5 秒数据到 `runtime-data/media/pose-assets/{3s,4s,5s}`；不打印密码/Cookie，保留现有 89 条 2 秒数据。
- `benchmark-annotation-writes.mjs`（2027-01-01）：DB 层对比 200 窗逐窗单条事务 vs 5 条批量事务的 P50/P95/总耗时（临时数据、结束清理、不动真实 227 窗）；实测结果记录在 `docs/性能记录-标注写入.md`。

## 规划内容
- 离线切分脚本 —— 视频切段、生成分段元数据
- 集群划分导出脚本 —— 按规则生成集群与候选池
- 数据导入脚本 —— 既有标注/labels_txt 数据入库迁移
- 后续运维脚本陆续追加并在本 README 登记

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)
2. [PRD v2.6](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)（离线处理相关口径）

## 约束
- **一次性 / 运维脚本放这里，不放业务逻辑**；会被在线链路复用的代码进 apps/ 或 packages/
- 脚本只操作数据与文件，不承载业务规则（规则以 PRD 与 apps/api 为准）
- 规划中，勿放无关文件；脚本语言随所属边界（TS 为主，涉推理的 Python 归 services/）
