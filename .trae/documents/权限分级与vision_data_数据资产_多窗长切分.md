# 权限分级（vision_data）+ 元数据显隐 + 数据资产圆盘 + 2/3/4/5 秒切分实施计划

## 1. Summary

本轮目标（按 2026-12-31 用户确认口径）：

1. **权限分级与可开关权限**（2026-12-31 用户修订口径）：`role` 表新增 `vision_data`（中文名“可视化前端元数据”），权限分为 **通用权限 / 一级权限 / 二级权限** 三组：
   - **一级权限**（超管可用左右两个开关分别控制「普通管理员」「标注员」）：`标注数据`（`canLabel`）、`可视化前端元数据`（`visionData`）。
   - **二级权限**（写死仅超管可见/可用，保留卡片展示但不可点开、无开关）：`查看标注进度`（`canViewProgress`）、`查看他人结果`（`canViewOthersResults`）、`数据导入与切分`（`canImportSplit`）、`数据资产`（`dataAssets`，展示项无权限列）。
   - **通用权限**：本轮先不做，保留分组定义与渲染扩展位，不放卡片。
   - 迁移时同步把二级权限三项在 `admin` / `annotator` 行归零（仅 `super_admin` 为 true；因此 `admin` 的 `canViewProgress` 从原来的 true 变为 false，符合新口径）。
2. **标注页元数据显隐按钮**：`/app/pose` 的“当前片段”面板新增始终可见的「隐藏/展开元数据」按钮；普通管理员与标注员默认展开（`vision_data = true`），超管可在权限页一级权限卡片关闭；关闭后对应角色默认隐藏元数据，点击按钮提示“暂无权限”。`vision_data` 只控制前端元数据展示，不改接口返回内容。
3. **数据资产**：个人主页新增可点击的“数据资产”菜单/面板（二级权限：仅超管可打开，其他角色入口可见但点开是无权限/锁定面板）。接口 `GET /api/data-assets` 仅超管可读，返回姿态数据按 `segment_seconds` 聚合的数量/占比（两个圆盘：姿态数据 + 音频空态）。
4. **多窗长样例切分**：保留现有 89 条主 2 秒数据，清理 11 条 `split-test` 残留行，用同一份 `qiqi_large_20261228123023.csv` + `qiqi_large_20261228123023.mp4` 追加切出 3/4/5 秒窗口（59/44/35 窗），使数据资产圆盘有 2/3/4/5 秒真实占比（总计 227 窗）。

## 2. Current State Analysis

- **权限存储**：`apps/api/prisma/schema.prisma` 的 `Role`（L22-34）有 `canLabel / canViewProgress / canViewOthersResults / canImportSplit` 四个布尔列；种子在 `apps/api/prisma/migrations/20261222051833_core_minimal_5_tables/migration.sql` L132-138（annotator: t/f/f/f；admin: f/t/f/f；super_admin: 全 true）。
- **权限 API**：`apps/api/src/routes/auth.ts` 的 `RoleSummary`（L40-47）与 `publicUser()`（L56-70）只回传四布尔；`apps/api/src/auth/require-user.ts` L12 `PermissionKey` 也只有四项。`auth/me` 缓存于前端 Pinia，权限修改后需刷新/重登生效。
- **权限页与个人主页**：
  - `apps/web/src/profilePermissions.ts` L17-38 定义四张只读卡片配置；`AppPermissionsView.vue` 只展示当前账号 own 权限（无编辑能力，也没有角色列表接口）。
  - `AppProfileView.vue` 侧栏 L176-235 是 `SettingsPanel`（`'overview' | 'password' | 'privacy' | 'danger'`，L16）+ 一个 `RouterLink` “我的权限”（L202-205）；右侧用 `v-if/v-else-if/v-else` 切面板（L237-344）。这是新增“数据资产”面板的现成模式。
