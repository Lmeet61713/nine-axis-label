# web
> **2027-01-02（五，最新）**：`/app/audio` 改为超管**音频候选工作台**（`AppAudioView.vue`）：扫描受管文件夹、base/tuned 可选、阈值/区间与 GPU 默认、任务轮询、候选列表与 Range 源预览、非超管拒绝且不请求音频接口；`/app/accounts` 新增超管账号管理页（`AppAccountsView.vue`）；`/app/pose` 增加小集群列表/进度与集群内导航（每 5 窗一组，上下段与预热/自动前进不跨集群）；顶栏按 `canManageUsers` 增“账号管理”；`appSections` 音频卡不再“即将开放”。无头 Edge 2027-01-02 新功能 **账号+姿态 31 项**、**音频工作台 32 项**通过；根 typecheck/build 通过。旧 `AppAnnotationView.vue` 不再挂路由，仅保留历史文件（后续可清理）。
>
> **2027-01-02 后续（上一轮）**：新增仅超管 `/app/audit` 审计记录页（筛选、分页、展开旧/新 JSON、只读）；顶栏在原导航后为超管增加“审计记录”；权限页二级权限新增“数据导出”“账号创建管理”两张锁定卡（预留，无开关）；`AuthUser.permissions` 增 `canExportData`/`canManageUsers`。无头 Edge **34 项**检查通过（含审计筛选/展开/分页/日期、非超管拒绝、原页面冒烟），`vue-tsc --noEmit`/build 通过。
>
> **2027-01-02 权限调整（上一轮）**：`profilePermissions.ts` 把“查看他人结果”从二级锁定移到一级权限；超管可分别开关普通管理员（默认开）和标注员（默认关），超管固定开。管理员姿态页可见其他槽位标签与标注人显示名，标注员默认不可见；无头 Edge **9 项**检查通过，根 `typecheck`/`build` 通过。
>
> **2027-01-02 当前状态（上一轮）**：新增 `/app/review` 抄送终判页（仅 `canHandleConfuse` 可见）、`AssistantWidget.vue` 全局 AI 问答浮窗（内部页右下角、单轮、未接知识库）、姿态页满 5 票冻结/过期 token/众数/抄送/管理员终判状态提示、权限页“处理抄送标注”开关；顶栏在原三栏目后按权限显示“抄送处理”。`vue-tsc --noEmit`、生产 build 通过；无头 Edge 14 项通过（真实 AI 回答、权限开关默认值、管理员空态、标注员拒绝态、公开首页无浮窗；无 page error）。
>
> 下面旧状态段中的“只输出 txt / 实验切片 / 正式标注未接入 / 只有两个一级权限”等是历史记录；当前文件与行为以本段和 `AppReviewView.vue`、`AssistantWidget.vue`、`AppPoseView.vue`、`profilePermissions.ts` 为准。

> 历史状态（至 2027-01-01）：品牌首屏（含 2026-12-23 开场三幕首版）、开发登录、内部首页三栏目、个人主页第一版、**CSV 切分计划页（2026-12-28，ADR-0015）**与**姿态标注实验切片视频预览（2026-12-27，ADR-0014）**已就绪——`/app/data/import` 允许超管上传 CSV + 视频文件夹 + 输出文件夹，扫描 2 秒窗计划后同页审阅/确认，执行只输出 txt 并写 `data_pose`/`data_video`；姿态页 `/app/pose` 只读展示已实体化的切片。正式标注/标签提交、物理视频切片、真实视频时钟校准与分配页面尚未接入。

## 目的

浏览器端应用：品牌首屏、开发登录、内部首页三栏目，当前姿态页已接入实验切片预览播放器，后续承接正式标注工作台（逐段打标、提交等）与管理端（账号/进度/导出等）。当前不伪造统计或标注交互。

## 技术栈

- **Vue 3 + TypeScript + Vite + Element Plus** + Vue Router + Pinia + Axios
- 开发期 Vite 代理 `/api` → `http://127.0.0.1:3000`（同源，无需 CORS）
- 类型检查 `vue-tsc --noEmit`；构建 `vite build`

## 2027-01-02 增量（上一轮：切分/多人/审计/AI；权限调整见文件顶部）

