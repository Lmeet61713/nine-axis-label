# split

> CSV 驱动 2 秒窗口切分计划、txt 渲染与执行写入（2026-12-28，ADR-0015）。

## 目的

把「一张大 CSV + 分段视频文件夹」变成可审阅的切分计划；超管确认后，只向用户输出目录写桌面兼容的 `labels_txt/win_XXXXXX.txt`，并写入 `data_pose` 与 `data_video`。

## 当前内容

| 文件 | 职责 |
|---|---|
| `types.ts` | 固定 2 秒/120 槽/最少 100 行等常量，计划、窗口、视频、状态类型与 `SplitPlanError` |
| `time.ts` | 时间列格式识别（紧凑 `YYMMDD...`、ISO、`dd/MM/yyyy` 等）、CST 解析/格式化、计划 ID |
| `csv.ts` | 编码/分隔符/时间列/序号列识别；时间/序号严格校验；标记无效九轴行；不排序、不去重、不丢行 |
| `videos.ts` | 顶层视频扫描与 ffprobe；起点优先级 `video_starts.csv` → 文件名 14 位时间+offset → `creation_time` |
| `planner.ts` | 按 CSV 时间轴独立切 2 秒窗、左闭右开、有效行 ≥100、整窗有效、匹配完整覆盖的源视频 |
| `planStore.ts` | `split-plans/<planId>/` 的 `plan.json`/`state.json`/`windows.jsonl`/`source.csv` 读写、哈希、路径校验、Windows 原子写重试 |
| `txt.ts` | 与桌面 `export_txt.build_text` 对齐的未标注窗口 txt 渲染；导出 `POSE_LABELS`（9 个姿态标签）同时作为标注接口白名单 |
| `groups.ts` | 组名解析（`{宠物}_{体型}_{14位时间}.csv`）、组目录窗口快照、受管输出根校验、追加去重（哈希主路 + 连续时二分）、`collections.txt` 注册表 |
| `executor.ts` | 校验计划/源快照/视频指纹与组快照，staging 写 txt，单事务写数据库，合并发布到 `<输出根>/<组名>/labels_txt/` 并重建注册表；失败补偿本计划行与已发布 txt |
| `planRunner.ts` | 扫描/执行异步任务、视频组前缀校验、追加去重与续号、当前计划、单活动计划约束、确认/取消、服务启动时标记中断 |

## 本轮固定口径

- 窗口固定 2 秒、步长 2 秒、左闭右开、不重叠；窗口起点由 CSV 第一个有效时间的整秒起算。
- 名义 120 槽；窗口内**所有现存行**必须通过时间/序号/九轴校验；存在无效行则整窗作废；有效行至少 100 才保留。
- 允许 59/60/61 点/秒和 121 行窗口；不按行数累计切窗，缺采样只记 quality/掩码，后续窗口不移动。
- 时间/序号无法解析、重复或倒序：整份扫描阻断并给出示例；不做排序、去重、静默丢行。
- 视频只决定窗口是否有完整来源；没有视频覆盖的窗口剔除。`data_video` 一行代表一个保留窗口的逻辑引用，`materialized=false`。
- CSV 与视频文件名必须为 `{宠物名}_{small|large}_{14位时间}[_后缀]`；视频前缀与 CSV 组不一致时，默认失败并列出文件，表单勾选“自动跳过”后会排除这些视频并写入警告继续扫描。
- 输出根按组分层：`<输出根>/<组名>/labels_txt/win_*.txt` + `<输出根>/collections.txt`；同组再次切分按窗口去重（起点相同或区间相交即跳过）并续号追加，全部重复时报 `NOTHING_TO_APPEND`。
- 输出根不是“必须为空”，而是“受管”：只允许组目录与 `collections.txt`，其他内容报 `OUTPUT_NOT_MANAGED`。
- 不生成实体视频、不使用 GPU；真实素材的时钟校准和物理切片不在本轮。

## 接口

- `POST /api/split-plans`（multipart：`file`、`videoDir`、`outputDir`；组名与体型从 CSV 文件名解析）
- `GET /api/split-plans/current`
- `GET /api/split-plans/:planId`
- `GET /api/split-plans/:planId/windows?page=&pageSize=`
- `POST /api/split-plans/:planId/confirm`（`planHash`、`acknowledgedWarnings`）
- `POST /api/split-plans/:planId/cancel`

全部接口要求 active 登录且 `can_import_split`。详细决策见 [ADR-0015](../../../../docs/adr/ADR-0015-CSV切分计划与data_pose窗口写入.md)。
