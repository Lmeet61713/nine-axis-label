# scripts
 > 状态：已有 `recut-pose-assets.mjs`、`benchmark-annotation-writes.mjs`、`backup-db.mjs`；其余规划中

## 目的
离线运维与数据处理脚本集合：切分、导出、导入等一次性或周期性操作，与在线业务代码分离。

## 当前内容
- `recut-pose-assets.mjs`（2027-01-01）：清理 `data_pose`/`data_video` 中 11 条 split-test 残留行（仅 `annotation_result` 为 0 时），再以超管身份调用 `/api/split-plans` 对同一份 `qiqi_large_20261228123023.csv` + 视频切出 3/4/5 秒数据到 `runtime-data/media/pose-assets/{3s,4s,5s}`；不打印密码/Cookie，保留现有 89 条 2 秒数据。
- `benchmark-annotation-writes.mjs`（2027-01-01）：DB 层对比 200 窗逐窗单条事务 vs 5 条批量事务的 P50/P95/总耗时（临时数据、结束清理、不动真实 227 窗）；实测结果记录在 `docs/性能记录-标注写入.md`。
- `backup-db.mjs`（2027-01-02）：整库自动逻辑备份（`pg_dump -Fc` → `runtime-data/backups/automatic/nine_axis_label-auto-YYYYMMDD-HHmmss.dump`），生成 `.sha256` 并用 `pg_restore -l` 校验；默认保留 14 天，只清理 `auto` 命名自动备份，保留迁移前手工备份。首次运行产物 `nine_axis_label-auto-20270102-143403.dump`（101,929 字节，SHA-256 与 sidecar 一致），恢复演练通过。

### 数据库自动备份（`backup-db.mjs`）

- **用法**：在仓库根执行 `node scripts/backup-db.mjs`；`DATABASE_URL` 优先取环境变量，未设置时回退读取 `apps/api/.env`（脚本只解析该键，不打印值）。`pg_dump`/`pg_restore` 优先 `PG_DUMP`/`PG_RESTORE` 或 `--pg-dump`/`--pg-restore`，其次 `tools/postgres/bin/pg_dump(.exe)` 与同目录 `pg_restore(.exe)`，最后 PATH。
- **产物**：`runtime-data/backups/automatic/nine_axis_label-auto-<YYYYMMDD-HHmmss>.dump`（本地时间）与同名 `.dump.sha256`（`<sha256>  <文件名>`，两空格，与既有手工备份 sidecar 一致）。先写隐藏 `.part` 临时文件，校验成功后才以不覆盖已有文件的方式发布；失败不会留下正式备份或残留临时文件。
- **校验**：独立重算 SHA-256（日志输出完整哈希，便于与 `Get-FileHash` 对照）；`pg_restore -l` 读取归档并要求包含 9 张基线核心表（`_prisma_migrations`、`role`、`user`、`data_pose`、`data_video`、`annotation_result`、`admin_annotation_result`、`salary_counter`、`audit_log`）。整库备份会自动包含新增业务表（2027-01-02 实际 12 张表，含并行新增的 `audio_result`、`data_audio`、`pose_cluster`），新增表无需改脚本即可进入备份；如需强制校验新表，再把表名补进脚本的 `CORE_TABLES`。
- **清理**：默认只清理当前输出目录下严格匹配 `nine_axis_label-auto-<YYYYMMDD-HHmmss>.dump` / `.dump.sha256`、时间戳早于保留天数的普通文件（默认 14 天，按文件名时间判断，成对清理；同步清理对应 dump 已不存在的过期自动 sidecar）。不递归、不跟随符号链接；不触碰 `runtime-data/backups/` 根目录的迁移前手工备份、自定义 `--label` 文件与其他文件。备份或校验失败时不会清理旧备份；清理失败只告警、不影响本次已校验备份。
- **选项**：`--out-dir <dir>`（默认 `runtime-data/backups/automatic`，相对路径按当前目录解析）、`--retention-days <天>`（默认 14，正整数）、`--no-prune`（本次不清理）、`--label <标签>`（默认 `auto`，非 `auto` 标签不会被自动清理）、`--pg-dump <path>`、`--pg-restore <path>`、`-h/--help`。
- **安全**：日志只输出文件名、大小、耗时、校验结果与清理文件名；错误信息会脱敏，不输出连接串/口令。连接串拆成 `PG*` 环境变量传给工具，不出现在命令行、sidecar、报告或日志；`?schema=public` 等 Prisma 专用参数不会传给 `pg_dump`。只读业务库，不建表、不写业务数据。
- **边界**：不注册 Windows 计划任务（由部署维护人统一配置），不做异机、加密、WAL/PITR；不清理 `runtime-data/backups/` 根下的手工备份。备份文件含账号哈希、标注与审计，按敏感数据管理，不入库。
- **验证记录**：2027-01-02 首次运行与恢复演练结果在 `runtime-data/backups/verification/`（运行期产物，不入库；当前文件 `restore-drill-20270102.md` / `.json`）：临时库 `nine_axis_label_backup_check_20270102` 恢复后 12 表行数、14 条迁移、7 个触发器、标注/计件统计与序列均与业务库一致，随后临时库已删除；既有 4 份手工备份完好。

## 规划内容
- 离线切分脚本 —— 视频切段、生成分段元数据
- 集群划分导出脚本 —— 按规则生成集群与候选池
- 数据导入脚本 —— 既有标注/labels_txt 数据入库迁移
- 后续运维脚本陆续追加并在本 README 登记

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)
2. [PRD v2.6](../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md)（离线处理相关口径）

## 约束
- **一次性 / 运维脚本放这里，不放业务逻辑**；会被在线链路复用的代码进 apps/ 或 packages/
- 脚本只操作数据与文件，不承载业务规则（规则以 PRD 与 apps/api 为准）
- 规划中，勿放无关文件；脚本语言随所属边界（TS 为主，涉推理的 Python 归 services/）