- `src/components/AssistantWidget.vue`：挂在 `AppShell` 上的全局 AI 问答浮点/浮窗；只在 `/app` 内部页（公开首页/登录页无）；点击开关、Esc 关闭、关闭清空；单轮提问调用 `POST /api/assistant/ask`；固定免责提示“尚未接入公司知识库/标注规范”；纯文本渲染；后端未配置/超时/错误显示后端友好消息；不保存历史。
- `src/views/AppReviewView.vue` + 路由 `/app/review`：仅 `canHandleConfuse` 的 active 用户可见/可请求；待处理/已处理 tab、来源编号、类型（当前仅姿态）、五票分布、终判/处理人/时间、视频预览、选标签提交；并发 409 刷新并保留列表错误提示；无权限显示拒绝卡片、不发队列请求。
- `AppPoseView.vue`：提交体新增 `expectedUpdatedAt`（编辑本人标签必带）；满 5 票冻结标签与提交；显示 `voteState`（多数定稿/抄送/管理员终判/收集）；提交后更新本人 `updatedAt`/filled/状态；状态来自后端，前端不硬算众数。
- `profilePermissions.ts` / `AppPermissionsView.vue`：一级权限现含“处理抄送标注”（`canHandleConfuse`）与“查看他人结果”（`canViewOthersResults`，2027-01-02 从二级上移；admin 默认开、annotator 默认关、超管固定开）；`AuthUser.permissions`、`poseClips.ts` DTO 同步新字段/新权限。
- `AppShell.vue`：三业务栏目保留；有 `canHandleConfuse` 时在导航追加“抄送处理”，并挂载 `AssistantWidget`。
- 验证：类型检查与 build 通过；无头 Edge 14 项通过；截图/JSON 结果位于运行时忽略目录 `runtime-data/verification-20270102/`；控制台 401 为登录页正常 `/api/auth/me` 探测、404 为既有 favicon 缺失，无页面异常。

## 2027-01-02 后续增量（审计页、预留权限卡）

- `src/views/AppAuditView.vue` + 路由 `/app/audit`：仅 `super_admin`；读取 `GET /api/audit-logs`，支持实体/动作/操作者/开始-结束日期筛选与分页；点击行展开 `old_row`/`new_row` JSON；操作者下拉来自 `GET /api/auth/users`；非超管显示拒绝态且不发审计请求；只读、不改删。
- `src/components/AppShell.vue`：顶栏在“抄送处理”之后按 `isSuperAdmin` 增加“审计记录”导航。
- `src/profilePermissions.ts` / `AppPermissionsView.vue`：二级权限新增“数据导出”“账号创建管理”两张锁定卡（`canExportData`、`canManageUsers`，固定仅超管，无开关；导出与完整账号管理均未实现）；一级权限仍为四项。
- `src/stores/auth.ts`：权限类型补 `canExportData`、`canManageUsers`；`router/index.ts` 注册 `app-audit`；`AppPermissionsView.vue`/`AppAuditView.vue` 顶部模块注释同步。
- 验证：`vue-tsc --noEmit`、build 通过；无头 Edge（`runtime-data/verify-audit-20270102.py`）**34 项通过**，截图/结果在 `runtime-data/verification-20270102/`；审计页日期筛选依赖 API 连接会话 UTC（ADR-0029）。

## 2027-01-02 后续增量（音频工作台、账号管理、姿态小集群）

- `src/views/AppAudioView.vue` + 路由 `/app/audio`：仅 `super_admin` 初始化并请求 `/audio/config`、`/audio/candidates`、`/audio/jobs`；非超管只显示拒绝态、不请求音频接口。步骤：扫描受管文件夹（允许根可点击填入、递归列表默认全选、视频/音频标签与大小）→ 选 base/tuned、调整低/高阈值与最短/最长区间、默认 GPU(cuda)/显式 CPU → 提交 `/audio/analyze` 并约 1.2s 轮询任务（完成展示 candidate/removed/fileCount/actualDevice/elapsed/referenceSet/reportPath/scoreCache；失败展示 errorCode/error；内存队列重启丢失提示）→ 按空间筛选候选、显示 score/写入时间，选择候选以 Range 读源并在 `loadedmetadata` 定位 `startMs/1000`、到 `endMs-15ms` 自动暂停并给“重听”。不提供标注/发布/丢弃；不落永久切片；临时参考警告显著。
- `src/views/AppAccountsView.vue` + 路由 `/app/accounts`：仅 `canManageUsers` 加载列表与非空请求；列表显示显示名/登录账号/角色/状态/创建时间；创建账号（可随机生成 16 位密码、默认掩码、不回显/不日志）；停用/启用（PATCH）、重置密码弹窗（成功后清空输入并关闭）、显示名；不提供删除/改角色/强制首次改密；明确重置密码不吊销现有 Cookie、再次启用未过期旧 Cookie 可能恢复。
- `src/views/AppPoseView.vue`：当前方案增加集群列表/标注进度（当前账号已标注窗口数；tooltip 同时给五票已满数）；点击切换集群，上一段/下一段、三路预热与提交后自动前进仅当前集群内，边界禁用；无集群旧/测试数据回退线性；混合数据补“未分组”组。
- `src/components/AppShell.vue`：顶栏按 `canManageUsers` 增“账号管理”；移动端导航改为可横向滚动，避免 6 项挤压。`src/appSections.ts`：音频卡 `upcoming:false`，说明改为超管音频候选工作台。`src/profilePermissions.ts`：账号/导出权限说明同步现状。
- 验证：`runtime-data/verify-accounts-pose-20270102.py` 31 项、`runtime-data/verify-audio-workbench-20270102.py` 32 项通过；截图在 `runtime-data/verification-20270102/`；控制台只有登录前 `/auth/me` 401 探测与既有 favicon 404，无 page error。根 typecheck/build 通过。