- **姿态页元数据**：`AppPoseView.vue` L583-663 的 `<aside class="clip-panel">` 里，`<dl class="clip-facts">`（L588-617）展示当前方案/源视频/时间区间/切换耗时/切分时长/宠物体型/片段编号；无折叠按钮。窄屏（≤980px）`.clip-panel` 为两列 grid（L1432-1456），隐藏 `.clip-facts` 时需补 `.annotation-box` 跨列样式。
- **数据资产现状**：全仓没有 data-assets 路由/DTO/圆盘组件；唯一图表组件为 `components/ProfileActivityChart.vue`（纯 props、内联 SVG、项目米白/绿色视觉）。
- **当前数据库实际数据**（只读查询）：
  - `data_video` 100 行：2 秒 97 行（其中 89 行来自主样例 `qiqi_large_20261228123023.csv`，8 行来自 split-test 夹具）、3 秒 2 行、5 秒 1 行、4 秒 0 行；全部 `materialized=true`。
  - `data_pose` 100 行，`source_table` 分布：主样例 89 行、`qiqi_large_20261228123024.csv` 9 行、`qiqi_large_20261228123028.csv` 2 行（后两者共 11 行为测试夹具残留）。
  - `annotation_result` 0 行、`salary_counter` 0 行，因此清理 11 行无外键/结果影响。
- **只读预演结果**（用现有 `readAndValidateCsv` + `discoverVideos` + `buildWindowPlan` 对主样例 CSV + 视频计算）：
  - 2 秒 89 窗（39.2%）、3 秒 59 窗（26.0%）、4 秒 44 窗（19.4%）、5 秒 35 窗（15.4%），共 227 窗。
- **输出根限制**：`split/groups.ts` 的受管输出根要求 `<root>/<组名>_{small|large}/labels_txt|clips|posters`，同组窗口按时间区间去重；因此不同窗长必须使用各自独立输出根。`runtime-data/` 已在 `.gitignore` 中忽略，适合存放新切片产物；`model_data/**` 被放行入库，不适合塞入大量新切片。
- **测试现状**：`core-schema.test.ts` L84-115 精确断言 role 三行四布尔种子；`auth.test.ts` L75-80 精确断言 superadmin 的 `permissions` 对象；新增权限列后两者都要同步。

## 3. Proposed Changes

### 3.1 数据库与 Prisma

1. `apps/api/prisma/schema.prisma`
   - `Role` 增加：`visionData Boolean @default(true) @map("vision_data")`。
   - 其余模型不动；`data_video` / `data_pose` 不变（数据资产直接聚合现有表）。

2. 新迁移 `apps/api/prisma/migrations/20261231233000_add_role_vision_data/`
   - `migration.sql`（顶部 `--` 模块注释）：
     ```sql
     ALTER TABLE "role" ADD COLUMN "vision_data" BOOLEAN NOT NULL DEFAULT true;
     COMMENT ON COLUMN "role"."vision_data" IS '可视化前端元数据：控制标注页当前片段元数据的显示/隐藏（前端展示权限）';
     -- 二级权限写死仅超管：查看进度 / 查看他人结果 / 导入切分
     UPDATE "role"
       SET "can_view_progress" = ("role_code" = 'super_admin'),
           "can_view_others_results" = ("role_code" = 'super_admin'),
           "can_import_split" = ("role_code" = 'super_admin');
     ```
   - `down.sql`：`ALTER TABLE "role" DROP COLUMN "vision_data";` 并恢复 admin 的 `can_view_progress = true`（其余二级权限按迁移前 seed 恢复：annotator/admin 均 false、super_admin true）。
   - 默认 `true` 使现有三行（含新插入行）都默认展开：annotator/admin 默认 true（用户口径“除了超管之外，所有人默认展开，由超管关闭”），super_admin 锁定 true。
   - 迁移后 role 权限矩阵（`vision_data` 全为 true）：
     | 角色 | canLabel | visionData | canViewProgress | canViewOthersResults | canImportSplit |
     |---|---:|---:|---:|---:|---:|
     | annotator | true | true | false | false | false |
     | admin | false | true | false | false | false |
     | super_admin | true | true | true | true | true |
   - 执行：`pnpm --filter @nine-axis-label/api exec prisma migrate deploy` + 自动 `prisma generate`。

