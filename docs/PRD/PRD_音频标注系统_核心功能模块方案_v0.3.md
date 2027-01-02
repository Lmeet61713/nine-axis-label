# 音频标注系统 PRD（核心功能模块方案）v0.3

> 版本：v0.3（2027-01-02） · 状态：**Phase 0 已完成；Phase 1a 音频候选工作台已实现；五票标注/管理员终判/正式阈值尚未实现**
> 前版：[v0.2](PRD_音频标注系统_核心功能模块方案_v0.2.md)（保留追溯，其中“三张音频表、门控参与、受管 Inbox、自动发布”等与本版冲突处由本版取代）。
> 关联：[ADR-0031 音频两表与候选区间切分](../adr/ADR-0031-音频两表与候选区间切分.md)、[ADR-0030 音频 Phase 0](../adr/ADR-0030-音频Phase0嵌入实验与模型资产入库.md)、[音频 Phase 0 报告](../音频Phase0-模型相似度实验.md)、[数据模型对齐](../数据模型对齐.md)。

## 一、摘要与已确认口径

音频模块与姿态模块共用账号、角色和权限体系，但音频是独立的标注域，不修改 `data_pose` / `annotation_result`，也不把姿态切片当音频输入。

2027-01-02 用户修订后的硬口径：

1. **不用门控、不用分类输出**。模型包自带的动物/物种门控和四分类头不参与音频候选筛选；切分只使用同事微调模型及共享模型输出的 embedding 张量计算参考相似度。
2. **base 与 tuned 都保留、分析前可选**。`base` = 共享冻结 BEATs 的 768 维特征；`tuned` = 同事微调狗头 `dog-v2-beats6-20261209` 的 768 维特征。二者是不同的 embedding 空间，必须分开算、分开存，禁止混算或跨空间比较。界面默认两者都选，便于直接比较；不把两者自动融合为单一分数。
3. **只建两张音频表**：`data_audio`（模型候选区间，`source` 直接作为字段）与 `audio_result`（五票宽表 + 当前最终 `label`，仿姿态 `annotation_result`）。不建 `audio_source`、`audio_policy`、音频任务表或审核表；本轮不提供五票、管理员终判或发布接口。
4. **只读文件夹，不传 CSV**。新界面输入受管根内文件夹，递归扫描常见视频/音频后缀；不通过 CSV 计划，也不把完整源视频上传到浏览器或复制进受管源目录。
5. **默认 GPU**。分析设备默认 `cuda`；只有显式选择才用 CPU。CUDA 不可用或环境缺失时任务明确失败并报告，不静默改用 CPU。
6. **阈值是经验初值、可调**。分档由低阈值与高阈值两条边界切出：低于低阈值不生成候选；低–高之间为中档候选；≥高阈值为高档候选。本轮中/高档都写入 `data_audio` 作为候选，**不自动发布、不自动丢弃**。默认 0.40 / 0.70 未经正式校准。
7. **不落永久切片**。候选保存源文件受管路径与源时间轴毫秒区间；预览按 HTTP Range 流式读取完整源文件，播放器定位到候选起止。
8. **任务队列与运行报告只在运行期**。扫描/分析任务在 API 内存队列中串行执行，无任务表；API 重启会丢失排队/运行中任务，已写入的候选保留。分析参数、参考集摘要和结果摘要写共享审计，并生成 `runtime-data/audio-analysis/reports/<jobId>.json` 报告（不入库）。
9. **五票与最终标签后置**。`audio_result` 先建表与字段/FK/CHECK/审计触发器；本轮没有写入这些字段的业务接口，`label` 当前全部为空。后续实现五票众数、管理员终判和导出时，不改变本轮表结构；管理员终判仍复用 `admin_annotation_result(label_type=1)`，不改写五票。
10. **向量库/RAG 不在音频模块内**。Milvus 只做本地只读连通确认，不建 RAG collection、不写向量；RAG 计划见 [RAG v0.2](PRD_标注知识助手_RAG_v0.2.md)。

## 二、本轮范围（已实现）

### 2.1 超管音频候选工作台（`/app/audio`）

