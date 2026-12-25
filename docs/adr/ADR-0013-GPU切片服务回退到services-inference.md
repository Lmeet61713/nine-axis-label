# ADR-0013: GPU 切片服务回退到 `services/inference`

## 状态

Accepted（2026-12-25，用户确认：FastAPI 与 TS 后端解耦、服务器部署也解耦，回退到此前位置）

## 背景

1. 2026-12-24 用户曾要求 GPU FastAPI 至少与 api / web / worker 同级，因此 ADR-0012 将其从 `services/inference` 迁到 `apps/gpu-split`。
2. 之后说明：FastAPI 使用 Python/FFmpeg/CUDA，主 API 是 Node/Fastify；两者 runtime、依赖和部署环境不同，独立成服务可把媒体编码放到算力服务器，也便于整体作为模块接入别人系统。用户回复：“你说的对，这一点确实是我没考虑到，FastAPI和TS的后端解耦，同时服务器部署也解耦，回退回来吧。”
3. 因此需要撤销 ADR-0012 的目录/层级调整，同时保留 GPU FastAPI 全部功能（NVDEC+NVENC、`GPU_ID`、无 Redis 队列、主 API 通过 HTTP 调用）。

## 决策

1. 将 FastAPI 应用文件从 `apps/gpu-split/` 移回 **`services/inference/`**：`main.py`、`requirements.txt`、`.env.example`、`README.md`；删除 `apps/gpu-split` 目录。`apps/` 恢复为仅 TypeScript 主链路应用（api / web / worker）。
2. 根 `package.json`：
   - `dev` 的第三进程恢复为 `inference`，命令 `pnpm dev:inference`；
   - `"dev:inference": "python -m uvicorn main:app --app-dir services/inference --host 127.0.0.1 --port 8001"`；
   - `dev:gpu-split` 保留为兼容别名（转 `pnpm dev:inference`）。
3. 语言边界恢复 ADR-0004：Python 仅允许存在于 `services/inference`（本阶段承载 GPU FastAPI 切片，后续可加 PyTorch 推理）；`apps/` 禁止 Python。AGENTS、apps/README、services/inference/README、API/root/docs README 同步更新。
4. 不改：HTTP 接口（`GET /health`、`POST /api/split-clip`）、`GPU_ID` 环境变量（现在读取 `services/inference/.env`）、端口 8001、`GPU_SPLIT_URL` 默认值、Fastify 权限/去重/命名/`data_video` 写入、无 Redis/CPU 回退。ADR-0012 的该部分被本 ADR 取代；ADR-0011 的目录位置恢复有效。

## 备选方案

- **维持 apps/gpu-split**：用户已确认应回退；未采用。
- **可配置两处目录**：会造成维护歧义和重复应用；未采用。

## 后果

- 项目结构与 ADR-0004 一致：主链路 TS 在 `apps/`；Python GPU 服务在 `services/inference`。部署仍独立进程/独立 GPU 环境，可整体替换为算力服务器。
- 现有 FastAPI 服务已从 `services/inference` 重新启动，8001 `/health` 正常；API 3000 / Web 5173 与用户数据（185 行 `data_video`）未受影响。
- 之前 2026-12-24 的播放基准结果与用户数据保持记录；本决策只回退目录层级，不回退 GPU/去重/网页功能。