### 3.2 后端权限位与权限管理接口

3. `apps/api/src/auth/require-user.ts`
   - `PermissionKey` 联合类型加入 `'visionData'`（`visionData` 为前端展示权限，后端接口暂不拦截，但保持键集合与 `role` 同步）。

4. `apps/api/src/routes/auth.ts`
   - `RoleSummary` 与 `publicUser()` 的 `permissions` 对象加入 `visionData: user.role.visionData`。
   - 登录、`/auth/me`、超管建号/列表都会自动返回新键。

5. 新建 `apps/api/src/routes/roles.ts`（顶部模块注释）
   - `GET /api/roles/permissions`：仅 `super_admin`（`roleCode === 'super_admin'`，非超管 403 `FORBIDDEN`，未登录 401）；返回三行角色：
     ```ts
     { roles: [
       { roleCode, roleName, permissions: { canLabel, canViewProgress, canViewOthersResults, canImportSplit, visionData } },
       ...
     ] }
     ```
   - `PATCH /api/roles/:roleCode/permissions`：仅 `super_admin`；body 为下述字段的任意非空子集（Zod `.strict()`）：
     - 允许（一级权限）：`canLabel`、`visionData`（布尔）。
     - 目标角色仅允许 `admin` / `annotator`；`super_admin` 返回 403 `ROLE_LOCKED`（超管永远全开，不允许修改自己）。
     - `canViewProgress` / `canViewOthersResults` / `canImportSplit` 属于二级权限、不可修改 → 400 `PERMISSION_READONLY`；未知字段/空体/非布尔 → 400 `INVALID_INPUT`。
     - 更新成功后返回 `{ role: { roleCode, roleName, permissions } }`。
   - 权限变更写入 `role` 表后，所有 `requirePermission` 与 `pose-clips` 等读取 `user.role` 的接口即时生效（前端需刷新/重登获取新的 `/auth/me`）。

6. 新建 `apps/api/src/routes/data-assets.ts`（顶部模块注释）
   - `GET /api/data-assets`：未登录 401；非 `super_admin`（按 `roleCode`）403 `FORBIDDEN`。
   - 查询 `prisma.dataVideo.groupBy({ by: ['segmentSeconds'], _count: { _all: true } })`，按 `segmentSeconds` 升序。
   - 计算 `total = sum(count)`；每项 `percent = total === 0 ? 0 : Math.round((count / total) * 1000) / 10`。
   - 返回：
     ```json
     {
       "pose": { "total": 227, "segments": [
         { "segmentSeconds": 2, "count": 89, "percent": 39.2 },
         { "segmentSeconds": 3, "count": 59, "percent": 26.0 },
         { "segmentSeconds": 4, "count": 44, "percent": 19.4 },
         { "segmentSeconds": 5, "count": 35, "percent": 15.4 }
       ] },
       "audio": { "total": 0, "segments": [] }
     }
     ```
   - 空库时 `pose.total=0, pose.segments=[]`，音频固定空占位。

7. `apps/api/src/app.ts`
   - 注册 `rolesRoutes` 与 `dataAssetsRoutes`（放在 auth 之后即可）。

### 3.3 前端权限模型与权限管理页

8. `apps/web/src/stores/auth.ts`
   - `AuthUser.permissions` 增加 `visionData: boolean`。

9. `apps/web/src/profilePermissions.ts`
   - `PermissionInfo` 增加 `group: 'general' | 'level1' | 'level2'`。
   - 分组映射（本轮口径）：
     - `general`（通用权限）：**本轮无项，先不做**；保留类型与分组渲染逻辑，空组不渲染。
     - `level1`（一级权限，可双开关）：`canLabel`（标题“标注数据”）、新增 `visionData`。
     - `level2`（二级权限，写死仅超管、无开关）：`canViewProgress`（查看标注进度）、`canViewOthersResults`（查看他人结果）、`canImportSplit`（数据导入与切分）。
   - 新增 `visionData` 卡片：
     - title：`可视化前端元数据`
     - description（备注）：`控制标注页“当前片段”元数据的隐藏与展开；普通管理员与标注员默认开启，超管可关闭。关闭后对应角色默认看不到元数据，点击按钮会提示暂无权限。`
     - group：`level1`
   - 新增二级功能的展示项（非权限列）：`dataAssets` 卡片 `{ key: 'dataAssets', group: 'level2', title: '数据资产', description: '查看姿态与音频数据资产统计（仓库），仅超级管理员可使用。' }`；可用单独常量 `LEVEL2_EXTRA_CARDS` 或在 `PermissionInfo.key` 上做联合类型并在视图层区分。
   - `AppProfileView` 的 `allowedCount` 只统计真实权限键，避免把 `dataAssets` 计入。