## 当前内容（历史流水，至 2027-01-01；当前增量见上）

- `src/main.ts`：挂载 Pinia、Router、Element Plus（中文 locale）与全局样式；Pinia 先于 Router 安装，供路由守卫读取登录态
- `src/router/index.ts`：公开路由 `/` → `LandingView`、`/login` → `LoginView`、`/scaffold` → `HomeView`，`/landing` 重定向到 `/`；内部路由 `/app` 使用同时含顶栏与 `RouterView` 的 `AppShell`，子路由为 `''`（内部首页）、`about`（了解项目）、`pose`（姿态标注 → `AppPoseView` 视频预览）、`audio`（音频标注 → 占位页）、`profile`（个人主页）、`profile/permissions`（权限总览）、`data/import`（CSV 切分计划）；`beforeEach` 首次需要时 `loadSession()`，未登录访问 `/app*` → `/login?redirect=...`，已登录访问 `/login` → 安全 redirect 或 `/app`；`afterEach` 更新标题
- `src/authRedirect.ts`：`DEFAULT_AUTH_LANDING = '/app'`，`resolveAuthRedirect()` 只允许 `/app` 及子路径/查询/锚点，过滤外链、`//`、`/outside` 等开放跳转
- `src/appSections.ts`：三个栏目（了解项目 / 姿态标注 / 音频标注）的唯一展示配置——标题、说明、路由、宠物插画变体、是否“即将开放”；姿态与音频均已 `upcoming:false`（音频进入超管候选工作台）；顶栏与首页卡片共用
- `src/profilePermissions.ts`：权限展示配置按 `group` 分组——通用权限（暂不做，空组不渲染）、一级权限（`canLabel` 标注数据、`visionData` 可视化前端元数据、`canHandleConfuse` 处理抄送标注、`canViewOthersResults` 查看他人结果，可由超管双开关控制普通管理员/标注员，超管固定）、二级权限（`canViewProgress`、`canImportSplit`，写死仅超管）；另含 `LEVEL2_EXTRA_CARDS` 展示项“数据资产”；只读配置，不发起请求
- `src/dataAssets.ts`（2027-01-01）：数据资产接口 DTO（`DataAssetSegment` / `DataAssetSlice` / `DataAssetsResponse`），与 `GET /api/data-assets` 对齐
- `src/components/DataAssetDonut.vue`（2027-01-01）：数据资产圆盘组件（纯 props、内联 SVG 圆盘、中心总数、图例数量/占比、空态圆盘；不引外部图表库）数据资产圆盘组件（纯 props、内联 SVG 圆环、中心总数、图例数量/占比、空态圆环；不引外部图表库）
- `src/videoImport.ts`：离线导入任务类型（`queued|processing|completed|failed`、进度等）与表单常量（秒数 1–10、默认 5、默认输出示例）
- `src/splitPlan.ts`：CSV 切分计划前端类型（状态、计划文档、窗口、视频、剔除项、结果）；与 `/api/split-plans` 对齐，不包含切窗逻辑
- `src/poseClips.ts`（2027-01-01 多标注员结果列；统一身份动态空列）：姿态标注接口 DTO（`PoseClipGroup` / `PoseClipItem` / `PoseAnnotation`（含 `slotNo`）/ `PoseOtherAnnotation` / `PoseAnnotationSaved`（含 `slotNo`）/ `PoseClipsResponse`）与体型中文名辅助；`PoseClipItem` 含 `annotation`（按 user_id 归属的本人结果）、`nextSlot`（未写过时窗口最小空列 1–5，满列/不可写为 null）、`filledSlots`、`otherAnnotations`（仅超管，含真实账号显示名）；与 `/api/pose/clips`、`PUT /api/pose/clips/:videoId/annotation`（body 可带 `slotNo`）对齐，标签不硬编码、不持久化状态；不按用户名区分 annotator 与 labeler
- `src/profileActivity.ts`：个人主页月度标注活动数据类型（`ProfileActivity` / `ProfileActivityDay`），与 `GET /api/auth/me/activity` 返回对齐
- `src/landingIntro.ts`：开场三幕纯时间轴——1.0s 两步走（两段 ease-in-out + 40ms 停顿）、8.2×→4.7×→1× 缩放（小桌面近景按 82% 视口宽自适应）、斜向弧线、黑边/HUD/文字/摄影师进度与缓动；仅做数值计算与同文档“已播放”标记，不访问 DOM
- `src/components/LandingIntroOverlay.vue`：开场取景器遮罩——重黑边近黑墨绿机身、REC/时间码/4K·24FPS/电量/CAM 01/AF-C/EXIF HUD、对焦角标、圆形虚线对焦环、颗粒与玻璃反光；点击遮罩发出 skip
- `src/components/AppShell.vue`：`/app` 内部页公共外壳——顶栏品牌（回 `/app`）、三个业务栏目导航与高亮（有 `canHandleConfuse` 时追加抄送处理）、全局 AI 浮窗、当前用户头像/姓名/角色（链接到 `/app/profile`，2026-12-23 起顶栏不再放退出登录按钮）；移动端顶栏折为品牌/账号行 + 三栏目一行；不包含超管建号入口
- `src/components/PetMascot.vue`：本地原创内联 SVG 宠物插画（`paw` / `dog` / `cat` 三个变体），用于欢迎区、三张选择卡片与占位页；不引外链图库
- `src/components/ProfileActivityChart.vue`：通用月度标注活动折线图（纯 props）——SVG 折线/面积、每日刻度、今天金点、月累计/活跃天数摘要；无数据时仍画 0 基线并提示；供个人主页默认「账号概览」面板使用
- `src/components/README.md`：组件目录说明与约定
- `src/views/AppHomeView.vue`：内部首页（`/app`）——欢迎当前用户、宠物插画、“选择一个栏目”与三张选择卡片（了解项目 / 姿态标注 / 音频标注）；姿态卡与音频卡均不再显示“即将开放”（音频进入超管工作台，页面自身拒绝非超管）；无统计数字/假数据
- `src/views/AppAboutView.vue`：了解项目页（`/app/about`）——说明三个业务栏目与当前阶段（姿态五人标注/抄送处理/审计/AI 问答已上线，音频建设中，AI 尚未接入知识库）
- `src/views/AppPoseView.vue`：**姿态标注页（`/app/pose`，2026-12-27 预览；2026-12-31 基础标注；2027-01-01 元数据显隐与多标注员结果列）**——进入读取 `/api/pose/clips`；切分方案选择器；三路 `<video>` 轮换预热（当前 + 后两段，静态首帧 poster 兜底）；上一段/下一段；加载/无数据/错误与重试；右侧面板顶部始终显示「隐藏元数据 / 展开元数据」按钮：超管或 `visionData=true` 可切换 `.clip-facts` 显隐（默认展开），`visionData=false` 时默认折叠、点击提示“暂无权限”；9 个姿态标签按钮与提交：所有 `canLabel=true` 账号（annotator / admin / labeler_1..5 / super_admin）身份一致均可标注（普通管理员默认也可标注，受超管开关管理）；状态显示“我的标注：X · labeler_N / 尚未标注 · 本次写入 labeler_N（已填 x/5）/ 该窗口 5 个标注位已填满”；提交带当前 `nextSlot`，成功后 260 ms 自动跳下一段、末段停留，409（SLOT_LOCKED/WINDOW_FULL）刷新当前窗口占用状态并保留当前视频；超管展示 `otherAnnotations` 摘要；本组已标注按本人结果统计；无草稿/审核/多人平均聚合
- `src/views/AppAnnotationView.vue`：**历史音频占位页**（2027-01-02 起 `/app/audio` 已改为 `AppAudioView`；本文件不再挂路由，待清理）——“即将开放”说明、宠物插画与返回内部首页；不实现播放/标注
- `src/views/AppProfileView.vue`：个人主页（`/app/profile`）——大号首字头像、显示名/角色、`username` 与 `userId`（不显示任何密码行）；下方为左侧「账号设置」侧栏 + 右侧面板：默认「账号概览」显示本月每日标注活动折线图（读取 `/api/auth/me/activity`，含加载/错误重试/无数据态），侧栏可切换修改密码、我的权限（链接到权限总览）、数据资产（2027-01-01：所有角色可见；超管打开时调用 `/api/data-assets` 并排展示姿态数据与音频数据两张圆盘，非超管只显示“暂无权限”锁定面板且不发请求）、隐私政策、退出登录（二级确认弹窗）、注销账号（二级确认面板；删除本人结果/计数/账号，`data` 保留）；各设置面板点击后才渲染
- `src/views/AppPermissionsView.vue`：权限总览与超管权限管理（`/app/profile/permissions`）——按一级权限（标注数据、可视化前端元数据、处理抄送标注、查看他人结果）与二级权限（查看标注进度、数据导入与切分、数据资产）分组；超管视角加载 `GET /api/roles/permissions`，一级权限卡片含左右两个无障碍开关分别控制普通管理员/标注员（`PATCH /api/roles/:roleCode/permissions`），二级权限仅显示“仅超级管理员”锁定卡片无开关、`canImportSplit` 超管仍可点击进入 `/app/data/import`；非超管视角只读展示自己的状态；通用权限空组不渲染；权限卡片悬停上浮/阴影/渐变光晕/状态微动效（`prefers-reduced-motion` 下关闭）
- `src/views/AppDataImportView.vue`：**CSV 切分计划页（`/app/data/import`，2026-12-28）**——仅 `canImportSplit` 可用；表单上传 CSV、填视频文件夹/输出文件夹、选 small/large（窗口固定 2 秒）；扫描完成后同页显示解析口径、视频清单、剔除统计/警告、保留窗口分页表；有警告需勾选确认；确认后页面显示 txt/`data_pose`/`data_video` 数量与输出目录；取消待审返回表单；刷新页面从服务端恢复当前待审/执行/最近结果；不渲染播放器/切片；不写文件/数据库；无权限显示提示
- `src/views/LoginView.vue`：开发登录（`/login`）——沿用品牌绿/米色视觉，账号/密码、密码显示切换、记住账号（localStorage 只存账号）、忘记密码提示、空值校验、真实调用后端登录与错误提示；成功后清空密码并跳转安全目标或 `/app`，不再有同页“登录成功”身份卡；已登录访问由守卫直接带入 `/app`；接收改密/注销后的提示 query（`reason=password-changed|account-deleted`）
- `src/views/LandingView.vue`：公开宠派智能科技品牌首屏（`/`）——保留原视觉、原创小狗/摄影师 SVG、星点粒子与暂停；2026-12-23 新增开场三幕动效：实测狗静止位置后以 CSS 变量/rAF 驱动同一场景连续缩放与位移、狗本地两步步态、黑边取景框、hero/顶栏/底部提示平稳升起、摄影师淡入、首尾交接与跳过/降级；顶部登录小按钮跳 `/login`（已登录时经守卫进 `/app`）；不接业务接口
- `src/views/HomeView.vue`：原 Element Plus 脚手架首页（现挂 `/scaffold`，保持旧内容，不在内部导航中）；后端连通性、6 个旧冻结参数与旧步骤说明
- `src/stores/auth.ts`：调用 `/api/auth/login`、`/api/auth/me`、`/api/auth/logout`，新增 `changePassword` / `deleteAccount`（成功后清本地 user），维护 `user` / `initialized` / `loading` 与错误文案；不保存密码、不自行跳转，页面刷新由守卫调用 `/auth/me` 恢复登录态
- `src/stores/health.ts`：并行请求 `/api/health`、`/api/meta`，仅 `/scaffold` 使用
- `src/api/http.ts`：Axios 实例（`baseURL: '/api'`，超时 5 秒）
- `src/api/types.ts`：仍为旧 `/api/health`、`/api/meta` 的脚手架类型（仅 `/scaffold` 使用）
- `src/styles/main.css`：全局基础样式与 Element Plus 主色；内部页/品牌页在各自 scoped 样式中使用品牌色系
- `vite.config.ts`：绑定 `127.0.0.1:5173`（strictPort），`/api` 代理到 `127.0.0.1:3000`

