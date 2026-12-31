# adr
> 状态：ADR-0001~0005（2026-12-17）+ ADR-0006（2026-12-18，v2.6 口径与首期技术栈）+ ADR-0007（2026-12-20，三角色与计件账本口径）+ ADR-0008（2026-12-22，首期五表最小核心模型）+ ADR-0009（2026-12-23，离线视频切分 data_video 表与网页导入边界）+ ADR-0010（2026-12-24，离线切片按源哈希+秒数+体型去重，不新增字段）+ ADR-0011（2026-12-24，离线切片改用 GPU + FastAPI，GPU_ID 环境变量）+ ~~ADR-0012（2026-12-24，GPU 切片提升为 `apps/gpu-split` 一级应用，修订目录边界；2026-12-25 由 ADR-0013 取代）~~ + ADR-0013（2026-12-25，GPU 切片服务回退到 `services/inference`）+ ADR-0014（2026-12-27，姿态标注实验切片预览读 `data_video`、按秒数/体型分组、Windows Fastify Range → Linux Nginx Range，暂不改 `data`）+ ADR-0015（2026-12-28，`data` 更名 `data_pose`；CSV 驱动 2 秒窗、严格行/窗口校验、计划文件存储、txt-only 与 data_pose/data_video 写入，不上 GPU/分布式）+ **ADR-0016（2027-01-01，权限分级：通用暂不做/一级 canLabel+visionData 双开关/二级仅超管；前端元数据显隐权限 vision_data；数据资产仅超管与 2/3/4/5 秒样例切分）**

## 目的
记录架构决策（Architecture Decision Record）：为什么选这个方案、放弃了什么、后果是什么。供 AI 与开发者在改动架构相关代码前快速对齐口径。

## 当前内容
- 以下五篇已创建（2026-12-17，均为 Accepted）：
  - [ADR-0001-monorepo-结构.md](ADR-0001-monorepo-结构.md)
  - [ADR-0002-postgresql-主库.md](ADR-0002-postgresql-主库.md)
  - [ADR-0003-单机docker部署与媒体直出.md](ADR-0003-单机docker部署与媒体直出.md)
  - [ADR-0004-语言边界.md](ADR-0004-语言边界.md)
  - [ADR-0005-多标注计数器与聚合策略.md](ADR-0005-多标注计数器与聚合策略.md)
- 2026-12-18 新增：
  - [ADR-0006-v2.6口径对齐与首期技术栈.md](ADR-0006-v2.6口径对齐与首期技术栈.md) —— 取代旧 ADR 中与 PRD v2.6 冲突的备份/旧分级链/参数待确认条款；记录 Vue3+Element Plus / Fastify+Zod / 本地 PostgreSQL+Prisma 与「框架先行、不先上 Docker」
- 2026-12-20 新增：
  - [ADR-0007-三角色与计件账本口径.md](ADR-0007-三角色与计件账本口径.md) —— 用户决定：在线人员角色只有标注员/管理员/超管（取消 reviewer）；管理员审核/投票/抄送权限由超管逐项开关、超管全权且可绕过；计件账本改为进入待训练池（`export_ready`）时同事务写入；计件=计数器、不建金额薪资表；修订 ADR-0006 中与独立审核员/提交时计账相关的条款
- 2026-12-22 新增：
  - [ADR-0008-首期五表最小核心模型.md](ADR-0008-首期五表最小核心模型.md) —— 用户逐轮审阅后决定：旧 6 张账号表和旧 32 表设计作废；当前只保留 `role` / `user` / `data` / `annotation_result` / `salary_counter` 五张核心表；角色与权限合并、管理员仅看标注员进度、一人标注即完成、薪资仅纯计数；与 PRD v2.7 旧多标注/审核/计件口径的阶段性冲突以 ADR-0008 为准
- 2026-12-23 新增：
  - [ADR-0009-离线视频切分data_video表.md](ADR-0009-离线视频切分data_video表.md) —— 用户指定新增 `data_video` 最小字段表（自增主键、raw_video、起止秒数、file_path、url、pet_size、segment_seconds），不建任务表；超管通过权限总览 → `/app/data/import` 上传 MP4 并选择输出文件夹，切分进度仅保存在 API 进程内存，结果事务写 `data_video`；暂不做切片视频前端渲染/播放
