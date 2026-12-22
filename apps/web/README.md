# web
> 状态：品牌首屏与开发登录已就绪（2026-12-22）——`/` 为宠派智能科技品牌首屏、`/login` 为已接入后端 `/api/auth/*` 的真实登录界面、`/scaffold` 为原脚手架首页；角色工作台/管理页面与标注业务尚未接入

## 目的
浏览器端应用：标注工作台（逐段打标、提交、切换集群）与管理端（用户/集群/计数/导出管理）。当前提供品牌首屏、开发登录界面与原脚手架首页；登录已接后端签名 Cookie 会话，角色工作台/管理页面与标注业务尚未接入。

## 技术栈
- **Vue 3 + TypeScript + Vite + Element Plus** + Vue Router + Pinia + Axios
- 开发期 Vite 代理 `/api` → `http://127.0.0.1:3000`（无需 CORS）
- 类型检查 `vue-tsc --noEmit`；构建 `vite build`

## 当前内容
- `src/main.ts`：挂载 Pinia、Router、Element Plus（中文 locale）
- `src/router/index.ts`：`/` → `LandingView`（宠派智能科技品牌首屏）；`/login` → `LoginView`（开发登录）；`/scaffold` → `HomeView`（原脚手架首页）；`/landing` 重定向到 `/`；各页设置 `meta.title`，`afterEach` 更新文档标题
- `src/stores/health.ts`：并行请求 `/api/health`、`/api/meta`，保存 loading / error / 数据
- `src/stores/auth.ts`：调用 `/api/auth/login`、`/api/auth/me`、`/api/auth/logout`，维护 `user` / `initialized` / `loading`；不保存密码，刷新靠 `/auth/me` 恢复登录态
- `src/api/http.ts`、`src/api/types.ts`：Axios 实例（`baseURL: '/api'`）与接口类型
- `src/views/LandingView.vue`：**宠派智能科技品牌首屏**（`/`）——宋体大标题、水彩拱门/太阳/星点/小狗原创 SVG、**右下角原创摄影师举相机拍向左边小狗**（轻微闪光与身体摆动，暂停动效同步停；≤720px 与小狗一样隐藏）、鼠标邻近点亮/闪烁星点、Canvas 漂浮粒子与光标星屑、暂停动效、Toast、响应式；不接后端业务；顶部右侧「登录」小按钮跳 `/login`（桌面和小屏都显示），品牌标识/首页链接指 `/`；管线组件、hero 按钮、流程弹层、通知入口/弹层与「使用教程」已按 2026-12-22 批注删除（通知、教程留到登录后界面）
- `src/views/LoginView.vue`：**登录界面（`/login`，开发登录）**——沿用宠派品牌绿/米色/宋体视觉；账号/密码输入、密码显示切换、记住账号（localStorage 只存账号）、忘记密码提示、空值校验、真实调用后端登录并显示错误原因；登录成功后在同一页显示当前身份（超级管理员/管理员/标注员）与退出按钮；暂不做角色工作台与路由守卫
- `src/views/HomeView.vue`：原 Element Plus 脚手架首页（现挂 `/scaffold`）——后端连通状态与「重新检测」按钮、6 个旧冻结参数、边界/下一步说明
- `src/styles/main.css`：全局基础样式与 Element Plus 主色
- `vite.config.ts`：端口 5173、`/api` 代理

## 启动与验证

```powershell
pnpm --filter @nine-axis-label/web dev      # http://localhost:5173
# 首屏（宠派品牌页）：http://127.0.0.1:5173/
# 登录界面预览：http://127.0.0.1:5173/login
# 原脚手架首页：http://127.0.0.1:5173/scaffold
pnpm --filter @nine-axis-label/web typecheck
pnpm --filter @nine-axis-label/web build
```

## 入口文档
1. [PRD v2.7 §3.2 在线操作需求](../../docs/PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)
2. 模块 M5 标注工具台、M11 个人应用、M12 管理端
3. [ADR-0006 首期技术栈](../../docs/adr/ADR-0006-v2.6口径对齐与首期技术栈.md)
4. [AGENTS.md](../../AGENTS.md)、[任务流](../../docs/tasks.md)

## 约束
- 只放前端 TS/Vue 代码与配置；后端逻辑不进本目录
- 标签从任务配置读取，不硬编码（T03+ 起接入）
- 本轮只做整段主标签；旧工具分帧 `left/right` / 三层标签不做（除非用户另批）
- **Git 指令由用户操控**，AI 不运行 git 命令（AGENTS §3 第 7 条）