## 首屏开场三幕（2026-12-23）

> 修订待办：用户随后指出第三幕把摄影师和首页文案放进仍在相机取景器里的画面不合逻辑；需改为“先离开取景器，再同时看到真实场景中的人和狗”。当前代码仍是首版，修订尚未排期。

仅在横向桌面视口（宽度 > 720 且宽高比 ≥ 1.2）、非 `prefers-reduced-motion: reduce`、且当前文档首次打开/刷新首页时播放，总时长约 **5.1 秒**；同一文档内从 `/login` 等 SPA 返回 `/` 不会重播。

1. **0.00–1.00s · 靠近**：进入即极近景（大屏相对最终场景 8.2×；1024×768 等小桌面按 82% 视口宽自适应，保证整只狗含尾巴在画内），全屏只有小狗；小狗中心起始位于屏幕中心左偏 `clamp(56px, 5vw, 96px)`，用两段 ease-in-out（0–0.46s / 0.50–0.96s）走两步到屏幕中心；两条近侧腿交替前迈/后蹬、远侧腿反相小幅配合，身体轻微起伏；顶部/hero/探索提示/摄影师/粒子/星星在本幕隐藏。
2. **1.00–2.60s · 斜向后拉进镜头里**：同一场景层连续 8.2×→4.7×（不换图/不硬切），叠加约 3vw × 2vh 先偏后回中的斜向弧线；近黑墨绿机身边框从四周压入（1600×900 目标左右 80px、上 52px、下 58px，比样图更重/更黑），圆角取景窗、暗角与玻璃质感渐显；HUD/对焦环约 1.45–2.35s 渐显；2.60s 时小狗恰在取景框中心，右侧仍无人。
3. **2.60–3.10s · 停顿**：保持取景框内小狗居中，给“镜头里”一个短呼吸。
4. **3.10–5.10s · 拉远回首页**：场景连续 4.7×→1× 回到最终位置；黑边在 3.10–4.34s 向四边退开，HUD 在 3.10–3.66s 淡出；摄影师淡入并轻微上移归位；hero 文案组从下方 `clamp(48px, 6vh, 66px)` 平稳升到原位且透明度 0→1（3.70–4.82s），顶栏约 3.46–4.42s、底部探索提示约 4.26–5.02s、星星/粒子约 3.80–5.00s 同步升入（无弹跳）。
5. **5.10s · 结束**：移除 `is-intro` 与遮罩、清空全部 `--intro-*` 内联变量、解除 `inert`；`scene-art`/摄影师暂禁 0.9s 过渡以保证最后一帧无跳变，下一帧恢复；之后暂停、星点悬停、粒子、指针视差与登录入口均恢复。

