# CSV 切分：按 `{宠物}_{体型}` 分组输出 + 组内追加与去重

## 1. 目标与范围

实现用户提出的“两层防冲突”机制，只改文件层，不动数据库表结构：

1. **第一层（分组定位）**：输出根目录下按 `{宠物名}_{small|large}` 建组目录（如 `qiqi_large/`），组目录内放 `labels_txt/win_XXXXXX.txt`；输出根下用 `collections.txt` 注册所有已生成的组名，用于人工查看与快速定位。
2. **第二层（组内追加）**：再次切分时定位到同组目录，读取已有窗口的 `t_start/t_end`，与本次计划窗口做**窗口级去重**（起点已存在或时间区间有重叠则跳过），新窗口从 `max(win_id)+1` 继续编号追加。
3. **文件名规范（用户已确认“强制”）**：上传的 CSV 必须为 `{宠物名}_{small|large}_{14位时间}.csv`，组名与体型都从文件名解析，表单里的体型单选取消。

明确不做：数据库新增 `collection` 字段（本次只做文件层）、物理视频切片（`materialized` 仍为 false）、视频文件名强制改前缀（视频仍按现有 14 位时间/`video_starts.csv` 识别起点）。

## 2. 现状分析（已核实）

| 位置 | 现状 | 影响 |
|---|---|---|
| [planStore.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/planStore.ts#L217-L229) | `assertOutputDirectoryEmpty`：输出目录非空即抛 `OUTPUT_NOT_EMPTY` | 与“追加”直接冲突，必须替换为“受管目录校验” |
| [executor.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/executor.ts#L112-L190) | 暂存目录写 txt → DB 事务 → `rmdir(outputDir)` + `rename` 发布 | 发布方式要改为“合并进组目录”，并支持失败补偿删除已移动 txt |
| [planner.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/planner.ts#L137-L142) | `winId` 从 0 重新编号，`txtId = planId_win_XXXXXX` | 组内追加时 `winId` 必须接续 `max+1` |
| [planRunner.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/planRunner.ts#L89-L183) | 扫描只做 CSV/视频/窗口，不读输出目录 | 需增加“读组内已有窗口 + 去重 + 追加信息” |
| [routes/split-plans.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/routes/split-plans.ts#L150-L178) | `petSize` 由表单字段传入，CSV 文件名不解析 | 改为从文件名解析，文件名不合规直接 400 |
| [AppDataImportView.vue](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/web/src/views/AppDataImportView.vue#L405-L435) | 表单有体型单选、输出目录提示为“必须为空” | 去掉体型单选，改为展示解析出的组名与将写入目录 |
| [txt.ts](file:///d:/mmmmmmmmmmmmmmmm/nine-imu-label/apps/api/src/split/txt.ts#L17-L41) | txt 已含 `win_id / t_start / t_end / video_name` | 无需改格式；去重直接解析 `t_start` |
| `apps/api/test/split-plans.test.ts` | CSV 名任意（`first.csv` 等）、传 `petSize` 字段、断言输出目录扁平 | 需按新规范改夹具与断言，并补追加/去重用例 |

当前实际数据：`model_data/output/labels_txt` 有 88 个 txt（扁平结构），`data_pose/data_video` 各 88 行。本次需一次性把它们迁入组目录，否则去重看不到历史窗口。

## 3. 关键决策（已确认 / 本计划锁定）

| 决策 | 取值 |
|---|---|
| 组名来源 | 强制 CSV 文件名：`^([A-Za-z][A-Za-z0-9_-]{0,31})_(small\|large)_(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.csv$`（不区分大小写扩展名）；组名 = `{宠物名}_{体型}`，体型取自文件名 |
| 视频约束 | 视频文件名不强制组前缀，继续沿用现有起点识别（14 位时间 / `video_starts.csv` / `creation_time`）；若视频名含 `{pet}_{size}_` 前缀且与 CSV 组不一致，仅产生警告 |
| 重复判定 | 窗口级：组内已有窗口与本次窗口**起点相同或区间相交**即跳过（`skippedExistingWindows`），不重复写 txt/DB |
| 追加提示 | `timeDeltaSeconds = (本次首个保留窗口 startMs - 组内最后窗口 endMs)/1000`；`>0` 提示“追加”，`≤0` 提示“时间上重叠，已按窗口去重跳过 N 个”（仅提示，不阻断） |
| 无新增 | 去重后 `newWindows = 0` → 扫描直接失败 `NOTHING_TO_APPEND`（提示该组已包含全部窗口） |
| 注册表 | `{输出根}/collections.txt`，`#` 注释 + 表头 + 行：`group|pet|size|windows|last_win|last_t_end|updated_at`；仅作展示/快速定位，**去重一律以磁盘 txt 为准**，每次执行成功后由磁盘重建写入 |
| 受管目录校验 | 输出根允许非空，但只允许：`collections.txt` 文件、匹配组名规范且内容仅含 `labels_txt/win_\d{6}.txt` 的目录；其他内容 → `OUTPUT_NOT_MANAGED`（防止误指到混杂目录） |
| 计划文档 | `schemaVersion` 仍为 1，新增字段全部 optional，保证旧 `plan.json` 可读 |
| 数据库 | 不改 schema；`data_pose.txt_id` 仍为 `<planId>_win_XXXXXX`，组归属只存在于文件路径 |

## 4. 改动清单

### 4.1 新增 `apps/api/src/split/groups.ts`

职责（模块注释必须写）：解析源文件名、计算组目录、读取组内窗口、受管输出校验、注册表读写、去重计算。

```ts
export interface GroupInfo { name: string; pet: string; size: PetSize }
export interface GroupWindow { winId: number; startMs: number; endMs: number; file: string }
export interface GroupSnapshot {
  group: GroupInfo
  groupDir: string
  windows: GroupWindow[]     // 按 startMs 升序
  lastEndMs: number | null
  nextWinId: number
  windowsSha256: string      // 对 `${startMs}\n` 排序串做 sha256，用于执行期一致性校验
}
export function parseSourceFilename(filename: string): GroupInfo            // 不合规抛 INVALID_SOURCE_FILENAME
export function groupDirOf(outputRoot: string, group: GroupInfo): string    // join(root, `${pet}_${size}`)
export async function readGroupSnapshot(outputRoot: string, group: GroupInfo): Promise<GroupSnapshot>
export async function assertManagedOutputRoot(outputRoot: string): Promise<void>
export async function rebuildRegistry(outputRoot: string): Promise<string>   // 扫描磁盘重建 collections.txt 内容
export async function writeRegistry(outputRoot: string): Promise<void>
export function diffWindows(planned: {startMs:number;endMs:number}[], existing: GroupWindow[]): { skipped: number; newCount: number }
```

- `readGroupSnapshot`：目录不存在返回空快照；逐行解析 txt 的 `win_id=`、`t_start=`、`t_end=`（用 `time.ts` 的 CST 解析），无法解析的 txt 抛 `OUTPUT_NOT_MANAGED`。
- `assertManagedOutputRoot`：不存在 → 通过；存在但非目录 → `OUTPUT_NOT_DIRECTORY`；含未知条目 → `OUTPUT_NOT_MANAGED`（消息里列出前 5 个非法条目）。
- 注册表写入用 `planStore.ts` 的原子写方式（新建 `atomicWriteText` 导出或在 groups.ts 内复制同款重试逻辑，二选一，优先导出复用）。

### 4.2 `apps/api/src/split/types.ts`

- 新增 `PlanGroupInfo { name; pet; size }`、`PlanAppendInfo`：

```ts
export interface PlanAppendInfo {
  groupDir: string
  existingWindows: number
  existingLastEndMs: number | null
  timeDeltaSeconds: number | null
  skippedExistingWindows: number
  newWindows: number
  nextWinId: number
  windowsSha256: string      // 执行期校验组目录未被改动
}
```

- `PlanDocument` 增加 optional `group?: PlanGroupInfo`、`append?: PlanAppendInfo`。
- `PlanCounts` 增加 optional `skippedExistingWindows?: number`。
- `PlanState` 增加 optional `group?: PlanGroupInfo`；`PlanResult` 增加 optional `groupName?: string`、`groupDir?: string`、`skippedWindows?: number`。
- 新错误码常量不需要集中定义（现有按字符串抛出），但需保证路由映射：`INVALID_SOURCE_FILENAME`、`OUTPUT_NOT_MANAGED`、`OUTPUT_CHANGED`、`NOTHING_TO_APPEND`。

### 4.3 `apps/api/src/split/planStore.ts`

- 删除 `assertOutputDirectoryEmpty` 的导出（或改为内部不再调用），全面替换为 `assertManagedOutputRoot`（来自 groups.ts），保留 `assertSafeOutputPath` 不变。
- `validatePaths`：`assertSafeOutputPath` + `assertManagedOutputRoot`。
- 导出 `atomicWriteText` 供 groups.ts 写注册表。

### 4.4 `apps/api/src/split/planRunner.ts`

扫描 (`runScanJob`)：

1. 用 `state.originalFilename` 调 `parseSourceFilename` 得到 group（路由已校验，这里再兜底）。
2. `readGroupSnapshot(state.outputDir, group)` 得到已有窗口。
3. `buildWindowPlan` 结果按 `diffWindows` 过滤：保留窗口按 `startMs` 升序；跳过与已有窗口起点相同或相交的窗口。
4. 新窗口重新编号：`winId = snapshot.nextWinId + i`，`txtId` 仍为 `${planId}_win_${pad(winId)}`。
5. `newWindows === 0` → 抛 `NOTHING_TO_APPEND`（消息含组名、已有窗口数、时间差）。
6. `warnings` 追加：
   - 时间差提示（见 §3）；
   - “组 `qiqi_large` 已有 N 个窗口，本次跳过 M 个重复窗口，追加 K 个”；
   - 视频名前缀与组不一致的软提醒。
7. `planBase` 写入 `group`、`append`、`params.petSize = group.size`；`counts.skippedExistingWindows`。

执行 (`runExecutionJob`)：`result` 增加 `groupName/groupDir/skippedWindows`（来自 `executePlan` 返回值）。

### 4.5 `apps/api/src/split/executor.ts`

改造 `executePlan`：

1. `assertSafeOutputPath` + `assertManagedOutputRoot`（替代空目录断言）。
2. 校验计划/CSV/窗口哈希（不变）。
3. **组目录一致性校验**：重新 `readGroupSnapshot`，若 `windowsSha256` 与 `plan.append.windowsSha256` 不一致 → `OUTPUT_CHANGED`（“组目录在审阅后被改动，请重新扫描”）。
4. 暂存目录写 txt，`winId` 从 `snapshot.nextWinId` 起（与计划一致；不一致则 `OUTPUT_CHANGED`）。
5. DB 事务：只为**新窗口**创建 `data_video` + `data_pose`（`materialized:false` 不变）。
6. 发布：`mkdir(groupDir/labels_txt, {recursive:true})`，逐个 `rename(staging/xxx.txt → groupDir/labels_txt/xxx.txt)`；目标已存在 → `OUTPUT_CHANGED` 并走补偿。
7. `writeRegistry(outputDir)` 重建 `collections.txt`。
8. 补偿：除删除本次插入的 DB 行外，删除已移动到组目录的 txt（记录 `publishedTxt` 列表）。
9. 返回值新增 `groupName/groupDir/skippedWindows`。

### 4.6 `apps/api/src/routes/split-plans.ts`

- 删除 `parsePetSize` 与 `fields.petSize` 读取；改为 `const group = parseSourceFilename(uploadedName)`，失败返回 400 `INVALID_SOURCE_FILENAME`，消息给出正确示例：`qiqi_large_20261228123022.csv`。
- `state.petSize = group.size`，`state.group = group`。
- `STORAGE_CONFLICT_CODES` 去掉 `OUTPUT_NOT_EMPTY`，加入 `OUTPUT_NOT_MANAGED`、`OUTPUT_CHANGED`、`NOTHING_TO_APPEND`（409）。

### 4.7 前端

`apps/web/src/splitPlan.ts`：`SplitPlanState` 增加 optional `group`；`SplitPlanDocument` 增加 optional `group/append`；`SplitPlanResult` 增加 optional `groupName/groupDir/skippedWindows`。

`apps/web/src/views/AppDataImportView.vue`：

- 删除体型单选（`petSize` ref、`split-pet-size` 单选块、提交 `data.append('petSize', ...)`）。
- 上传后前端用同款正则解析文件名，展示 `组名 / 体型 / 将写入 {outputDir}\{组名}\labels_txt`；不合规即时提示（服务端仍二次校验）。
- 输出目录标签改为“输出根目录（组目录会自动创建；同组会追加）”。
- 审阅区新增“追加信息”块：组名、目标目录、已有窗口数、跳过重复窗口、新增窗口、末窗口结束时间、时间差提示（>0 追加 / ≤0 重叠提示）。
- 结果区展示 `groupName / groupDir / txtCount / skippedWindows`；旧计划无 `group` 时显示“未分组（旧计划）”。

### 4.8 测试

`apps/api/test/split-core.test.ts`（纯函数）：

- `parseSourceFilename`：合法/非法（缺体型、时间非 14 位、宠物名以数字开头、扩展名非 csv）。
- `diffWindows`：起点相同跳过、部分相交跳过、完全不重叠计入新增。
- `assertManagedOutputRoot`：空目录、只有组目录与注册表、含杂项文件被拒、组目录内出现非 `win_*.txt` 被拒。
- `rebuildRegistry` 输出内容与磁盘一致。

`apps/api/test/split-plans.test.ts`（全流程）：

- 夹具：CSV 上传名改为 `qiqi_small_20261228123022.csv` / `qiqi_large_...`；表单去掉 `petSize`；断言 txt 落在 `out/qiqi_small/labels_txt/`。
- 新增：同一 CSV 二次提交 → `NOTHING_TO_APPEND`；CSV 起点 +2 秒的变体 → 追加成功且 `win_id` 从 88 起、`skippedExistingWindows` 正确；向输出根放一个 `readme.txt` → `OUTPUT_NOT_MANAGED`；`collections.txt` 内容正确。
- 保留并更新原有“输出目录与视频目录重叠/系统计划目录重叠”用例。

### 4.9 数据迁移（一次性，执行前需用户确认组名）

现有 88 个 txt 为扁平结构，迁移到组目录后才能被去重识别：

```bash
mkdir -p "model_data/output/<组名>/labels_txt"
mv model_data/output/labels_txt/win_*.txt "model_data/output/<组名>/labels_txt/"
rmdir model_data/output/labels_txt
```

组名取当次使用的 CSV 文件名解析结果（若沿用 `model_data/csv` 的现有样例，就是用户重命名后的值）。DB 中 88 行不动；`data_pose.video_url` 仍指向视频文件，与 txt 位置无关。

## 5. 假设与边界

- 一个输出根可容纳多个组；一个视频文件夹视为“同一组本次采集”的视频，文件夹混多组只警告不阻断。
- CSV 文件名里的 14 位时间**只用于组名展示**；窗口起点仍完全来自 CSV 首行（不拿文件名时间反推），因此时间差提示以“本次首个保留窗口 - 组内最后窗口 endMs”计算。
- txt 格式、`win_XXXXXX` 命名、桌面工具兼容性不变。
- 注册表可以被手工删除，执行时会重建；不会作为去重依据。
- 旧 `plan.json`（无 `group/append`）仍可查看，但不能再执行（`append` 缺失 → `PLAN_STALE`，提示重新扫描）。

## 6. 验证步骤

```bash
# 1. 类型检查
pnpm typecheck

# 2. 后端测试（需要本机 PostgreSQL 与 FastAPI 已启动）
pnpm --filter @nine-api/api test        # 以仓库实际脚本名为准

# 3. 手工流程
#   a. 把 CSV 重命名成 qiqi_small_20261228123022.csv
#   b. 迁移现有 88 个 txt 到 model_data/output/qiqi_small/labels_txt
#   c. 页面提交：应显示“已有 88 个窗口 / 跳过 88 / 新增 0”并拒绝（NOTHING_TO_APPEND）
#   d. 换一份起点后移 2 秒的 CSV 再提交：应显示跳过 87、新增 1，执行后组内出现 win_000088.txt
#   e. 检查 model_data/output/collections.txt 行数与最后窗口时间
```

## 7. 后续（本次不做）

- 数据库加 `collection` 字段（等物理切片/正式标注接入时，按新 ADR 落地）。
- 物理视频切片与 `materialized=true`。
- 组级权限分配（超管按组分配标注员）。