10. `apps/web/src/views/AppPermissionsView.vue`
    - 保留现有页面与视觉，改为按组渲染（空组跳过；通用权限本轮不显示）：
      - **通用权限**：空组，不渲染（类型与配置保留供后续）。
      - **一级权限**：`标注数据`（`canLabel`）与 `可视化前端元数据`（`visionData`）两张卡片，每条含标题 + 备注文字。超管视角每张卡片含左右两个开关：
        - 左开关：普通管理员（`roleCode='admin'`）
        - 右开关：标注员（`roleCode='annotator'`）
        - 开关为无障碍 `role="switch"` / `:aria-checked`，点击调 `PATCH /roles/:roleCode/permissions`，保存中禁用该开关，失败显示行内错误并回滚本地值；数据来自 `GET /roles/permissions`（超管进入页面时加载，含 loading/错误重试）。
        - 卡片同时显示“超管默认开启”的锁定状态（无开关）。
      - **二级权限**：`查看标注进度`、`查看他人结果`、`数据导入与切分`（`canImportSplit`）、`数据资产` 卡片，显示标题 + 备注 + 锁定徽标“仅超级管理员”，**不显示开关**；`canImportSplit` 卡片在超管视角保留“进入导入与切分 →”链接（原逻辑），非超管显示“仅超管可使用”；`数据资产` 卡片对所有人只读展示（不可点）。
      - 非超管视角：不请求 `/roles/permissions`，按原方式只读展示自己的状态（一级权限显示允许/不允许；二级权限显示仅超管）。
    - 更新底部说明文案：一级权限由超管用左右开关分别控制普通管理员/标注员，二级权限写死仅超管，通用权限暂未启用，权限来自 `role` 表。

### 3.4 个人主页“数据资产”面板与圆盘组件

11. 新建 `apps/web/src/dataAssets.ts`（顶部模块注释）
    - DTO：`DataAssetSegment { segmentSeconds: number; count: number; percent: number }`、`DataAssetSlice { total: number; segments: DataAssetSegment[] }`、`DataAssetsResponse { pose: DataAssetSlice; audio: DataAssetSlice }`。

12. 新建 `apps/web/src/components/DataAssetDonut.vue`（顶部 HTML 模块注释）
    - 纯 props：`title`、`unit`（如“段”）、`total`、`segments: { label: string; value: number; percent: number }[]`、`emptyText`。
    - 内联 SVG 圆环（`viewBox 0 0 240 240` 或 280 宽），按占比绘制 4 段圆弧/`stroke-dasharray`；中心显示总数与“段”；下方图例列出每段名称、数量、百分比；`role="img"` + `:aria-label`。
    - 空态（total=0 或 segments 为空）：显示灰绿空环 + `emptyText`。
    - 配色沿用项目现有米白/墨绿/金/薄荷色系（不引外链、不依赖图表库）；响应式与 `prefers-reduced-motion` 兼容。

