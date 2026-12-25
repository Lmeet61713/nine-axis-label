# components

> 状态：2026-12-22 新增；当前用于 `/app` 内部页公共外壳、宠物插画与 `/` 开场取景器遮罩；2026-12-23 顶栏账号入口改为个人主页链接，退出登录移入个人主页。

## 目的

存放跨页面复用的 Vue 展示/布局组件。业务状态尽量留在 Pinia store 或页面视图中，组件只接收 props 或读取既有 store。

## 当前内容

- `AppShell.vue`：`/app` 内部页公共外壳——顶栏品牌、三栏目导航（了解项目 / 姿态标注 / 音频标注）、当前账号/头像（点击进 `/app/profile`）；不再放退出登录按钮；内容区使用 `RouterView`。
- `PetMascot.vue`：本地原创内联 SVG 宠物插画（`paw` / `dog` / `cat` 三个变体），纯装饰，不引外部图片或网络请求。
- `ProfileActivityChart.vue`：通用月度标注活动折线图（2026-12-23）——纯 props 的 SVG 折线/面积图，显示本月每日标注数、累计/活跃天数与今天标记；无数据画 0 基线；供个人主页默认「账号概览」面板使用。
- `LandingIntroOverlay.vue`：公开首屏三幕开场第二幕的取景器遮罩——近黑机身黑边、REC/时间码/4K/电量/相机名/对焦锁/EXIF HUD、对焦角标与圆形虚线环、玻璃反光；读取 `LandingView` 继承的 `--intro-*` CSS 变量，点击遮罩向父级发出 `skip`；生产可访问性为 `aria-hidden`，跳过键盘为 `Esc`。

## 约定

- 新增组件仍按 `AGENTS.md` §3 第 9 条写顶部模块注释（Vue 用 HTML 注释）；职责变化时同步更新。
- 栏目文案、路径与“是否即将开放”统一维护在 `../appSections.ts`，避免顶栏与首页卡片漂移。
- `LandingIntroOverlay.vue` 的开场动态进度统一由 `../landingIntro.ts` 计算、`../views/LandingView.vue` 用 CSS 变量传入；不要在遮罩内自行计时。
- 内部页鉴权不在组件内实现，由 `../router/index.ts` 的统一守卫负责。
- 公共品牌首屏、登录页的既有样式不在本轮重构范围。
