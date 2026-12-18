# inference
> 状态：规划中（尚未实现，当前为空）

## 目的
独立 Python / PyTorch 批量推理服务：接收批量推理任务，加载模型，对分段执行推理并写回结果。

## 当前内容
- （空，尚未创建任何代码）

## 规划内容
- 批量推理任务消费、模型加载、GPU/CPU 推理、结果写回 `inference_result`
- 只写 `inference_result`，供前端参考与「一键采纳」候选；不参与登录、锁管理、工资计数
- 推理产物文件写 `assets/runs`，不落本目录

## 入口文档
1. 模块 [M9 独立 Python 批量推理模块](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)
2. [ADR-0004 语言边界](../../docs/adr/ADR-0004-语言边界.md)（已就绪，2026-12-17）
3. 根 [AGENTS.md](../../AGENTS.md)

## 约束
- 只放 .py 与其配置；**只写 `inference_result`，不碰人工标注 `annotation`**
- 本目录是仓库唯一允许 Python 的位置（见 [ADR-0004](../../docs/adr/ADR-0004-语言边界.md)）
- 规划中，勿放无关文件；模型权重与数据集不入库
