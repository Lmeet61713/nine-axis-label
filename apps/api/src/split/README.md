# split

> 当前状态（2027-01-02，[ADR-0021](../../../../docs/adr/ADR-0021-CSV切分一致性与计划单实例并发.md)）：CSV 切分计划按“逐窗 staging/进度哈希 → 最终文件发布校验 → 最后单一 DB 事务 → registry”执行，支持启动对账续跑；旧 ADR-0015 的“固定 2 秒、只输出 txt、不物化、无恢复”等描述仅作历史。

## 目的

把「一张大 CSV + 分段视频文件夹」变成可审阅的切分计划；超管确认后在输出根下生成 `labels_txt`、`clips`、`posters` 与 `collections.txt`，并写 `data_pose`/`data_video(materialized=true)`；中断/重启后可按 manifest 与进度安全续跑或清理。

## 当前内容

| 文件 | 职责 |
|---|---|
| `types.ts` | 计划/窗口/视频/状态类型、`SplitPlanError`；窗长参数 1–10 秒（2 秒时 120 槽/至少 100 有效行，3 秒测试为 180 槽/至少 150 行） |
| `time.ts` | 时间列格式识别、CST 解析/格式化、计划 ID |
| `csv.ts` | 编码/分隔符/时间列/序号列识别；时间/序号严格校验；标记无效九轴行 |
| `videos.ts` | 顶层视频扫描与 ffprobe；视频起点推断 |
| `planner.ts` | 按 CSV 时间轴规划窗口（每窗有效行/整窗有效/源视频覆盖） |
| `planStore.ts` | `split-plans/<planId>/` 的 `plan.json`、`state.json`、`windows.jsonl`、`source.csv` 读写、哈希、路径校验与原子写 |
| `txt.ts` | 与桌面 `export_txt.build_text` 对齐的未标注窗口 txt 渲染；导出 9 个 `POSE_LABELS` 同时作为标注接口标签白名单 |
| `groups.ts` | 组名解析、窗口快照、受管输出根校验、追加去重（按真实 `endMs` 判交叠）、注册表重建；`readGroupSnapshot(requireArtifacts)` 校验 txt/clips/posters 三类齐全 |
| `executionState.ts` | 计划目录 `execution-manifest.json`、staging 确定性路径、逐窗进度标记（三份哈希）与 manifest 读写/校验 |
| `executor.ts` | 校验源/窗口/视频指纹与基线，逐窗 staging 与续切，同卷硬链接发布并逐文件校验，最后单一 DB 事务，DB 三态对账与只删可证文件；registry 失败仅警告；启动/取消复用的清理入口 |
| `planRunner.ts` | 扫描/执行异步任务、生命周期互斥（创建/确认/取消/完成/对账）、单活动计划、启动对账与阻塞态、旧 exec 无 manifest 保守处理 |
| `src/db/instanceLock.ts`（与 API 入口配合） | PostgreSQL session advisory 单实例锁；仅 `server.ts` 启动时使用 |

## 当前固定口径

- 窗长可选 1–10 秒整数（不是固定 2 秒）；槽位/最少有效行按窗长换算；窗口左闭右开；起始/时间/序号无法解析或重复倒序阻断扫描，不做静默排序/丢行。
- 视频文件名与 CSV 必须同组前缀（`{宠物名}_{small|large}_{14位时间}[_后缀]`）；不匹配默认失败，勾选跳过则写警告继续。
- 输出根是受管根：允许 `<输出根>/<组名>/{labels_txt,clips,posters}` 与 `collections.txt`，其他内容拒绝；同组追加按窗口时间交叠跳过并续号，全部重复报 `NOTHING_TO_APPEND`。
- 确认为执行后：逐窗 staging（txt/clips/posters，进度哈希写入磁盘）→ 全部 staged 后同卷硬链接到最终路径（不覆盖目标）并逐文件哈希校验 → 单个 DB 事务写 `data_video`/`data_pose` → registry/清 staging/完成。
- 失败/中断：DB 无行且能按 manifest 哈希安全清理的失败标 failed；DB 已提交则补完成/补发布；DB 部分行、提交不可判定、清单损坏/路径异常、清理失败保持 `executing` 阻塞态（`RECOVERY_PENDING`／`LEGACY_RECOVERY_REQUIRED`），不删数据、不假标失败。取消 failed 计划先对账/清理；运行中的扫描/执行仍不可取消。
- 启动：`server.ts` 先取单实例 PG advisory lock，再对账（在 listen 前），最后监听；**当前只支持一个 API 实例**。旧 executing 无 manifest 会阻塞新计划，需人工处理。
- 保留边界：硬链接要求同卷且文件系统支持；不承诺掉电级 fsync；多实例/DB 租约、执行 UI 的阻塞态展示、CSV 流式解析等未在本轮实现。

## 接口

- `POST /api/split-plans`（multipart：`file`、`videoDir`、`outputDir`、可选 `windowSeconds`、`ignoreMismatchedVideos`；组名/体型从 CSV 文件名解析）
- `GET /api/split-plans/current`
- `GET /api/split-plans/:planId`、`GET /api/split-plans/:planId/windows?page=&pageSize=`
- `POST /api/split-plans/:planId/confirm`（`planHash`、`acknowledgedWarnings`）
- `POST /api/split-plans/:planId/cancel`

全部接口要求 active 登录且 `can_import_split`。详细决策见 [ADR-0015](../../../../docs/adr/ADR-0015-CSV切分计划与data_pose窗口写入.md) 与 [ADR-0021](../../../../docs/adr/ADR-0021-CSV切分一致性与计划单实例并发.md)。

## 验证（2027-01-02）

- 隔离测试库全量 API **23 文件 / 135 项通过**，其中 `split-plans` 11 项（真实 ffmpeg 全流程）、`split-recovery-db` 4 项、`split-reconcile` 3 项、`split-groups` 14 项、`split-recovery` 4 项、`instance-lock` 1 项、`split-core` 6 项。
- 覆盖：源变化、外来目标不覆盖、DB 已提交重跑不重插、部分 DB 行保留现场、scanning/坏清单/旧计划对账、并发创建只成功一个、单实例锁互斥/释放、非 2 秒错位重叠、组快照缺片拒绝。
