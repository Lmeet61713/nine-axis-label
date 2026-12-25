# ADR-0009: 离线视频切分的 data_video 表与网页导入边界

## 状态

Accepted（2026-12-23，用户批准方案并指定表名 `data_video` 与最小字段集）

## 背景

1. 用户要求超管在“权限总览 → 数据导入与切分”里操作：上传 MP4，选择本地输出文件夹，按 1–10 秒/段、小大体型切分，完成后直接检查数据库。
2. 早期方案只做了 CLI，且误把“切分好了也不急着前端渲染”理解成不做前端入口，导致卡片不可点击；用户明确纠正：**流程必须由超管在页面里操作，AI 不应替用户切真实视频**；切好的切片暂不需要页面渲染/播放器。
3. 用户进一步指定：新增表名 **`data_video`**，只放自增主键、原始未切分视频名 `raw_video`、开始/结束秒数、文件路径、URL、`pet_size`、`segment_seconds`，其余字段先不要。
4. 现有五表没有视频切片位置；`data` 表继续留给后续标注素材（`txt_id`/`source_table`/`start_ms`/`end_ms`/`video_url`），不把离线切片混入其中。

## 决策

### 1. 新增第六张表 `data_video`，字段严格按最小集

| 字段 | 类型 / 约束 | 含义 |
|---|---|---|
| `video_id` | `SERIAL PRIMARY KEY` | 自增主键 |
| `raw_video` | `VARCHAR(255) NOT NULL`，非空白 CHECK | 原始未切分视频文件名 |
| `start_seconds` | `DOUBLE PRECISION NOT NULL`，CHECK `>= 0` | 切片在源视频内的开始秒数 |
| `end_seconds` | `DOUBLE PRECISION NOT NULL`，CHECK `> start_seconds` | 结束秒数；正常段等于下一段 `start_seconds`，尾段为源视频实际时长 |
| `file_path` | `TEXT NOT NULL`，非空白 CHECK | 切片在本机的绝对路径 |
| `url` | `TEXT NOT NULL`，非空白 CHECK | 切片 URL（默认 `file://` 绝对 URL；可配置前缀） |
| `pet_size` | `VARCHAR(8) NOT NULL`，CHECK `small`/`large` | 宠物体型，决定文件名前缀 `small_` / `large_` |
| `segment_seconds` | `INTEGER NOT NULL`，CHECK 1–10 | 窗口秒数 |

- 不加 `created_at`、`updated_at`、任务状态、操作者等字段（用户：“多余的字段先不要”）。
- 不建 `video_import_job` 任务表；原 `data`/`role`/`user`/`annotation_result`/`salary_counter` 五表不修改。
- 迁移：`apps/api/prisma/migrations/20261223082000_add_data_video/`，含 `down.sql`。

### 2. 切片文件与命名

- 命名：`{small|large}_{sha256前12位}_{源视频文件名14位时间戳}_{0001递增}.mp4`。
- 源时间戳优先取原视频文件名中的 `YYYYMMDDHHmmss`，缺失才回退文件修改时间；时间基准不是任务开始时间，两个同一天视频各用自身时间戳、各自从 0001 开始。
- 输出目录由超管在页面填写（服务器本机绝对路径）；原视频不上传保存到数据库，临时上传文件在任务结束后清理；媒体文件不进仓库。
- 同一输出目录目标文件已存在，或 `data_video.file_path` 已记录相同路径时拒绝本次切分。

### 3. 网页 + HTTP 接口，任务状态仅在内存

- 权限总览中对 `can_import_split=true` 的「数据导入与切分」卡片链接到 `/app/data/import`；其他角色无入口、后端 403。
- `POST /api/video-imports` 接收 multipart（`file`、`outputDir`、`segmentSeconds`、`petSize`），仅 `can_import_split` 可用；立即返回 202 jobId。
- 后台在 API 进程内串行执行 ffmpeg 逐段转码（1–10 秒，libx264/AAC），每完成一段更新内存进度；全部成功后移入正式目录并事务写 `data_video`，失败清理并标记 failed。
- `GET /api/video-imports/:jobId`、`GET /api/video-imports/current` 返回内存任务状态（queued/processing/completed/failed、processed/total、错误）。
- **任务状态不持久化**：不额外发明细表；API 重启后未完成任务的状态丢失，已成功写入的 `data_video` 行/文件保留。本期不提供断点续跑/任务历史；后续有需要再单独审阅任务表。
- 页面仅显示上传、进度、成功/失败摘要；不做视频播放、缩略图、切片列表渲染（后续再接）。现有 CLI 保留为开发辅助，走同一 `videoSplitFile` 服务层并同样写 `data_video`。

## 备选方案

- **只做 CLI（已否决）**：无法满足超管在页面点击入口、上传、查看进度的业务流；AI 在终端执行也不符合产品权限路径。
- **新增 `video_import_job` 任务表（本期不采纳）**：持久化进度更稳，但用户明确只要 `data_video` 的这些字段且“多余字段先不要”；本期用内存进度即可，之后若需要任务历史/重启恢复再单独 ADR。
- **同步长请求直接切分**：实现最简单，但 1–10 秒会切出较多片段，请求可能持续数十秒到数分钟且无进度；采用内存任务 + 短轮询改善体验。
- **继续写旧 `data` 表**：与用户指定的 `data_video` 不符，也把离线切片和标注素材混在一起。

## 后果

- 当前数据库表：`role`、`user`、`data`、`annotation_result`、`salary_counter`、`data_video`（第六张，2026-12-23 新增）。
- 任务状态只活在 API 进程内存：刷新页面可重新获取当前任务（同进程）；API 重启会丢未完成进度，用户需重新上传/切分，但不会产生半批 `data_video` 记录。
- 测试需覆盖：权限 401/403、参数校验、真实 ffmpeg 小视频上传→进度→完成→`data_video` 行/文件、失败清理、`data_video` 字段与 CHECK。用户给的 177 秒视频仅由用户在页面真实试切，测试不得使用。
- 后续若需历史任务、断点续跑、视频播放/媒体直出、对象存储、`data` 与 `data_video` 衔接，按新需求另行设计。
