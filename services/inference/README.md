# inference（Python GPU 服务）

> 状态：2026-12-24 新增 **GPU 离线切片 FastAPI 服务**（`main.py`）；2026-12-25 按用户决定保留为独立服务（不放到 apps/ 一级）；批量 PyTorch 推理仍为规划中。

## 当前内容

- `main.py`：FastAPI + Pydantic 服务，供主 Fastify API 调用做 GPU 切片：
  - `GET /health` → `{status, service: "nine-axis-gpu-split", gpu_id, encoder: "h264_nvenc", decoder: "cuda"}`
  - `POST /api/split-clip` → 请求 `{input_path, output_path, start_seconds, duration_seconds}`；用 ffmpeg `-hwaccel cuda -hwaccel_device GPU_ID`（NVDEC）+ `-c:v h264_nvenc -gpu GPU_ID -preset p4 -tune hq -rc vbr -cq 23 -b:v 0` + AAC 128k + `-movflags +faststart` 编码并写到指定临时路径，返回耗时。
  - 仅做媒体编码；不处理登录/权限、源哈希去重、命名、`data_video` 写入（仍由 Fastify 主 API 负责）。
  - 单进程 `asyncio.Lock` 串行；**不引入 Redis 队列**；无 CPU 回退。
- `requirements.txt`：`fastapi`、`uvicorn`、`python-dotenv`。
- `.env.example`：`GPU_ID`（默认 0，从 0 开始的 NVIDIA 设备编号）、可选 `FFMPEG_BIN`、`GPU_SPLIT_CLIP_TIMEOUT_SECONDS`（默认 300）。实际 `.env` 不入库。
- 后续规划：同目录未来可再加 PyTorch 批量推理（`inference_result`），但不得触碰人工标注写入/计数/鉴权；当前仅有 GPU 切片。

## 运行

在仓库根执行：

```powershell
python -m pip install -r services\inference\requirements.txt
pnpm dev:inference
# 或由根 pnpm dev 一并启动 api / web / inference
```

默认监听 `http://127.0.0.1:8001`；主 API 用环境变量 `GPU_SPLIT_URL` 调用（默认同地址，`apps/api/.env.example` 有示例）。需要本机 NVIDIA GPU、驱动、支持 `h264_nvenc` 的 ffmpeg；中文/空格路径可直接传。

## 边界

- 本目录是仓库唯一允许 Python 的目录（ADR-0004、ADR-0013）；`apps/` 保持纯 TypeScript 主链路（api / web / worker）。FastAPI 与 TS 后端物理/运行时解耦、可独立部署到算力服务器。
- 主 API 保留权威业务：权限校验、哈希去重、时间戳/命名、临时目录、`data_video` 事务写入；本应用不直接连接数据库。
- 当前主 API 与本服务同机共享本地文件路径；未来放到独立算力服务器时，需要共享存储/对象存储、内网鉴权、持久任务状态/队列与重试，另行设计。
- 语言边界、用户确认及历史取舍见 ADR-0011（GPU FastAPI）、ADR-0012（曾提升为 apps）、ADR-0013（回退到 services/inference）。

## 入口文档

1. [ADR-0013 GPU 切片服务回退到 services/inference](../../docs/adr/ADR-0013-GPU切片服务回退到services-inference.md)
2. [ADR-0011 GPU 离线切片 FastAPI 服务](../../docs/adr/ADR-0011-GPU离线切片FastAPI服务.md)
3. [ADR-0004 语言边界](../../docs/adr/ADR-0004-语言边界.md)
4. 根 [AGENTS.md](../../AGENTS.md) 与 [apps/api/README.md](../../apps/api/README.md)