- 仅超级管理员 `role_code = super_admin` 可使用；非超管页面显示拒绝态，`/api/audio/*` 返回 401/403。
- **扫描**：`POST /api/audio/scan` 输入受管根内文件夹路径，递归扫描视频 `.mp4 .mov .mkv .avi .webm .m4v` 与音频 `.mp3 .wav .flac .ogg .m4a .aac`；忽略 CSV、文本等其他后缀，跳过符号链接；单次最多 1000 个文件；没有文件返回空列表。
- **路径边界**：路径经 realpath 解析后必须位于允许根内；允许根默认为仓库 `model_data`、受管音频目录 `runtime-data/audio-library`，可用环境变量 `AUDIO_ALLOWED_ROOTS` 追加（系统路径分隔符 `;`）。源路径与源媒体只经超管接口返回/读取，普通用户不获取。
- **参数**：
  - 文件：扫描结果中勾选，至少一个；
  - embedding 空间：`base`、`tuned`，默认都选，至少一个；
  - 低/高阈值：默认 0.40 / 0.70，0–1，低 `<` 高；
  - 最短/最长区间：默认 3000 / 30000 ms；最短至少 1ms，最长至少 3000ms（模型窗长）、至多 3600000ms，最短不大于最长；
  - 设备：`cuda`（默认）/ `cpu`。
- **提交与任务**：`POST /api/audio/analyze` 202 返回内存任务；同一时刻只运行一个任务，最多 20 个排队任务、保留最近 50 个任务。`GET /api/audio/jobs` 与 `/api/audio/jobs/:jobId` 轮询。排队/运行中任务在 API 重启后丢失；前端和接口说明均明确这一点。
- **结果**：`GET /api/audio/candidates` 返回 `data_audio` 候选，可按 `space` 过滤、分页；界面展示来源展示路径、空间、区间、时长、映射分。候选只是模型结果，不是真值。
- **预览**：`GET /api/audio/candidates/:audioId/source` 以 Byte Range 200/206/416 与 HEAD 流式读取源文件；源路径再次做受管根校验；`Cache-Control: private, no-store`。前端在当前候选起点定位、终点暂停，不生成永久音频/视频切片。

### 2.2 候选切分合同（`audio_dog segment`）

- 模型输入契约沿用 Phase 0：16 kHz 单声道、3 秒窗、1.5 秒步长（固定，不提供 2/3/4/5 秒切换）；不存每窗 embedding。
- 每窗查询向量与每条参考的片段 embedding 各自 L2 归一化后求余弦 `s_i`；`S = mean_i(s_i)`；映射分 `score = (S+1)/2 ∈ [0,1]`。区间得分是纳入窗口映射分的均值；只把映射分写入 `data_audio.score`，raw cosine 仅保留在本地逐窗分数缓存/实验输出中，不写库。
- 参考集：当前为临时 CC0 3 条（D02/D04/D10），manifest `model_data/audio_references/temporary-cc0-3-v1.json`，状态 `temporary`、非正式；正式 10 条到位后可替换 manifest 并用 `AUDIO_REFERENCES_MANIFEST` 指向新清单，旧阈值作废并重新校准。
- 候选规则：窗分 `< low` 丢弃；保留窗（`>= low`）按覆盖间隙 `<= max_gap_ms` 合并（当前固定 0；3s 窗/1.5s 步长下相邻窗重叠）；合并后短于 `min_interval_ms` 丢弃；长于 `max_interval_ms` 在区间内最低分窗口的起点/终点边界递归切开，优先保证切后各段不超过最长且尽量均衡；同一 `source + embedding_space` 候选不重叠。
- 每个成功 source+space 返回 `candidates[]`（`source/embedding_space/start_ms/end_ms/score` 可映射 `data_audio`）以及 `errors[]`。部分源失败不阻断其他源；全部分析失败或 CLI 进程失败时任务失败，不替换旧候选。
- 逐窗分数缓存：`runtime-data/audio-analysis/score-cache/` 下按源/空间/模型/参考集/runtime 指纹保存；阈值、最小/最长区间、间隙不参与缓存 key，修改阈值优先复用缓存而不重跑模型。缓存写入失败只作为 warning，不影响候选结果。

### 2.3 写库、幂等与冲突

- 成功 source+space 的候选在**单个 Prisma 事务**内处理：先检查该 source+space 是否已有 `audio_result` 票；有则整个任务失败（`AUDIO_ALREADY_LABELED`），不删除旧候选；全部成功对检查通过后删除旧候选、写入新候选（`data_audio` 唯一键防重复），写应用审计 `audio_analysis / CREATE`（`entityId = jobId`）。内部 `setActor` 传当前超管 user_id；行级增删由 `data_audio` 审计触发器记录。
- 部分源失败：仅替换成功 source+space 的旧候选；失败 source 的旧候选保留，并在任务 warnings 中展示错误。
- 不写 `audio_result`；`audio_result` 的 `labeler_*_user_id`、`audio_id` FK、同空同有 CHECK 与审计触发器已就绪，供后续五票实现直接使用。

## 三、数据模型（两张音频表）

