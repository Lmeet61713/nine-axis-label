# docs
> **2027-01-01 最新**：权限分级与数据资产已落地（[ADR-0016](adr/ADR-0016-权限分级与前端元数据权限及数据资产.md)）——`role` 新增 `vision_data`（前端元数据显隐，默认 true），一级权限 `canLabel`+`visionData` 由超管双开关控制普通管理员/标注员，二级权限（查看进度/查看他人结果/导入切分/数据资产）写死仅超管，通用权限暂不做；新增 `/api/roles/permissions` 与 `/api/data-assets`；个人主页新增“数据资产”双圆盘（仅超管可看），姿态页新增“隐藏/展开元数据”按钮；同一视频 2/3/4/5 秒样例共 227 窗（89/59/44/35）已切分入库。以下 2026-12-28 条目保留为历史。
>
> **2026-12-28**：CSV 切分计划第一版已落地（[ADR-0015](adr/ADR-0015-CSV切分计划与data_pose窗口写入.md)）——`data` 更名 `data_pose`，新增 `data_pose.video_id` 唯一外键与 `data_video.materialized`；`/app/data/import` 改为「上传 CSV + 视频文件夹 → 2 秒窗计划 → 同页审阅 → 确认后只输出 txt 并写两表」；旧 185 条 `data_video` 与 `media\slices` 对应文件已清理，当前 `data_pose`/`data_video` 0 行、序列下一值 1；API 61 passed，无头 Edge 15+9 项通过。下一步：真实视频时钟校准、物理视频切片与正式标注接入。以下旧行保留为历史，`data` 旧称见 ADR-0015。
>
> 状态（2026-12-27）：**2026-12-22 起当前核心数据模型按 ADR-0008 为五表最小核心**（`role` / `user` / `data` / `annotation_result` / `salary_counter`），**2026-12-23 按 ADR-0009 新增离线切片表 `data_video`**，**2026-12-24 按 ADR-0010 增加按源哈希12位+秒数+体型去重（不新增字段）**，**2026-12-24 按 ADR-0011 将切片编码迁到 FastAPI（NVDEC+NVENC，`GPU_ID` 环境变量；不引入 Redis 队列），2026-12-25 按 ADR-0013 回退为 `services/inference` 独立服务（与 TS 主链路解耦、可独立部署）**，**2026-12-27 按 ADR-0014 完成姿态标注实验切片视频预览**（`/app/pose` 读取 `data_video`，按 2/3/5 秒 + 体型切换，三角色可看，Fastify Range 206；`data` 字段与 185 条实验切片物化暂不做，待 CSV→切分文档→超管审核→执行切分/txt 流程）；旧 6 张账号表、旧 T03b 计划与旧 32 表参照稿已作废。框架脚手架 + 数据库连接 + 五表最小核心 schema + 开发登录/三过渡账号 + 内部首页三栏目骨架（`/app`）+ 个人主页第一版（`/app/profile`、修改密码、只读权限总览、开发期注销、月度标注折线图）+ 权限总览 → `/app/data/import` 超管网页上传/切分（1–10 秒、自选本地输出目录、进度、`data_video` 写入、同参数重复弹窗、GPU FastAPI 编码）+ 外部首屏三幕开场首版（第三幕逻辑待重做）已完成；PRD v2.7 保留为旧业务需求参考，后续统一升版。下一步：CSV 上传 → 切分文档 → 超管审核 → 执行切分/txt → 写入正确的 `data`（含 `data.video_id` 外键），随后正式标注、`segmentSeconds` 分配校验与超管分配标注权限（逐项先预告并等确认）

## 目的
项目全部文档的统一入口与索引。AI 或新人先读根 [AGENTS.md](../AGENTS.md)，再按需进入本目录查文档。