**交互/降级**：开场期间点击/轻触任意处或按 `Esc` 立即收尾到最终首页（遮罩拦截该次点击，不会误触下方登录按钮）；`prefers-reduced-motion` 直接显示最终首页；≤720px 或竖屏平板（宽高比 < 1.2）不播开场，沿用现有最终布局；开场中途 resize/转屏立即收尾；`onBeforeUnmount` 取消 rAF 并移除监听。开发构建提供 `window.__landingIntroDev.{seek,resume,finish}` 供无头抽帧，生产构建已剔除。

实现注意：开场期间 `.scene-art` 使用 `will-change: auto`，避免大倍率缩放后滤波 SVG（水彩拱门/拱廊）回到 1× 时残留不完整栅格；收尾后恢复基础层提示。

## 个人主页第一版（2026-12-23）

- 入口：顶栏右侧头像/姓名 → `/app/profile`；顶栏原“退出登录”按钮移除，退出登录、注销账号均收进个人主页底部。
- 账号信息：大头像（`displayName` 首字，不新增头像字段）→ 显示名/角色与 `username`、`userId`；**不显示密码字段/说明行**（2026-12-23 用户批注：密码不显示）。
- 默认「账号概览」面板：用 `ProfileActivityChart` 折线图展示本月 1 日至今天每天完成的 `annotation_result` 标签数（按上海时区、当前用户本人；无数据时 0 基线 + 提示）；顶部显示本月累计/活跃天数。数据来自只读接口 `GET /api/auth/me/activity`，不伪造统计。
- 账号设置收进个人主页左侧侧栏：账号概览、修改密码、我的权限（进入只读权限总览 `/app/profile/permissions`）、隐私政策、退出登录、注销账号。右侧一次只渲染当前面板，未点击不加载设置表单/说明。窄屏时侧栏折为上方菜单。
- 二级确认：点击侧栏「退出登录」先弹确认框（确认退出/取消，Esc/点遮罩可取消）；点击「注销账号」先进入确认面板，再点「确认注销」才删除账号。注销账号的“超管审核”待后续做，当前用二级确认过渡。
- 修改密码：当前密码 + 新密码 + 确认；成功后后端清当前 Cookie，前端清本地 user 并回 `/login?reason=password-changed`，需用新密码重登。无状态签名 Cookie 的其他设备旧会话不会立即失效（7 天内自然过期），全局吊销留待会话版本/会话表。
- 注销账号（开发期规则）：前端二次确认 → `DELETE /api/auth/me` → 事务删除当前用户 `annotation_result`、`salary_counter` 与 `user`，`data` 保留；成功后清 Cookie 回 `/login?reason=account-deleted`，原账号不能登录。不设最后超管保护；注销超管后可用 `pnpm --filter @nine-axis-label/api seed:dev` 重建开发账号。
- 权限总览 `/app/profile/permissions`：四项权限展示，权限位来自 `role`；超管的「数据导入与切分」卡片可点击进入 `/app/data/import`，其他角色的卡片保持只读。

