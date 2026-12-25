# ADR-0012: GPU 切片 FastAPI 提升为 `apps/gpu-split` 一级应用

## 状态

Accepted（2026-12-24，用户指出整个项目以后会作为模块接入别人系统，GPU FastAPI 至少应与 api / web / worker 同级）

## 背景

1. ADR-0011 把 GPU 切片 FastAPI 放在 `services/inference`；用户质疑：为什么 FastAPI 不放在后端 API 里、要单独拿出来？并明确整个项目以后会作为一个模块接入别人的系统，它**最起码要与 `api`、`web`、`worker` 同级别**。
2. `services/inference` 原本是后续 PyTorch 批量推理的规划目录，不代表一级服务；把 GPU 切片放进去会让部署/模块边界误以为它是附属推理模块。实际上它是独立的 GPU 媒体服务，有独立 runtime、端口、GPU 依赖和语言。
3. 不能把 FastAPI 并进 `apps/api` 进程：Python/GPU 环境与 Node/Fastify 主 API 不同，主 API 还需保持权限、去重、数据库事务的唯一权威边界；但目录/服务层级上，它可以作为与 api/web/worker 并列的一级应用，由主 API 通过 HTTP 调用。

## 决策

1. 将 GPU 切片 FastAPI 从 `services/inference/` 迁到 **`apps/gpu-split/`**（与 api / web / worker 同级的一级应用）：
   - `apps/gpu-split/main.py`：FastAPI `GET /health`、`POST /api/split-clip`（NVDEC/NVENC、`GPU_ID`）、`requirements.txt`、`.env.example`、README。
   - 服务名/端口/接口/环境变量不变：`http://127.0.0.1:8001`，`GPU_ID` 默认 0，主 API `GPU_SPLIT_URL` 默认该地址；`data_video`、权限、去重仍由 Fastify 管理，没有 schema 变更。
2. **修订 ADR-0004 的目录边界**：`apps/` 一般仍是 TypeScript 主链路，但 **`apps/gpu-split` 是经用户确认的 Python/FastAPI 一级例外**；`services/inference` 回归为后续 PyTorch 批量推理规划目录（仍允许 Python）。除这两处外仍不新增 Python 落点。
3. 根 `package.json`：`dev` 第三进程名改为 `gpu-split`，使用 `pnpm dev:gpu-split`；新增 `"dev:gpu-split": "python -m uvicorn main:app --app-dir apps/gpu-split --host 127.0.0.1 --port 8001"`；保留 `dev:inference` 为兼容别名（内部转 `pnpm dev:gpu-split`）。
4. `services/inference/README.md` 恢复“规划中推理服务”说明并链接 `apps/gpu-split`；更新 apps/root/API/AGENTS/docs 等相关路径与说明。

## 备选方案

- **保留在 `services/inference`**：与“一级应用”的诉求不符，也让 GPU 媒体与后续推理职责混淆；未采用。
- **把 Python FastAPI 合并进 `apps/api` 进程**：会混用两套 runtime/依赖，影响主 API 稳定性，也削弱未来独立 GPU 算力服务器部署；未采用。
- **改写成 TypeScript 服务**：失去原有 FastAPI/Python GPU 生态（用户明确要 FastAPI）；未采用。

## 后果

- 项目顶层应用为 `apps/api`、`apps/web`、`apps/worker`、`apps/gpu-split`；`services/inference` 保留后续推理规划。后续整体作为模块接入别人系统时，`gpu-split` 可作为独立一级服务/容器交付。
- 运行命令改为 `pnpm dev:gpu-split` 或根 `pnpm dev`；FastAPI 现行进程已从新路径启动并 `/health` 正常，主 API 调用仍走 `127.0.0.1:8001`。
- 之前 `services/inference` 中的 GPU 切片文件已移走，旧路径不再提供服务；`apps/gpu-split` 的 README 已更新。
- 本次仅调整目录/一级服务归属，不改变 GPU 参数、Redis/队列决策与用户数据（185 行 `data_video` 保留）。