### 3.1 `data_audio`（7 列）

| 列 | 类型/约束 | 含义 |
|---|---|---|
| `audio_id` | UUID PK，默认 `gen_random_uuid()` | 候选区间 ID，导出主键 |
| `source` | TEXT NOT NULL，非空白 | 源视频/音频受管路径；不建 `audio_source` 表 |
| `start_ms` | INTEGER NOT NULL，`>=0` | 候选起点（含，源时间轴毫秒） |
| `end_ms` | INTEGER NOT NULL，`> start_ms` | 候选终点（不含） |
| `score` | DOUBLE PRECISION NOT NULL，`0..1` | 区间映射相似度；不是真值 |
| `embedding_space` | VARCHAR(8) NOT NULL，`base/tuned` | 独立特征空间 |
| `created_at` | TIMESTAMPTZ(6) NOT NULL，默认 now() | 候选写入时间 |

唯一 `(source, start_ms, end_ms, embedding_space)`；索引 `source`、`(embedding_space, score)`。全部表/列有中文 COMMENT，Prisma `///` 同步。

### 3.2 `audio_result`（12 列）

| 列 | 类型/约束 | 含义 |
|---|---|---|
| `audio_id` | UUID PK 兼 FK → `data_audio.audio_id`，ON DELETE RESTRICT | 一候选一行 |
| `labeler_1`…`labeler_5` | VARCHAR(20) NULL，非空白，约 20 字符 | 五票原始标签；建议四类：犬吠/低吼/呜咽/尖细叫声（服务端后续约束，不在本轮写死 DB CHECK） |
| `labeler_1_user_id`…`labeler_5_user_id` | UUID NULL FK → `user.user_id`，RESTRICT | 每票归属账号；每对标签/user_id 同空同有 CHECK |
| `label` | VARCHAR(20) NULL，非空白 | 当前最终标签（未来众数≥3 或管理员终判写入）；未定稿为 NULL；不是第六票，不替代五票 |

`audio_result` 不设创建/更新时间列（初始阶段控制字段数；投票时间、终判人/时间/原因可由后续共享审计与管理员终判表追踪）。管理员终判复用 `admin_annotation_result(label_type=1)`（表已预留），后续在同一事务更新 `audio_result.label`，不改五票、不计件、不新建第六票。

### 3.3 训练导出（本轮提供只读接口）

`GET /api/audio/results/export`（仅超管）返回 CSV，字段顺序：

```text
audio_id,label,segment_at,segment_end,source,embedding_space,labeler_1,labeler_2,labeler_3,labeler_4,labeler_5
```

`segment_at/segment_end` 来自 join `data_audio.start_ms/end_ms`，不在 `audio_result` 冗余保存；只导出 `label IS NOT NULL` 的已定稿行。当前 `audio_result` 为空，导出只有表头。正式的导出权限位 `can_export_data` 仍预留给通用数据导出，音频 CSV 暂按超管硬隔离。

### 3.4 为什么不是三张表

- 源的扫描信息、路径与时长可由文件系统和模型运行结果实时得到；本轮不需要来源登记/去重状态机，也不存完整音频派生文件。把 `source` 放 `data_audio` 足以支撑候选唯一性和展示，避免为了“来源”单开一张低频表。
- 阈值/合并参数是每次分析的请求参数，不是需要长期维护的实体；放表会迫使为一个未校准的试参建策略字段/表。参数、参考集摘要和结果数量写审计 + 运行报告；后续若需要可复用策略，再按新 ADR 升版。
- 队列状态不需持久化；内存队列损失可接受且有明确提示；不建任务表。

## 四、接口清单（已实现）

| 方法与路径 | 权限 | 行为 |
|---|---|---|
| `GET /api/audio/config` | 超管 | 允许根、支持后缀、默认值/限制、参考集状态、队列说明 |
| `POST /api/audio/scan` | 超管 | 扫描受管文件夹，返回文件列表/总数/上限 |
| `POST /api/audio/analyze` | 超管 | 校验参数、解析文件、提交内存队列，202 `{job}` |
| `GET /api/audio/jobs`、`GET /api/audio/jobs/:jobId` | 超管 | 查看本进程任务列表/单个状态；重启后 404 |
| `GET /api/audio/candidates` | 超管 | 读取 `data_audio`，支持 `space`、`limit`、`offset`；返回展示路径、预览地址与总数 |
| `GET /api/audio/candidates/:audioId/source` | 超管 | 按源文件流式预览；Range/HEAD |
| `GET /api/audio/results/export` | 超管 | 已定稿 `audio_result` 的 CSV join 导出 |

