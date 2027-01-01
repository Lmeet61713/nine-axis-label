# inference（Python GPU 服务）

> 状态：2026-12-24 新增 **GPU 离线切片 FastAPI 服务**（`main.py`）；2026-12-25 按用户决定保留为独立服务（不放到 apps/ 一级）；**2027-01-02 新增音频 Phase 0 本地 CLI 包（`audio_dog/`）**：仅离线校准/管线验证，不启动 HTTP 服务、不接数据库；音频表/API/页面尚未实现。批量 PyTorch 推理服务仍为规划中。

## 当前内容

- `main.py`：FastAPI + Pydantic 服务，供主 Fastify API 调用做 GPU 切片：
  - `GET /health` → `{status, service: "nine-axis-gpu-split", gpu_id, encoder: "h264_nvenc", decoder: "cuda"}`
  - `POST /api/split-clip` → 请求 `{input_path, output_path, start_seconds, duration_seconds}`；用 ffmpeg `-hwaccel cuda -hwaccel_device GPU_ID`（NVDEC）+ `-c:v h264_nvenc -gpu GPU_ID -preset p4 -tune hq -rc vbr -cq 23 -b:v 0` + AAC 128k + `-movflags +faststart` 编码并写到指定临时路径，返回耗时。
  - 仅做媒体编码；不处理登录/权限、源哈希去重、命名、`data_video` 写入（仍由 Fastify 主 API 负责）。
  - 单进程 `asyncio.Lock` 串行；**不引入 Redis 队列**；无 CPU 回退。
- `requirements.txt`：`fastapi`、`uvicorn`、`python-dotenv`。
- `.env.example`：`GPU_ID`（默认 0，从 0 开始的 NVIDIA 设备编号）、可选 `FFMPEG_BIN`、`GPU_SPLIT_CLIP_TIMEOUT_SECONDS`（默认 300）。实际 `.env` 不入库。
- `audio_dog/`（2027-01-02 音频 Phase 0）：独立 Python 包 + 最小 vendored BEATs 代码，提供 `verify-assets`/`analyze`/`pairwise`/`score-refs` CLI；加载 `model_data/audio_model` 的共享 BEATs + 活跃狗头 `dog-v2-beats6-20261209` + 门控，验证 10 项资产 SHA，输出 base/tuned 768 维 embedding、门控/四分类、临时参考 raw cosine/`(S+1)/2` 映射与 JSON/JSONL/CSV/耗时；不设置正式阈值、不访问数据库、不写人工标注；详见 [audio_dog/README.md](audio_dog/README.md) 与 [音频 Phase 0 报告](../../docs/音频Phase0-模型相似度实验.md)。
- `requirements-audio.txt`：音频 Phase 0 的独立 CPU 依赖（`torch==2.7.1+cpu`、`torchaudio==2.7.1+cpu`、`numpy`、`soundfile`、`av`），只装到独立 venv（如 `runtime-data/audio-poc/venv`），不混入 GPU 切片依赖。
- 后续规划：同目录未来可再加 PyTorch 批量推理（`inference_result`），但不得触碰人工标注写入/计数/鉴权；当前为 GPU 切片 + 音频 Phase 0 本地实验工具。

## 运行

在仓库根执行：

```powershell
python -m pip install -r services\inference\requirements.txt
pnpm dev:inference
# 或由根 pnpm dev 一并启动 api / web / inference
```

默认监听 `http://127.0.0.1:8001`；主 API 用环境变量 `GPU_SPLIT_URL` 调用（默认同地址，`apps/api/.env.example` 有示例）。需要本机 NVIDIA GPU、驱动、支持 `h264_nvenc` 的 ffmpeg；中文/空格路径可直接传。

### 音频 Phase 0（2027-01-02，不并入 `pnpm dev`）

在独立 venv 中安装 `services/inference/requirements-audio.txt` 后，设置 `PYTHONPATH=services\inference`，运行 `python -m audio_dog verify-assets|analyze|pairwise|score-refs`；完整命令、参数与输出契约见 [audio_dog/README.md](audio_dog/README.md)。该工具仅本地 CPU/可选 CUDA 实验使用，不得作为上线音频服务；真实视频只读、不写入仓库。正式 10 条参考音频未提供，临时参考结果不得用于阈值校准。

## 边界

- 本目录是仓库唯一允许 Python 的目录（ADR-0004、ADR-0013）；`apps/` 保持纯 TypeScript 主链路（api / web / worker）。FastAPI 与 TS 后端物理/运行时解耦、可独立部署到算力服务器。
- 主 API 保留权威业务：权限校验、哈希去重、时间戳/命名、临时目录、`data_video` 事务写入；本应用不直接连接数据库。
- 当前主 API 与本服务同机共享本地文件路径；未来放到独立算力服务器时，需要共享存储/对象存储、内网鉴权、持久任务状态/队列与重试，另行设计。
- 语言边界、用户确认及历史取舍见 ADR-0011（GPU FastAPI）、ADR-0012（曾提升为 apps）、ADR-0013（回退到 services/inference）。

## 入口文档

1. [ADR-0013 GPU 切片服务回退到 services/inference](../../docs/adr/ADR-0013-GPU切片服务回退到services-inference.md)
2. [ADR-0011 GPU 离线切片 FastAPI 服务](../../docs/adr/ADR-0011-GPU离线切片FastAPI服务.md)
3. [ADR-0030 音频 Phase 0 嵌入实验与模型资产入库](../../docs/adr/ADR-0030-音频Phase0嵌入实验与模型资产入库.md)、[音频 PRD v0.2](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md)
3. [ADR-0004 语言边界](../../docs/adr/ADR-0004-语言边界.md)
4. 根 [AGENTS.md](../../AGENTS.md) 与 [apps/api/README.md](../../apps/api/README.md)
