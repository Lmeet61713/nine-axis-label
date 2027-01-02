# inference（Python GPU 服务）

> 状态：2026-12-24 新增 **GPU 离线切片 FastAPI 服务**（`main.py`）；2026-12-25 按用户决定保留为独立服务（不放到 apps/ 一级）；**2027-01-02 新增音频 `audio_dog` CLI 包**（Phase 0 + `segment` embedding-only 候选切分）：不启动 HTTP 服务、不直接接数据库；由 Node 音频工作台以子进程调用并写 `data_audio`。音频两表/API 页面已实现候选框架，五票/管理员终判/正式阈值尚未实现。批量 PyTorch 推理服务仍为规划中。

## 当前内容

- `main.py`：FastAPI + Pydantic 服务，供主 Fastify API 调用做 GPU 切片：
  - `GET /health` → `{status, service: "nine-axis-gpu-split", gpu_id, encoder: "h264_nvenc", decoder: "cuda"}`
  - `POST /api/split-clip` → 请求 `{input_path, output_path, start_seconds, duration_seconds}`；用 ffmpeg `-hwaccel cuda -hwaccel_device GPU_ID`（NVDEC）+ `-c:v h264_nvenc -gpu GPU_ID -preset p4 -tune hq -rc vbr -cq 23 -b:v 0` + AAC 128k + `-movflags +faststart` 编码并写到指定临时路径，返回耗时。
  - 仅做媒体编码；不处理登录/权限、源哈希去重、命名、`data_video` 写入（仍由 Fastify 主 API 负责）。
  - 单进程 `asyncio.Lock` 串行；**不引入 Redis 队列**；无 CPU 回退。
- `requirements.txt`：`fastapi`、`uvicorn`、`python-dotenv`。
- `.env.example`：`GPU_ID`（默认 0，从 0 开始的 NVIDIA 设备编号）、可选 `FFMPEG_BIN`、`GPU_SPLIT_CLIP_TIMEOUT_SECONDS`（默认 300）。实际 `.env` 不入库。
- `audio_dog/`（2027-01-02）：独立 Python 包 + 最小 vendored BEATs 代码，提供 `verify-assets`/`analyze`/`pairwise`/`score-refs` 与新增 `segment` CLI。Phase 0 命令输出 base/tuned 768 维 embedding、门控/四分类、临时参考 raw cosine/`(S+1)/2` 映射；`segment` 只用 embedding（不用门控/分类输出）、base/tuned 分开、文件夹/文件输入不读 CSV、阈值/区间可调、逐窗分数缓存；加载 `model_data/audio_model` 的 10 项资产并 SHA 校验；不设置正式阈值、不访问数据库、不写人工标注。详见 [audio_dog/README.md](audio_dog/README.md)、[音频 PRD v0.3](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md)、[ADR-0031](../../docs/adr/ADR-0031-音频两表与候选区间切分.md)。
- `requirements-audio.txt`：CPU 依赖（`torch==2.7.1+cpu`、`torchaudio==2.7.1+cpu`、`numpy`、`soundfile`、`av`），只装到独立 venv（如 `runtime-data/audio-poc/venv`），不混入 GPU 切片依赖。
- `requirements-audio-gpu.txt`：GPU 音频依赖（`torch==2.7.1+cu128`、`torchaudio==2.7.1+cu128`、`numpy`、`soundfile`、`av`），实测装到独立 `runtime-data/audio-gpu/venv`（RTX 3050 Laptop 4GB、驱动 610.91；CUDA 可用）。API 默认使用该 GPU venv，CUDA 不可用明确失败、不静默回退；两个 venv 均不入库。
- 后续规划：同目录未来可再加 PyTorch 批量推理（`inference_result`），但不得触碰人工标注写入/计数/鉴权；当前为 GPU 切片 + 音频 `audio_dog`（候选切分由 API 子进程调用）。

## 运行

在仓库根执行：

```powershell
python -m pip install -r services\inference\requirements.txt
pnpm dev:inference
# 或由根 pnpm dev 一并启动 api / web / inference
```

默认监听 `http://127.0.0.1:8001`；主 API 用环境变量 `GPU_SPLIT_URL` 调用（默认同地址，`apps/api/.env.example` 有示例）。需要本机 NVIDIA GPU、驱动、支持 `h264_nvenc` 的 ffmpeg；中文/空格路径可直接传。

### 音频 `audio_dog`（2027-01-02，不并入 `pnpm dev`）

- CPU：在独立 venv 中安装 `requirements-audio.txt`（如 `runtime-data/audio-poc/venv`）；GPU：安装 `requirements-audio-gpu.txt` 到独立 `runtime-data/audio-gpu/venv`（实测 cu128）。
- 设置 `PYTHONPATH=services\inference`，运行 `python -m audio_dog verify-assets|analyze|pairwise|score-refs`（Phase 0 兼容）或 `segment <文件或文件夹...> --spaces base,tuned --low-threshold ... --high-threshold ... --min-interval-ms ... --max-interval-ms ... --references-manifest ... --scores-cache-dir ... --device cuda|cpu`；完整命令、参数、缓存与 JSON 契约见 [audio_dog/README.md](audio_dog/README.md)。
- Node 音频工作台（`apps/api/src/audio/`、`/app/audio`）以子进程调用 `segment` 并写 `data_audio`；模型推理不在 Fastify 进程内，`audio_dog` 不直接接数据库、不写人工标注。真实文件夹/视频只读、不写入仓库；正式 10 条参考音频未提供，临时参考结果不得用于阈值校准，默认 0.40/0.70 仅为经验值。
- 本机 GPU 实测：RTX 3050 4GB、2 段真实视频（9.728s、170.24s）冷缓存约 9.5–11.2s，170s 前向约 2.02s，显存峰值约 789 MiB；仅单任务验证，不代表生产线并发。

## 边界

- 本目录是仓库唯一允许 Python 的目录（ADR-0004、ADR-0013）；`apps/` 保持纯 TypeScript 主链路（api / web / worker）。FastAPI 与 TS 后端物理/运行时解耦、可独立部署到算力服务器。
- 主 API 保留权威业务：权限校验、哈希去重、时间戳/命名、临时目录、`data_video` 事务写入；本应用不直接连接数据库。
- 当前主 API 与本服务同机共享本地文件路径；未来放到独立算力服务器时，需要共享存储/对象存储、内网鉴权、持久任务状态/队列与重试，另行设计。
- 语言边界、用户确认及历史取舍见 ADR-0011（GPU FastAPI）、ADR-0012（曾提升为 apps）、ADR-0013（回退到 services/inference）。

## 入口文档

1. [ADR-0013 GPU 切片服务回退到 services/inference](../../docs/adr/ADR-0013-GPU切片服务回退到services-inference.md)
2. [ADR-0011 GPU 离线切片 FastAPI 服务](../../docs/adr/ADR-0011-GPU离线切片FastAPI服务.md)
3. [ADR-0030 音频 Phase 0 嵌入实验与模型资产入库](../../docs/adr/ADR-0030-音频Phase0嵌入实验与模型资产入库.md)、[ADR-0031 音频两表与候选区间切分](../../docs/adr/ADR-0031-音频两表与候选区间切分.md)、[音频 PRD v0.3](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.3.md)
4. [ADR-0004 语言边界](../../docs/adr/ADR-0004-语言边界.md)
5. 根 [AGENTS.md](../../AGENTS.md) 与 [apps/api/README.md](../../apps/api/README.md)