13. `apps/web/src/views/AppProfileView.vue`
    - `SettingsPanel` 增加 `'assets'`。
    - 左侧导航在“我的权限”后新增按钮 `数据资产`（对所有角色显示，保持“可视化但点不开”的约定）。
    - 右侧新增 `v-else-if="activePanel === 'assets'"` 面板：
      - 非 `super_admin`：显示锁定提示“暂无权限 / 数据资产仅超级管理员可查看”，不发请求。
      - `super_admin`：首次打开时 `http.get<DataAssetsResponse>('/data-assets')`（loading / 失败重试），并排渲染两张 `DataAssetDonut`：
        - 姿态数据：`segments` 映射为 `2 秒段 / 3 秒段 / 4 秒段 / 5 秒段`（动态取实际秒数），显示总数与占比。
        - 音频数据：空态（`total=0`，`emptyText='暂无音频数据'`），不接音频逻辑。
    - 更新模块注释与侧栏说明。

### 3.5 姿态标注页元数据显隐按钮

14. `apps/web/src/views/AppPoseView.vue`
    - 新增状态/计算：
      - `const visionDataAllowed = computed(() => auth.user?.roleCode === 'super_admin' || auth.user?.permissions.visionData === true)`
      - `const metadataExpanded = ref(true)`，当用户权限加载后：若 `!visionDataAllowed` 则强制折叠；若允许则默认展开（保持本地切换结果跨片段）。
      - `metadataDeniedNotice = ref(false)` + 定时器（2 秒自动消失，`onBeforeUnmount` 清理）。
    - 在“当前片段”面板标题区（`h2#clip-panel-title` 右侧或 `panel-lead` 下）加入始终可见按钮：
      - 文案：展开时“隐藏元数据”，折叠时“展开元数据”；`aria-expanded` 同步。
      - 点击逻辑：无权限 → 仅显示行内提示 `暂无权限`（不改变折叠状态，保持元数据隐藏）；有权限 → 切换 `metadataExpanded`。
      - 不修改接口，不隐藏视频/标签/进度/状态等标注必需区域。
    - `<dl class="clip-facts">` 改为 `v-if="metadataExpanded"` 或 `v-show`；并在 `.clip-panel` 上加 `clip-panel--facts-hidden` 类，窄屏下 `.annotation-box { grid-column: 1 / -1; }`，避免隐藏后布局错位。
    - 更新模块注释。

### 3.6 多窗长样例数据切分（后台操作）

15. 新建一次性脚本 `scripts/recut-pose-assets.mjs`（顶部模块注释；不打印密码/Cookie）
    - 读取 `apps/api/.env` 的 `DATABASE_URL` 与 `DEV_INITIAL_PASSWORD`（不输出）。
    - 清理测试残留（仅当 `annotation_result` 行数为 0 才执行，否则中止）：
      - 选出 `data_pose` 中 `source_table <> 'qiqi_large_20261228123023.csv'` 的 11 行及其 `video_id`；
      - 事务内先 `DELETE data_pose` 再 `DELETE data_video`（对应 id）；不删除 `model_data/split-test` 磁盘文件。
    - 依次对 `windowSeconds = 3, 4, 5` 调现有 HTTP API（超管登录）：
      - `POST /api/split-plans`（multipart：`file=model_data/csv/qiqi_large_20261228123023.csv`、`videoDir=绝对路径 model_data/video`、`outputDir=绝对路径 runtime-data/media/pose-assets/{n}s`、`windowSeconds=n`、`ignoreMismatchedVideos='true'`）
      - 轮询 `GET /api/split-plans/current` 直到 `pending_review`（失败则打印错误退出）
      - `POST /api/split-plans/:planId/confirm`（`planHash`、`acknowledgedWarnings: true`）
      - 轮询直到 `completed`（失败则退出），打印各窗长 `txtCount/dataPoseCount/dataVideoCount` 与输出目录。
    - 输出根不会与现有 `model_data/output` 冲突；若目标目录已存在含组目录则中止，提示手工清理。
    - 2 秒保持现有 89 行与 `model_data/output/qiqi_large` 不动。

### 3.7 测试与文档