- 2026-12-24 新增：
  - [ADR-0010-离线切片按源哈希秒数体型去重.md](ADR-0010-离线切片按源哈希秒数体型去重.md) —— 用户确认：去重键 = 源视频 SHA-256 前 12 位 + `pet_size` + `segment_seconds`，三者同才拒绝、不同秒数/体型允许；不新增 `source_hash` 列（哈希从 `file_path` 文件名中读取）；`POST /api/video-imports` 命中即 409 `VIDEO_ALREADY_SPLIT`，前端弹窗「该视频已经切分过」；不改 `data_video` 8 列
  - [ADR-0011-GPU离线切片FastAPI服务.md](ADR-0011-GPU离线切片FastAPI服务.md) —— 用户要求切片改用 GPU（NVDEC+NVENC）加速，切分模块落 FastAPI，`GPU_ID` 环境变量选卡；Fastify 仍负责权限/去重/命名/`data_video` 写入；不加 Redis 队列，暂不计划 CPU 回退，远程算力服务器与共享存储后续再说；**目录位置先由 ADR-0012 改为 apps/gpu-split、2026-12-25 由 ADR-0013 回退到 services/inference**
  - [ADR-0012-GPU切片提升为apps一级应用.md](ADR-0012-GPU切片提升为apps一级应用.md) —— ~~用户指出项目将作为模块接入别人系统，GPU FastAPI 至少应与 api/web/worker 同级；将应用从 services/inference 迁到 `apps/gpu-split`，修订 ADR-0004 目录边界~~（**2026-12-25 由 ADR-0013 取代**）
- 2026-12-25 新增：
  - [ADR-0013-GPU切片服务回退到services-inference.md](ADR-0013-GPU切片服务回退到services-inference.md) —— 用户确认 FastAPI 与 TS 后端解耦、服务器部署也解耦，回退到 `services/inference`；`apps/` 恢复纯 TypeScript（api/web/worker），根 `dev` 第三进程恢复 `inference` / `pnpm dev:inference`（`dev:gpu-split` 仅兼容别名）；GPU FastAPI 接口/GPU_ID/8001 端口与用户数据不变
- 2026-12-27 新增：
  - [ADR-0014-姿态标注实验切片预览与多切分方案.md](ADR-0014-姿态标注实验切片预览与多切分方案.md) —— 用户确认 `data` 字段先不改、不把 185 条实验切片物化为 `data`；姿态页只读 `data_video` 预览，不建 N 张表，按 `(segment_seconds, pet_size)` 实时分组（2/3/5 秒与体型）；三角色均可看；Windows 开发用 Fastify Range，Linux 上线仍用 Range 并改 Nginx；正式 `data` 与 `video_id` 外键待 CSV→切分文档→超管审核→执行切分/txt 流程；`segmentSeconds` 分配校验后续再做
- 2026-12-28 新增：
  - [ADR-0015-CSV切分计划与data_pose窗口写入.md](ADR-0015-CSV切分计划与data_pose窗口写入.md) —— 用户确认 `data` 更名 `data_pose`；CSV 驱动固定 2 秒窗/120 槽、窗口内现存行全部有效且有效行≥100；`data_pose.video_id` 唯一外键→`data_video.video_id`，新增 `data_video.materialized`；计划存 JSON 文件、同页审阅确认、单机串行、txt-only 不生成实体切片/不使用 GPU；真实视频时钟精度本轮不验证
- 2027-01-01 新增：
  - [ADR-0016-权限分级与前端元数据权限及数据资产.md](ADR-0016-权限分级与前端元数据权限及数据资产.md) —— 用户确认 `role.vision_data`（可视化前端元数据，默认开启，超管可关闭）；权限分通用（暂不做）/一级（canLabel、visionData，左右开关控制普通管理员/标注员）/二级（查看进度、查看他人结果、导入切分、数据资产，写死仅超管）；数据资产 `GET /api/data-assets` 仅超管、两圆盘；样例视频按 2/3/4/5 秒切分共 227 窗

## 规划内容
- 上述 0001~0005 五篇初始 ADR + 0006~0016；后续随项目演进的重大决策（缓存策略、部署扩容、媒体存储等）陆续追加

## 入口文档
1. 根 [AGENTS.md](../../AGENTS.md) → 本目录
2. 当前需求背景见 [PRD v2.7](../PRD/PRD_视频标注管理系统_核心功能模块方案_v2.7.md)；各篇 ADR 正文保留其决策时的历史版本引用
3. 术语见 [glossary.md](../glossary.md)

## 约束
- **新增 ADR 规则**：编号顺延（下一篇 0017），文件名格式 `ADR-XXXX-短标题.md`，每篇含背景/决策/备选/后果
- 已 Accepted 的 ADR 不允许就地修改；需要变更时写新 ADR 并注明取代（Supersedes）旧篇，旧篇标注 Superseded
- ADR-0001~0005 写作于 v2.4/v2.5 时期，其中与 PRD v2.6 冲突的条款已由 ADR-0006 部分取代；ADR-0006 中审核员/计件相关条款由 ADR-0007 修订；**2026-12-22 起，涉及旧 6 表/T03b 数据模型及旧多人标注/审核/计件口径的条款由 ADR-0008 阶段性取代**；其余冲突项详见 [tasks.md](../tasks.md) §7、PRD v2.7 与 [数据模型对齐.md](../数据模型对齐.md)
- 只放 Markdown；与需求无关的细节留在 PRD，与实现无关的取舍不在 ADR 展开