所有音频错误沿用 `{ error, message }`；路径越界 403、不存在 404、文件过多 413、队列满 429、参数/格式 400。

## 五、GPU、并发与生产边界

- 本机 GPU：RTX 3050 Laptop 4GB（驱动 610.91）；默认 GPU 环境为独立 `runtime-data/audio-gpu/venv`（`torch 2.7.1+cu128`，`torch.cuda.is_available()=True`），不改 Phase 0 CPU venv（`runtime-data/audio-poc/venv`，`torch 2.7.1+cpu`）。
- 2027-01-02 实测（两段本地真实视频 9.728s/6 窗、170.24s/113 窗；base+tuned、3 条临时参考、batch 8、冷缓存）：4 个 source+space 共 31 个候选；CLI 墙钟 9.52–11.15s（含模型加载约 2.68s）；170.24s 视频 113 窗前向约 **2.02s**（约 55.9 窗/秒；Phase 0 CPU 为 16.70s/约 6.8 窗/秒）；`nvidia-smi` 观测显存峰值 **789 MiB / 4096 MiB**、利用率峰值约 91%；改阈值可命中 4/4 逐窗缓存、不加载模型。
- 任务队列并发固定为 1，避免同一 4GB 显存上并行加载多个模型副本。API 单实例运行；没有跨实例队列或 GPU 调度。
- 生产风险：上述只是单任务 POC；音频推理与视频切片/NVENC、模型加载、并发 API 实例、多个分析请求可能共享同一 GPU，不能据此承诺生产线多并发吞吐。上线需要独立推理进程/队列、显存/并发限额、超时与重试，不能只靠 API 内存队列。画面/实际时延取决于源时长、缓存命中、设备与文件比特率。
- 单文件超长会一次性解码进内存（Phase 0 已有边界）；本轮未加流式长音频分片；通过单次文件数上限和超时控制风险。

## 六、审计、备份与安全

- `data_audio` / `audio_result` 的 INSERT/UPDATE/DELETE 由 `record_audio_audit()` 写入共享 `audit_log`（单表、只增、不改列）；分析事件 `entity_type=audio_analysis / action=CREATE` 记录文件展示路径、参数、参考集、候选/替换数量、设备、缓存命中和耗时；不写密码/密钥/Cookie。
- 自动备份 `scripts/backup-db.mjs` 为整库 `pg_dump -Fc`（包含音频两表与审计），`.sha256` + `pg_restore -l` 校验，默认保留 14 天，仅自动清理 `automatic/` 下 auto 命名的过期备份；源视频/音频文件不在数据库 dump 内，需与备份策略分开管理。
- 源文件路径和媒体仅超管接口可见/可读；预览重新做受管根校验；不向前端暴露数据库连接、Python 路径或参考集内部文件。

## 七、当前限制与后续（不在本轮）

- **未实现**：音频五票标注页/接口、众数抄送、管理员终判接口（`label_type=1`）、候选人工审核/发布状态、自动发布、音频数据资产卡、独立音频推理 HTTP 服务、多实例任务队列。
- **未完成**：正式 10 条参考音频与带真值独立评测集；阈值校准与锁定；候选切分质量验收（当前只验证管线与字段）。
- **已知限制**：参考集为临时 3 条 CC0；`base`/`tuned` 分数不可混用；模型分数偏高，0.40/0.70 仅是经验参数，不可解读为准确率；同一候选的模型分数不应当作人工标签；临时报告/分数缓存位于 runtime-data，不入库、不随代码提交；`data_audio` 重跑会替换候选，未来有 `audio_result` 时整任务拒绝覆盖，修改阈值历史不会保留在表中（由审计和报告记录）。
- **下一阶段建议**：正式参考到位并校准 → 用真实场景评估候选召回/精确率 → 增加超管候选审核/边界调整与发布状态（需新 ADR）→ 五票/抄送/管理员终判 → 训练导出与数据资产；再之后才接入 RAG/Milvus 语义检索。

## 八、版本记录

- v0.3（2027-01-02）：按用户修订收敛为两表、embedding-only（无门控/分类）、base/tuned 可选、文件夹扫描（无 CSV/无 Inbox 表）、默认 GPU、阈值三档可调、内存队列与 14 天自动备份；补入已实现的 `/api/audio/*` 与 `/app/audio` 契约。取代 v0.2 中 `audio_source` 三表、门控、自动发布等冲突段落。
- v0.2（2027-01-02）：补充 Phase 0 结果、三表草案、Inbox/数据资产设计与管理员终判兼容。
- v0.1（2027-01-02）：初版音频标注系统模块方案。