## 启动与验证

```powershell
pnpm --filter @nine-axis-label/web dev      # http://127.0.0.1:5173
pnpm --filter @nine-axis-label/web typecheck
pnpm --filter @nine-axis-label/web build
```

- 首屏（宠派品牌页，公开）：http://127.0.0.1:5173/
- 登录页（公开；已登录自动进 `/app`）：http://127.0.0.1:5173/login
- 内部首页（需登录）：http://127.0.0.1:5173/app
- 内部栏目：`/app/about`（了解项目）、`/app/pose`（姿态标注·实体切片 + 小集群导航）、`/app/audio`（超管音频候选工作台）
- 个人主页（需登录）：`/app/profile`；权限总览：`/app/profile/permissions`
- 超管 CSV 切分计划（需登录且 `canImportSplit`）：`/app/data/import`
- 原脚手架首页（旧调试页）：http://127.0.0.1:5173/scaffold

验证记录（2026-12-23）：`pnpm --filter @nine-axis-label/web typecheck`、`build` 通过（仅既有 >500 kB chunk 提示）；无头 Edge CDP **39 项开场检查通过**（1600×900 正常播放约 5.1s 结束、减少动效、点击/Esc 跳过不穿透、SPA 返回不重播/硬刷新重播、390×844 与 768×1024 竖屏跳过、中途 resize 收尾、结束后暂停/指针/登录恢复、无页面异常）；另抽帧核验 1440×900、1600×900、1920×1080 的 0/0.73/1.0/1.9/2.6/3.9/4.4/4.8/5.1s 关键帧，以及 1024×768（自适应近景、取景框完整）与 768×1024（跳过开场）；截图与 `e2e-report.json` 存仓库外 `D:\nine-axis-label-data\frontend-landing-intro-20261223`。2026-12-22 的内部首页 81 项 E2E 记录保留在 `frontend-app-home-20261222`。

