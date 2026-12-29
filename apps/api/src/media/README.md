# media（离线视频切分与导入任务）

> 状态：2026-12-23 实现离线视频切分第二版（超管网页导入 + `data_video` 表）；2026-12-27 增加姿态实验切片预览（读 `data_video` 的只读分组与 Range 媒体接口，ADR-0014）。

## 职责

- `videoSplit.ts`：离线视频切分核心服务。校验操作者 `can_import_split`、ffprobe 读时长、SHA-256 取 12 位短哈希、从源文件名取 14 位时间戳（缺失回退文件修改时间）、按 1–10 秒逐段 ffmpeg 转码、先写临时目录，成功后移入用户选择的输出目录并**事务写入 `data_video` 表**。去重键 = **hash12 + `pet_size` + `segment_seconds`**；哈希不新增列，从已入库 `file_path` 文件名的 `{petSize}_{hash12}_` 段读取；`sourceHash` 可由上传接口传入避免重复读取。
- `videoImportJobs.ts`：上传后的进程内任务队列。记录 queued/processing/completed/failed、processed/total、错误；串行执行，同一时间一个活动任务；**不落库/不持久化**，API 重启丢失未完成任务。
- `../routes/video-imports.ts`：`POST /api/video-imports`（multipart：`file`、`outputDir`、`segmentSeconds`、`petSize`；仅 `can_import_split`）——上传后先算源哈希并查重，同参数重复返回 `409 VIDEO_ALREADY_SPLIT`（不建任务、不建目录/切片/行）；`GET /api/video-imports/current` 与 `/api/video-imports/:jobId` 供页面轮询。
- `../scripts/import-video.ts`：本机 CLI 仍保留为开发辅助，与网页 API 走同一服务层并写 `data_video`。
- `poseGroups.ts` / `byteRange.ts`（2026-12-27）：姿态预览的纯函数——按 `(segment_seconds, pet_size)` 派生分组 key/排序/默认方案与参数成对校验；单段 HTTP Range 解析（`start-end`/`start-`/`-suffix`、越界截断、多段/非法 invalid）。
- `../routes/pose-clips.ts`（2026-12-27）：`GET /api/pose/clips`（只读 `data_video` 分组与条目；三身份 active 登录可读；不读 `data`、不写结果）与 `GET /api/pose/clips/:videoId/video`（Range 200/206/416 + HEAD，按 videoId 查 `file_path`，不接收路径、不泄露路径、不使用 `data_video.url` 的 `file://`）。

## 数据与命名

- 表 `data_video` 字段（2026-12-23 用户指定最小集）：`video_id`（SERIAL 自增 PK）、`raw_video`、`start_seconds`、`end_seconds`、`file_path`、`url`、`pet_size`、`segment_seconds`；无其它字段。
- 切片文件名：`{small|large}_{sha256前12位}_{源视频14位时间戳}_{0001递增}.mp4`；同一源视频内的序号从 0001 递增。正常段 `end_seconds = 下一段.start_seconds`，不足 N 秒的尾段 `end_seconds = 原视频实际时长`。
- `raw_video` 是原 MP4 文件名；`file_path` 是切片绝对路径；`url` 默认 `file://`，可用 `--url-prefix` 改写。
- **同参数去重**：同一源文件哈希12位 + 相同 `pet_size` + 相同 `segment_seconds` 再次上传返回 `409 VIDEO_ALREADY_SPLIT`；同源改秒数或体型允许（5 秒与 2 秒可分别切，建议各自输出目录）。
- 目标文件已存在或 `data_video.file_path` 已有记录仍拒绝，避免覆盖/重复入库。
- 先写输出目录内的临时目录，成功后再移动并写 `data_video`；失败清理临时/已移动文件。

## HTTP 上传与任务

- `@fastify/multipart` 10.x；上传临时文件保存在系统临时目录，任务结束后清理；最大单文件 2 GB。
- 任务状态只在 API 进程内存（`data_video` 无任务字段、不新增任务表）；任务对象有内存态 `errorCode` 供前端识别 `ALREADY_SPLIT`；刷新页面可查当前进行中任务，API 重启后未完成任务状态丢失但已入库记录保留。
- 页面 `/app/data/import` 仅负责上传、进度与结果摘要；不做视频播放、缩略图或切片列表渲染（后续再做）。姿态视频预览由 `/app/pose` 独立页面通过 `/api/pose/clips` 读取 `data_video` 完成（2026-12-27）。

## 验证

- `apps/api/test/video-split.test.ts`：时间戳/命名、权限拒绝、真实 ffmpeg 小视频切分、文件落盘、`data_video` 字段、重复切分拒绝。
- `apps/api/test/video-imports.test.ts`：401/403、参数 400/坏视频失败、202 → 轮询 completed、`data_video` 行、当前任务恢复；同源同参数换目录 409 且不新增目录/行；同源改 2 秒/大体型允许并成功。
- `apps/api/test/data-video.test.ts`：`data_video` 八列、自增主键与 CHECK 约束。
- `apps/api/test/byte-range.test.ts`、`pose-groups.test.ts`、`pose-clips.test.ts`：Range 解析、分组/参数、三角色读取、206/416/HEAD/404、不泄露路径（2026-12-27；自建临时行清理，不改 185 行/`data`）。
- 真实视频由用户本人在页面 `权限总览 → 数据导入与切分` 上传并选择输出文件夹；测试只用临时生成的 2–3 秒小视频。