16. 后端测试
    - `apps/api/test/core-schema.test.ts`：三行 role 期望对象补 `visionData: true`，并把 `admin.canViewProgress` 期望从 `true` 改为 `false`（二级权限仅超管）。
    - `apps/api/test/auth.test.ts`：superadmin 登录 `permissions` `toEqual` 补 `visionData: true`。
    - 新建 `apps/api/test/role-permissions.test.ts`：
      - 未登录 401；admin/annotator 访问 GET/PATCH 403；
      - superadmin GET 返回三角色与全部权限键；
      - superadmin PATCH `annotator.visionData=false` → annotator 的 `/auth/me` 返回 `visionData:false` → PATCH 恢复 true；同样验证 `admin.canLabel=true` 后可改回；
      - PATCH `annotator.canLabel=false` 生效并恢复（验证一级权限可开关）；
      - PATCH `super_admin` → `ROLE_LOCKED`；PATCH `canViewProgress` / `canViewOthersResults` / `canImportSplit` → `PERMISSION_READONLY`；PATCH 未知字段/空体 → 400；
      - **在 `try/finally` 或 `afterAll` 中恢复 role 三行原始值**，避免污染共享数据库。
    - 新建 `apps/api/test/data-assets.test.ts`：
      - 未登录 401；admin/annotator 403；superadmin 200；
      - 用测试内 `prisma.dataVideo.groupBy` 计算期望，与响应 `pose.total/segments` 比对（不写数据、不依赖固定 227 行）；`audio.total===0 && segments.length===0`；百分比保留 1 位。
17. 前端验证：`pnpm --filter @nine-axis-label/web typecheck`、`pnpm --filter @nine-axis-label/web build`；无头 Edge/人工检查：
    - 超管登录 `/app/profile/permissions`：一级权限（标注数据、可视化前端元数据）卡片有左右两个开关（普通管理员/标注员），二级权限（查看标注进度、查看他人结果、数据导入与切分、数据资产）卡片显示“仅超级管理员”且无开关；通用权限组不出现；切换 `visionData`/`canLabel` 开关成功并可切回。
    - 超管登录 `/app/profile`：侧栏有“数据资产”，打开显示姿态数据圆盘（2/3/4/5 秒各自数量与百分比，总计 227）和音频空态圆盘。
    - 标注员/管理员登录：`/app/profile` 可见“数据资产”入口，点开是暂无权限/锁定提示；`/app/profile/permissions` 只读，可见二级权限被锁定；`/app/pose` 有“隐藏/展开元数据”按钮：默认展开（`visionData=true`），超管关闭后标注员刷新/重登，元数据默认隐藏，点击按钮提示“暂无权限”。
18. 文档（按 AGENTS §3 第 5/6 条）：
    - 新增 `docs/adr/ADR-0016-权限分级与前端元数据权限及数据资产.md`（Accepted）：记录 `role.vision_data`、通用/一级/二级权限分组、二级权限写死超管、数据资产仅超管、元数据按钮仅前端展示权限、多窗长样例切分口径；更新 `docs/adr/README.md`（下一篇 0017）。
    - 更新 `docs/数据模型对齐.md`（role 字段与权限矩阵加 `vision_data` 默认 true；说明权限开关与二级权限）；`apps/api/prisma/README.md`（新迁移与 role 列）；`apps/api/README.md`、`apps/web/README.md`；`docs/README.md` 索引；`AGENTS.md` 第 2 节阶段条目；`docs/开发过程记录.md` 追加本轮流水（不含密钥/密码）。
    - 模块注释：`roles.ts`、`data-assets.ts`、`dataAssets.ts`、`DataAssetDonut.vue`、`scripts/recut-pose-assets.mjs` 顶部必须写；修改了的 `AppPoseView.vue` / `AppProfileView.vue` / `AppPermissionsView.vue` / `auth.ts` 等同步职责描述。

## 4. Assumptions & Decisions

