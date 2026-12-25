# ADR-0011: 离线切片改用本机 GPU + FastAPI 服务（GPU_ID 环境变量，无 Redis 队列）

## 状态

Accepted（2026-12-24，用户要求：读取本地 GPU 编码加速切分；GPU 编号放 env；改为 FastAPI；先不加 Redis 队列）

## 背景

1. 当前切分实现由 Fastify 的 `videoSplitFile` 通过子进程调用本机 `ffmpeg`，编码器硬编码 `libx264`（CPU），`preset veryfast`、`crf 23`。
2. 本机有 NVIDIA GeForce RTX 3070 Ti Laptop GPU（8GB，驱动 610.47），ffmpeg 支持 `h264_nvenc`、`hevc_nvenc`、`av1_nvenc`；本机 Python 3.14 已安装 FastAPI 0.162 / uvicorn 0.54 / python-dotenv / httpx。
3. 用户明确要求：改为读取本地 GPU 编码并加速切分；**GPU 编号放在 env 环境变量中**；切片模块改为 **FastAPI**；**先不考虑 Redis 缓存队列**。未来真正切分时若 NVENC/NVDEC 成为瓶颈，再考虑加队列；读取图片/渲染如有服务端处理，也另按需加队列。
4. 权限、去重、命名和 `data_video` 是主业务真值，必须继续由 Fastify 主 API 负责；Python 只允许存在 `services/inference`（ADR-0004 语言边界）。

## 决策

### 1. FastAPI 服务只做 GPU 编码

- 新增 `services/inference/main.py`（Python/FastAPI），位于唯一允许 Python 的 `services/inference` 目录；原先规划的 PyTorch 批量推理仍留待后续，本次先提供 GPU 离线切片接口。
- 接口：
  - `GET /health` → `{status, service, gpu_id, encoder: h264_nvenc, decoder: cuda}`
  - `POST /api/split-clip` → JSON `{input_path, output_path, start_seconds, duration_seconds}`。服务校验参数与路径后，以 ffmpeg NVDEC (`-hwaccel cuda -hwaccel_device GPU_ID`) 解码、NVENC (`h264_nvenc -gpu GPU_ID`, `preset p4`, `tune hq`, `rc vbr`, `cq 23`, `b:v 0`) 重编码 H.264/AAC，写到输出路径，返回耗时。
- **GPU 编号**：环境变量 `GPU_ID`（默认 `0`，从 0 开始）；可复制 `services/inference/.env.example` 为 `.env` 后修改；重启 FastAPI 生效。可选 `FFMPEG_BIN`、`GPU_SPLIT_CLIP_TIMEOUT_SECONDS`（默认 300s）。
- 单进程仅一个 `asyncio.Lock` 串行执行；**不引入 Redis/消息队列**。主 API 仍保持单活动任务；并发扩容/远程队列待后续。

### 2. Fastify 保持编排边界

- `splitVideoFile` 继续在 Fastify 中完成：操作者 `can_import_split` 校验、ffprobe 时长、SHA-256、源文件名时间戳、去重（源哈希12位+`pet_size`+`segment_seconds`）、命名、临时目录、移动正式目录、事务写 `data_video`。
- 单段编码从本地调用 `ffmpeg` 改为向 FastAPI 发 HTTP 请求（Node 内置 `fetch`，带 315s 超时），逐段串行；每段成功后继续触发原有 `onProgress`，所以前端进度仍正常。FastAPI 不可用 → 任务标记失败（`GPU_SPLIT_UNAVAILABLE` / `GPU_SPLIT_FAILED`），无 CPU 回退。
- 主 API 新环境变量 `GPU_SPLIT_URL`（默认 `http://127.0.0.1:8001`，`.env.example` 已加）；不新增数据库字段/迁移，`data_video` 仍 8 列。
- 根 `pnpm dev` 以 concurrently 三进程启动 api / web / inference；单独启动可用 `pnpm dev:inference`。`services/inference/requirements.txt` 记录 `fastapi`、`uvicorn`、`python-dotenv`。

## 备选方案

- **只在 TS 中改用 `h264_nvenc`**：改动最小，但用户明确要求改为 FastAPI 模块，以便后续把切分放到算力服务器；未采用。
- **加 Redis/Celery/RQ 队列**：当前为单机单活动任务，用户明确先不加；待真正规模化或远程多任务成为瓶颈时再立 ADR。
- **FastAPI 直接写 `data_video`/处理登录**：会让业务真值、权限、事务跨语言分裂；未采用，保持 Fastify 掌握数据库写权限。
- **保留 CPU 回退**：可兼容无 GPU 机器，但会掩盖 GPU 配置错误且不满足“读取本地 GPU 加速”的当前要求；本轮未实现 CPU 回退。

## 后果

- 当前切分依赖本机 NVIDIA GPU、驱动、支持 NVENC/NVDEC 的 ffmpeg；FastAPI 必须运行（`pnpm dev` 已包含；单独跑 API 测试前需先启动 `pnpm dev:inference` 或 FastAPI 服务）。没有 GPU/驱动时任务会失败并给出错误信息。
- 已验证 NVDEC+NVENC 在本机 RTX 3070 Ti 可用；`h264_nvenc` 输出时长、画面帧率/AAC 音频均通过测试；输出画质/体积与 libx264 的长期对比未做基准。
- 当前 FastAPI 与 Fastify 同机、共享本地文件路径；未来放到独立算力服务器时，需要共享存储/对象存储、内网鉴权、持久任务状态/队列与进程重试，另行设计。
- 此决策在语言边界上把 `services/inference` 从“仅 PyTorch 批量推理规划”扩展为“Python GPU 媒体/推理服务”；仍符合“Python 只能在 `services/inference`、主链路 TypeScript”的边界（对 ADR-0004 的职责范围做补充，非推翻）。
- 关联测试：API 全量 **33 passed**（切分/上传路径均已改走 GPU FastAPI）；无头 Edge 导入 E2E **24 项通过**；真实用户已切分的 185 行 `data_video` 保留未动。
