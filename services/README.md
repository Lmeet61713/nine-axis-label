# services
> 状态：`services/inference` 已有 Python 代码（2027-01-02 更新）：GPU 离线切片 FastAPI（`main.py`）与音频 Phase 0 本地嵌入/相似度 CLI 包（`audio_dog/`）；仍不接入主数据库、不承载音频标注上线服务。

## 目的
独立于 TS 主链路的服务目录。当前推理服务一处，是**整个仓库唯一允许 Python 的地方**（语言边界见 ADR-0004）。

## 当前内容
- [inference/](inference/README.md) —— GPU 离线切片 FastAPI 服务（`main.py`，被 API 调用）+ 音频 Phase 0 本地 CLI（`audio_dog/`，仅实验/校准，不启 HTTP、不接 DB）；模型资产/CC0 样例在仓库根 `model_data/audio_model`、`model_data/audio_samples`。

## 规划内容
- 如后续出现其他独立服务，先过 ADR 论证语言与边界，再落目录并更新本索引

## 入口文档
1. [ADR-0004 语言边界](../docs/adr/ADR-0004-语言边界.md)（已就绪，2026-12-17）
2. 模块 [M9 独立 Python 批量推理模块](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)
3. 根 [AGENTS.md](../AGENTS.md)

## 约束
- **语言边界：仅本目录允许 Python**；apps/ 与 packages/ 一律 TypeScript
- 服务间通过任务表/消息协作，不直接读写对方数据库表
- 规划中，勿放无关文件