- **`vision_data` 语义**：属于一级权限（本轮暂与 `canLabel` 同组，由超管左右开关控制），只控制 `/app/pose` 前端“当前片段”元数据的展示/隐藏（`permissions.visionData`，DB 列 `role.vision_data`）；后端接口不删除/不隐藏视频元数据，仅前端门控。
- **权限分级（2026-12-31 用户修订）**：
  - `一级权限`（可分别开关给 `admin` / `annotator`，超管左右开关）：`标注数据`（`canLabel`）以及本轮新增的 `可视化前端元数据`（`vision_data`）。把 `vision_data` 放在一级权限，是因为本轮需要让超管能关闭它，而通用权限按要求暂不做；若后续要把它挪到通用权限分组，只需改配置 `group`。
  - `二级权限`（写死仅 `super_admin`，仅展示锁定卡片、不支持修改）：`查看标注进度`、`查看他人结果`、`数据导入与切分`、`数据资产`（数据资产为展示项，无权限列）。
  - `通用权限`：本轮先不做，保留分组常量与渲染扩展位，空组不渲染。
  - `super_admin` 自身全部权限锁定为 true。
- **元数据默认状态**：除超管外所有人默认展开（`vision_data` 默认 true）；超管在权限页关闭某角色后，该角色默认隐藏元数据、按钮仍可见、点击提示“暂无权限”；超管始终可以隐藏/展开。
- **数据资产可见性**：写死超管可看；其他角色在个人主页可见“数据资产”菜单入口，但点开只显示无权限面板；`GET /api/data-assets` 对非超管返回 403；不新增数据资产权限列。
- **权限变更生效时机**：写入 `role` 后接口即时生效；前端因 `/auth/me` 缓存，需刷新页面或重新登录看到新权限（与现有体系一致）。
- **切分清理范围**：只删 11 条非主样例的 `data_pose`/`data_video` 测试残留；保留现有 89 条 2 秒数据与 `model_data/split-test` 文件；3/4/5 秒输出到 `runtime-data/media/pose-assets/{3s,4s,5s}`（受管结构、gitignored），避免污染 `model_data`。
- **不新增表/不合并 data_pose 与 data_video**；数据资产只读聚合 `data_video`。
- 需要重启当前运行中的 API 进程以加载新路由/新 Prisma 生成物；Web 由 Vite 热更新（或重启）。数据库迁移前先确认现有 PG（`tools/postgres` 16.10）运行中。

## 5. Implementation Order

1. 后端：schema + 新迁移 + `prisma migrate deploy` + generate。
2. 后端：`publicUser`/`PermissionKey` + `roles.ts` + `data-assets.ts` + `app.ts` 注册 + 测试。
3. 前端：`auth.ts`、`profilePermissions.ts`、`AppPermissionsView.vue`、`dataAssets.ts`、`DataAssetDonut.vue`、`AppProfileView.vue`、`AppPoseView.vue`。
4. 重启 API，跑一次性脚本清理 11 行并切 2/3/4/5 秒中的 3/4/5 秒（验证 DB：2s 89 / 3s 59 / 4s 44 / 5s 35 = 227；文件与 poster 存在）。
5. 验证：API 全量测试（`pnpm --filter @nine-axis-label/api test`，注意测试后确认 role 值恢复、数据资产行数与预期一致）、根 `pnpm typecheck`、`pnpm build`、前端浏览器检查 + 必要截图。
6. 文档/README/ADR/开发过程记录更新。

## 6. Verification

- `GET /api/data-assets`（superadmin）返回 `pose.total=227`、四段 2/3/4/5 秒计数 89/59/44/35 及占比 39.2/26.0/19.4/15.4；admin/annotator 403；未登录 401。
- SQL/脚本核对 `data_video` 与 `data_pose` 分组均为 89/59/44/35，且新 clips/posters/txt 文件存在、无孤立行；`annotation_result` 仍为 0。
- 权限接口：superadmin 开关 `visionData` 能改变 annotator/admin 的 `/auth/me` 返回值；`super_admin` 与 `canImportSplit` 不可改；非超管 403。
- `pnpm --filter @nine-axis-label/api test` 全过（新增权限/资产测试并恢复 role 状态）；`pnpm typecheck`、`pnpm build` 通过。
- 浏览器：超管权限页双开关与二级锁定卡片、数据资产双圆盘（227 总数 + 4 段占比 + 音频空态）；标注员元数据按钮默认展开、无权限点击提示“暂无权限”、关闭权限后默认隐藏；移动端无横向溢出；无未捕获异常。