## 当前内容
- [PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md) —— 旧业务需求基线（2026-12-20 定向修订：三角色、无 reviewer；计件账本入待训练池后写入；ADR-0007）；**其中旧 5 人/审核/计件/集群等数据模型口径已被 ADR-0008 阶段性取代**
- [PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.6.md) —— 历史版本（保留追溯）
- [PRD/](PRD/README.md) —— PRD 目录
- [tasks.md](tasks.md) —— **2–3 周实施任务流**（旧排期；2026-12-22 数据模型重置说明见文首）；含 M1–M20 覆盖、审核问题与 PRD 冲突清单
- [数据模型对齐.md](数据模型对齐.md) —— **五表最小核心模型定稿（已落地）**：`role` / `user` / `data_pose`（2026-12-28 由 `data` 更名） / `annotation_result` / `salary_counter` + `data_video` 字段字典、权限矩阵与扩展路径
- [开发过程记录.md](开发过程记录.md) —— 每个编码阶段的人工可读流水（命令、改动、验证、截图说明；敏感值不记录）
- [性能记录-姿态窗口切换.md](性能记录-姿态窗口切换.md) —— 姿态标注“点下一段”实测耗时、预取效果与复现方法
- [视频切片参数取舍指南.md](视频切片参数取舍指南.md) —— 分辨率 / 帧率 / 码率 / preset / 音轨怎么选、怎么判断（含 720p 码率临界点与 preset 实测）
- [切分测试用例清单.md](切分测试用例清单.md) —— 手动测试“去重 / 冲突 / 不合规”的步骤与预期（配套 `model_data/split-test/` 小样例）
- [交接文档.md](交接文档.md) —— 会话交接进度与下一步
- [glossary.md](glossary.md) —— 术语表（分段/集群/计数器/聚合策略/封存/返工/离职状态机，含英文字段名对照）
- [adr/](adr/README.md) —— 架构决策记录（ADR-0001~0016；ADR-0006 首期技术栈，ADR-0007 三角色与计件账本口径，**ADR-0008 首期五表最小核心模型**，**ADR-0014 姿态标注实验切片预览与多切分方案**，**ADR-0015 CSV 切分计划与 data_pose 窗口写入**，**ADR-0016 权限分级与前端元数据权限及数据资产**）
- [guides/](guides/README.md) —— 运维与开发手册；已含 [模块注释规范.md](guides/模块注释规范.md)，其余规划中
- 部署层边界占位：[../deploy/README.md](../deploy/README.md)（Nginx 草案；Nginx/Redis/PostgreSQL/Worker 职责划分；当前未启用）

## 入口文档
1. 根 [AGENTS.md](../AGENTS.md)（AI 硬规则 + 项目地图）
2. [数据模型对齐.md](数据模型对齐.md)（**2026-12-22 起当前五表核心模型与字段口径**）
3. [PRD v2.7](PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)（旧业务需求基线；与 ADR-0008 冲突的旧数据模型/流程口径暂不适用）
4. [tasks.md](tasks.md)、[开发过程记录.md](开发过程记录.md)、[glossary.md](glossary.md)、[adr/](adr/README.md)、[交接文档.md](交接文档.md)

## 约束
- **PRD v2.7 是旧业务需求基线**；2026-12-22 起当前五表最小核心模型与阶段口径以 [ADR-0008](adr/ADR-0008-首期五表最小核心模型.md) 与 [数据模型对齐.md](数据模型对齐.md) 为准，旧多标注/审核/计件/集群等设计待后续 PRD 升版统一
- 只放 Markdown 文档；不放代码、配置或运行产物
- 新增文档须在本 README 补索引
- 当前阶段补充（2026-12-27）：`/app/pose` 只读 `data_video` 做实验切片预览，`data` 表字段/数据不改；ADR-0014 记录了三角色可看、按 `(秒数, 体型)` 分组、Windows Fastify Range → Linux Nginx Range、`segmentSeconds` 分配校验后续再做等口径
- 当前阶段补充（2026-12-28）：`data` 更名 `data_pose`，新增 `data_pose.video_id` 唯一外键与 `data_video.materialized`；CSV 切分计划只输出 `labels_txt/win_*.txt` 并写 `data_pose`/逻辑 `data_video`（`materialized=false`，姿态页不展示）；计划文件存 `split-plans/<planId>/`；第一版固定 2 秒窗，真实视频校准时延后，细节见 ADR-0015 与 `apps/api/src/split/README.md`