个人主页验证记录（2026-12-23）：无头 Edge CDP **29 项检查通过**——顶栏退出登录按钮移除且头像链接到个人主页、账号信息/大头像/不显示密码哈希/无密码行、默认概览为月度标注折线图（含累计/活跃天数摘要）且不加载设置面板、点击侧栏登录退出先弹二级确认并可取消、点侧栏后才出现改密表单与权限总览、超管四项权限总览展示与权限卡片 hover 上浮/阴影/光晕动效、个人主页侧栏确认退出、临时标注员改密（错当前密码提示、成功后提示、旧密码失效、新密码可登录）与注销（二次确认、账号已注销提示、已注销账号不能登录）、390×844 个人主页与权限总览无横向溢出；无未捕获异常。另用临时账号真实 `annotation_result` 夹具核验折线图：本月累计 48、活跃 9/23 天、图线按日起伏并有今天金点（截图 `profile-chart-data-1440.png`，夹具已清理）。截图（含 `permissions-hover-1440.png`）与 `e2e-report.json` 存仓库外 `D:\nine-axis-label-data\frontend-profile-20261223`。导入入口可点击后另有 17 项 E2E 见下。

离线导入验证记录（2026-12-24，历史）：无头 Edge CDP **24 项检查通过**——旧单 MP4 上传页面的进度、`data_video` 写入与重复弹窗；该页面已在 2026-12-28 被 CSV 切分计划页替换，记录与截图保留在 `D:\nine-axis-label-data\frontend-video-import-20261223`。

CSV 切分计划验证记录（2026-12-28）：用真实第二张模拟表与临时 30 秒合成视频，**API 全流程测试 4 项 + 浏览器 CDP 检查 15 项 + 表单上传/取消检查 9 项全部通过**——登录后恢复待审计划、显示 15 个窗口与解析口径、点击确认后页面显示完成且 data_pose/data_video 各写入 15 行、输出目录只有 `labels_txt`/15 个 txt；表单上传真实 CSV 能进入新计划待审，取消后返回表单；无页面异常/console.error。截图与报告存 `D:\nine-axis-label-data\split-test-20261228`（`split-plan-review-1440.png`、`split-plan-completed-1440.png`、`split-plan-form-1440.png`、`split-plan-form-upload-review-1440.png` 等），测试写入的数据、计划目录和输出目录已清理，服务保持运行。第一张桌面模拟表在原路径已不存在，第一格式由自动化测试生成的同类 CSV 覆盖。

姿态预览验证记录（2026-12-27）：`pnpm --filter @nine-axis-label/web typecheck`、根 `pnpm build` 通过（仅既有大 chunk 提示）；无头 Edge 三账号 E2E **72 项通过**——annotator / admin / super_admin 分别真实登录→点击顶栏「姿态标注」→选择器含 2 秒/小体型 89 段、3 秒/大体型 60 段、5 秒/小体型 36 段且默认 2 秒/小体型→37 号片段实际播放（`readyState=4`、`currentTime` 前进、原生 controls/muted/loop/autoplay）→下一段 38 号→切 5 秒组首段 1 号、3 秒组首段 126 号→切回 2 秒→移动端 390×844 无横向溢出；13 个媒体请求全部 206（`Range: bytes=0-`）；无 `file://`、无未捕获异常/console.error、无姿态接口 4xx/5xx；页面不出现“即将开放/无标注权限”占位。截图与报告：`D:\nine-axis-label-data\pose-preview-20261227\pose-preview-e2e-report.json`（6 张截图同目录，仓库外）。**本次未改 `data`/`data_video` schema，`data` 仍 0 行、`data_video` 185 行与文件未动；E2E 临时行已清理，序列重置回 185。**

多标注员结果列验证记录（2027-01-01）：API 全量 **98 passed**（17 files；`annotations.test.ts` 12 项、`core-schema` 10 项、`auth` 9 项含 `labeler_1..5` 账号；补 `labeler_1..5_user_id` 后已复测）；列表“我的标注”按 `labeler_N_user_id = 当前 user_id` 判定，`labeler_2` 对首窗返回 `annotation=null / nextSlot=2 / filledSlots=1 / otherAnnotations=[]`；无头 Edge 用 `labeler_1` 登录 `/app/pose`：首窗 `videoId 129` 显示“尚未标注 · 本次写入 labeler_1（已填 0 / 5）”→ 选“站”提交 → 自动跳到第 2 段且进度 `1 / 89` → 返回第 1 段显示“我的标注：站 · labeler_1”；API 核对 `labeler_2` 对同一窗 `nextSlot=2/filledSlots=1/看不到 labeler_1 标签`，`superadmin` 的 `otherAnnotations` 含 `slotNo=1/label=站/labeler_1`；数据库 `annotation_result` 1 行 `labeler_1='站'` 其余列 NULL、`salary_counter(labeler_1)=1`；截图 `labeler_1-pose-before.png` / `labeler_1-pose-after.png` 存 `runtime-data/tmp/ui-verify/`（已忽略）。

权限分级与数据资产验证记录（2027-01-01）：API 全量 **93 passed**（17 files）；`web typecheck` 与 `build` 通过（仅既有大 chunk 提示）；无头 Edge CDP 检查通过——超管 `/app/profile/permissions` 显示 4 个一级权限开关（标注数据/可视化前端元数据 × 普通管理员/标注员）与二级权限锁定卡片（查看标注进度、查看他人结果、数据导入与切分、数据资产），无通用权限分组；超管 `/app/profile` 数据资产面板显示姿态数据圆盘（227 段，2 秒 89/39.2%、3 秒 59/26.0%、4 秒 44/19.4%、5 秒 35/15.4%）与音频空态圆盘；关闭标注员 `visionData` 后标注员 `/app/pose` 元数据默认隐藏、点击“展开元数据”提示“暂无权限”，恢复后默认展开并可隐藏/展开；标注员权限页 0 开关只读、数据资产点开显示“暂无权限”；无未捕获异常。截图（`superadmin-permissions.png`、`superadmin-data-assets.png`、`annotator-data-assets-locked.png`、`annotator-pose-no-permission.png`、`annotator-pose-expanded.png`）存 `runtime-data/tmp/ui-verify/`（已忽略，不入库）。

## 入口文档

1. [PRD v2.7 §3.2 在线操作需求](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（旧业务基线；当前五表口径见 ADR-0008）
2. [ADR-0008 首期五表最小核心模型](../../docs/adr/ADR-0008-首期五表最小核心模型.md)、[ADR-0014 姿态标注实验切片预览与多切分方案](../../docs/adr/ADR-0014-姿态标注实验切片预览与多切分方案.md)、[交接文档](../../docs/交接文档.md)
3. [AGENTS.md](../../AGENTS.md)、[任务流](../../docs/tasks.md)
4. [模块注释规范](../../docs/guides/模块注释规范.md)

## 约束

- 只放前端 TS/Vue 代码与配置；后端逻辑不进本目录；姿态五票标注/集群导航、超管音频候选工作台、账号管理、审计页均已接入；音频五票/终判页面尚未实现
- 新增源码模块必须写顶部模块注释（Vue 用 HTML 注释）；新增文件夹须有 README
- 内部页访问控制由前端路由守卫负责，真正的业务权限仍须由后端接口校验；姿态预览对三种 active 登录角色统一开放（不按 `canLabel` 分叉），后续正式标注/分配再按权限层设计
- 公共首屏视觉以用户 2026-12-23 确认的三幕样图与细节为准；登录页既有视觉不随意重做；`/scaffold` 保留但不作为当前业务入口
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
