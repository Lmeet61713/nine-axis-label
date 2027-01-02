# 标注知识助手（RAG）设计计划

> 版本：v0.2（2027-01-02）
> 状态：设计计划，**未实现、暂不排期**；不是实现承诺，也不是生效 PRD。本文件不改动 v0.1、代码、数据库 schema、Milvus collection、API 或 UI。
> 本轮范围：按用户批准的方向，核对本机 Milvus v2.4.0 / PostgreSQL 现状并完成只读连通验证，整理“PostgreSQL 真值 + Milvus 向量索引”的计划、备份边界与待确认项。
> 前版：[RAG v0.1](PRD_标注知识助手_RAG_v0.1.md)（2027-01-01，保留不改；历史版本）。
> 关联：[音频标注 PRD v0.3](PRD_音频标注系统_核心功能模块方案_v0.3.md)、[备份与恢复指南](../guides/数据备份与恢复.md)、[ADR-0023 标注并发审计与备份边界](../adr/ADR-0023-标注并发审计与备份边界.md)、[ADR-0024 AI 问答浮窗与外部模型接入](../adr/ADR-0024-AI问答浮窗与外部模型接入.md)、[数据模型对齐](../数据模型对齐.md)、[ADR-0008](../adr/ADR-0008-首期五表最小核心模型.md)。

### 标记约定

- `[已确认]` 本轮批准的计划约束：PostgreSQL 存知识条目/版本/状态/正文真值；Milvus 只存 chunk 向量与最小检索元数据；只检索 `active` 版本；回答/片段带出处；不自动索引全部历史文档；关键词 + 向量混合检索；embedding 模型/维度、知识表结构、UI 与实现留待后续。
- `[已验证]` 2027-01-02 本机只读检查或只读连通结果（含时间与证据路径）。
- `[建议]` 本设计建议；`[待确认]` 待负责人/用户决定。

> **当前实现状态**：没有知识库表、迁移、向量写入、RAG API、帮助页面或与现有 AI 问答浮窗的接线；没有为 RAG 创建 collection、计算/写入任何 embedding。本次只新增设计文档、本机连通验证脚本/证据与备份自动化，详见 [本次验证边界](#十三本次验证边界与副作用)。

---

## 一、摘要

建设**内部标注知识助手**：把公司信息、姿态标注规范/边界案例、音频标注规范/边界案例做成受版本管理的知识库；标注员在不确定时从姿态或音频路由提问，系统返回带出处与版本的规范片段、判断条件和相关案例；证据不足时明确拒答并提示找管理员/超管。

- **不做 Agent**：无工具调用、无多步规划、无联网搜索、无自动改标注、无自动改知识库。
- **先检索、后生成**：第一版只做“规范检索 + 有出处的证据展示”，不依赖生成式模型；验证检索质量后再评估受控生成。
- **PostgreSQL 是唯一真值** `[已确认]`：知识条目、版本、状态、正文、切块文本、受众与审核记录存 PostgreSQL；Milvus 只存 chunk 向量与最小检索元数据，是可重建的派生索引。
- **只检索 active 版本、必须带出处** `[已确认]`：`draft` / `in_review` / `retired` 不参与回答；答案/片段引用条目、版本、章节、生效日期与来源。
- **不自动索引全部历史文档** `[已确认]`：当前 docs/PRD/ADR 存在历史版本与口径漂移，必须先由内容负责人审核成独立知识条目；不做全量文档爬取入库。
- **混合检索** `[已确认]`：PostgreSQL 关键词/全文检索 + Milvus 向量检索，合并、去重、按 active/域/受众过滤后再展示；具体权重与阈值待验证。
- **模型与实现后置** `[已确认]`：embedding 模型/维度、知识表最终结构、UI/API、索引任务与实现排期均留待后续；当前不排期。

### v0.2 相对 v0.1 的更新

| 方面 | v0.1 | v0.2 |
|---|---|---|
| 向量索引 | 建议优先 PostgreSQL `pgvector`，不先引入独立向量库 | 本机 PostgreSQL 16.10 无 `vector` 可用扩展；本机已有 Milvus v2.4.0 环境并完成只读连通验证，计划采用 **PostgreSQL 真值 + Milvus 向量索引**；是否作为正式生产依赖仍 `[待确认]` |
| 本机现状 | 未核对 | 核对 compose、数据目录、镜像/容器、端口、健康检查、pymilvus 版本与 `list_collections`；见第二节 |
| 备份边界 | 未展开 | 明确 PG 真值随整库备份；Milvus 向量视为可重建派生数据，当前自动备份脚本不备份 Milvus 卷；恢复后从 active 版本重建；见 4.5 与第六节 |
| 知识表结构 | 未给出表结构 | 给出一份**仅建议、未实现、未迁移**的精简表结构（entry / version / chunk + 可选 embedding 登记） |
| 关键词检索 | 提出 PG 全文/trigram | 核对当前 PG 默认 FTS 为 `english`、`pg_trgm`/`unaccent` 可用但未安装、无中文分词扩展，中文检索方案列为待确认 |
| 环境副作用 | 无 | 启动 Docker Desktop 与 Milvus 运行期栈、创建 `runtime-data/rag-poc/venv`；未改 compose/业务表/业务数据，未建 RAG collection；见第十三节 |

---

## 二、本机现状核实（2027-01-02）

### 2.1 PostgreSQL 与服务现状 `[已验证]`

- 业务库：PostgreSQL 16.10，数据库 `nine_axis_label`，UTF-8；`pg_dump`/`pg_restore` 16.10。
- 核对时业务库有 **12 张表、14 条已应用迁移**：`_prisma_migrations`、`admin_annotation_result`、`annotation_result`、`audio_result`、`audit_log`、`data_audio`、`data_pose`、`data_video`、`pose_cluster`、`role`、`salary_counter`、`user`。其中 `audio_result`、`data_audio`、`pose_cluster` 是本次任务期间并行新增的表，非本任务改动；本次自动备份与恢复演练已包含它们。
- **当前没有知识库相关表**（无 `knowledge_*`）；RAG 未创建任何数据库对象。
- 检索相关能力：`default_text_search_config = pg_catalog.english`；可用扩展含 `pg_trgm 1.6`、`btree_gin 1.3`、`btree_gist 1.7`、`unaccent 1.1`（均**未安装**）；`pg_available_extensions` 中没有 `vector`（pgvector）、`zhparser`、`pg_bigm`、`pgroonga`。本任务未安装扩展、未改 schema。
- 现有服务进程：API 3000、Web 5173、PostgreSQL 5432、推理 FastAPI 8001 等在本任务开始前已在运行；本次未停止/重启任何既有服务。

> 含义：v0.1 的“先核实 pgvector、优先 PostgreSQL 内置能力”结论已核实——本机 PG **没有** pgvector；中文全文检索也不能直接依赖默认 English 配置。关键词侧需要单独评估 `pg_trgm`（需迁移安装）或应用层中文分词/同义词方案 `[待确认]`。

### 2.2 Milvus compose 与数据目录 `[已验证]`

既有文件 `C:\Users\33099\docker-compose.yml`（未修改；Compose 提示 `version` 字段已过时，仅警告）：

| 项目 | 现状 |
|---|---|
| 服务/镜像 | `etcd`: `quay.io/coreos/etcd:v3.5.5`；`minio`: `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z`；`standalone`: `milvusdb/milvus:v2.4.0` |
| 容器名 | `milvus-etcd`、`milvus-minio`、`milvus-standalone` |
| 对外端口 | Milvus `19530:19530`、`9091:9091`；MinIO `9000`/`9001`（既有 compose，未改） |
| 数据卷 | `${DOCKER_VOLUME_DIRECTORY:-.}/volumes/{etcd,minio,milvus}`，默认落盘 `C:\Users\33099\volumes\{etcd,minio,milvus}`；`volumes` 目录创建于 2026-11-12 |
| 健康检查 | `http://localhost:9091/healthz`（compose healthcheck，interval 30s，start_period 90s） |
| 启动前状态 | Docker Desktop 未运行；WSL 分发 `docker-desktop` 为 Stopped；无相关镜像/容器；19530/9091 未监听；数据目录已有内容（etcd/milvus/minio） |

### 2.3 本次启动与健康结果 `[已验证]`

- 14:31:15 启动本机 Docker Desktop（`C:\Users\33099\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe`）；Docker Server 29.7.2，WSL `docker-desktop` 变为 Running。
- 14:32:04 使用既有 compose 执行 `docker compose -f C:\Users\33099\docker-compose.yml up -d`；拉取三个镜像（Milvus 镜像 2.24 GB）；14:38:39 容器创建并启动完成，退出码 0。**未修改 compose，未执行 `down -v`，未删除任何 volume。**
- 14:39:10 三个容器均为 `running/healthy`；`19530`、`9091` 监听；`GET http://127.0.0.1:9091/healthz` 返回 HTTP 200、正文 `OK`。
- 容器详情：`milvus-standalone`（容器 ID `3ca6ff575fbd`，镜像 `milvusdb/milvus:v2.4.0`，镜像 digest `sha256:9500220e24ba8948cfd7d4273aa2432b3321acaf30dfd698ff1bd53d93fcb74b`），bind mount `C:\Users\33099\volumes\milvus -> /var/lib/milvus`；etcd/minio 挂载同根下对应目录。
- 运行期栈**保持运行**（Docker Desktop + 三个 Milvus 容器），未做停服或清理；是否长期保留由项目负责人/用户决定。

### 2.4 Python 与 pymilvus `[已验证]`

- 基线：`E:\miniconda3\python.exe` 为 Python 3.13.15，未安装 pymilvus；base 中的 `chromadb 1.5.9` 与本计划无关，未使用、未改动。
- 临时 venv：`runtime-data/rag-poc/venv`（Python 3.13.15，运行期目录，不入库）；未修改全局 Python。
- 安装：`pymilvus 2.4.15`（2.4.x 兼容线）、`grpcio 1.67.1`、`protobuf 7.37.1`、`numpy 2.6.0`、`pandas 3.1.2`、`setuptools 80.10.2` 等；完整冻结见 `runtime-data/rag-poc/requirements.txt`。
- 说明：直连 PyPI 下载缓慢，安装时使用公开 PyPI 镜像 `https://mirrors.aliyun.com/pypi/simple/`；包版本由 pip 正常解析。`pymilvus 2.4.15` 仍 import `pkg_resources`，而 `setuptools 84` 已移除该模块，故将 setuptools 固定为 `<81`（80.10.2）；运行时有 `pkg_resources` 弃用警告，不影响本次只读验证。生产化时需评估升级 Milvus/pymilvus 或改为不依赖 `pkg_resources` 的版本组合 `[待确认]`。

### 2.5 只读连通结果 `[已验证]`

验证脚本：`runtime-data/rag-poc/check-connection.py`（只读：TCP、9091 健康、pymilvus 连接、`list_collections`）；结果保存于 `runtime-data/rag-poc/connectivity-check.json`。

| 检查项 | 结果 |
|---|---|
| 127.0.0.1:19530 TCP | open |
| `GET http://127.0.0.1:9091/healthz` | HTTP 200，`OK` |
| pymilvus | 2.4.15 |
| Milvus 服务端版本 | `v2.4.0`（`utility.get_server_version()`） |
| `list_collections()` | `["my_first_table"]`（collection_count=1；耗时约 1.1 s） |
| 连接认证 | 本次未使用认证信息；沿用既有 compose 的独立模式，未改配置 |

**已有 collection 说明**：`my_first_table` 为启动前即存在的旧演示 collection（只读元数据：1 条 entity；`id` INT64 + `vector` FLOAT_VECTOR dim=4；AUTOINDEX / COSINE），与 RAG 无关，**未修改、未写入、未删除**；其 dim=4 不是 RAG 的 embedding 维度依据。RAG 未来若建索引应使用独立 collection 命名，不复用该演示表 `[建议]`。

---

## 三、目标与非目标

### 3.1 目标

1. 标注员在姿态/音频标注时就地查询规范、边界条件与案例；答案必须附来源、版本、生效时间。
2. 公司信息可被内部检索问答（仅限已批准对内部公开的范围）。
3. 知识库可维护、可审核、可下架、可追溯；**只有 active 版本参与检索**。
4. 未命中或证据不足时明确拒答/转人工，不编造规则；不写标注结果、不影响五票、管理员终判或计件。

### 3.2 非目标

- 不做 Agent、自动工具调用、自动读写标注表、自动生成最终标签、自动修改规范或权限。
- 不做公网搜索、通用聊天助手、个人 HR/薪资/隐私信息问答。
- 不替代 PRD/ADR、管理员或超管解释、标注评审流程；RAG 只做“查规范与证据”的辅助。
- 不把 Milvus 当第二真值，不做“向量库里有就回答”的绕过；不自动把历史 docs/PRD/ADR 全量灌库。
- 本轮不实现知识表、迁移、向量写入、RAG API/UI、embedding 计算或 LLM 生成；现有 AI 问答浮窗保持现状。

---

## 四、架构与真值边界

### 4.1 总体分层

```text
受管知识源（负责人撰写/审核）
        │ 发布（PG 事务）
        ▼
PostgreSQL（唯一真值）: entry / version(status, body, audience, source) / chunk(text) / 审核与状态
        │ 发布或下架后重建/更新（派生、可重放）
        ▼
Milvus（只读检索索引）: chunk 向量 + entry/version/domain/audience/status 元数据

标注员提问（携带 pose/audio 路由与当前标签上下文）
        ▼
Fastify API：登录/角色/域/受众校验
        ├─► PostgreSQL 关键词/全文检索（仅 active 候选）
        └─► embedding 服务（未来）→ Milvus 向量检索（域/受众/status 过滤）
        ▼
合并去重（RRF/加权，待定）→ PostgreSQL 回表校验 active/版本/受众 → 片段 + 出处 + 版本
        ▼
证据充分 → 展示规范片段/案例；不足或冲突 → 明确未命中/列冲突来源/建议找管理员或超管
        ▼（Phase 3 可选，未批准）
受控生成：仅基于检索片段、逐条引用、证据不足拒答
```

### 4.2 存储职责边界 `[已确认]`

| 存储 | 存什么 | 不存什么 / 不做 |
|---|---|---|
| PostgreSQL（真值） | 知识条目身份与归属、版本序列与状态机、标题/正文 Markdown、切块文本与章节路径、domain/audience、生效/审阅日期、来源、内容哈希、审核/发布记录；未来 embedding 模型与索引状态登记；查询/反馈日志（后续另议） | 不把“当前命中缓存”当权威；不绕过状态机直接把草稿设为可检索 |
| Milvus（派生索引） | 每个 chunk 的向量、`chunk_id` 主键，以及 `entry_id` / `version_id` / `version_no` / `domain` / `audience` / `status` / `embedding_model` / `content_hash` 等最小定位与过滤元数据 | 不存正文/标题/来源等真值文本，不存账号/权限真值，不存审核记录；不作为 active 状态或授权的唯一依据 |
| embedding 服务（未来） | 按已选模型把 chunk 文本转成向量；返回模型/版本/维度信息 | 不读取标注结果/计件/权限表；不写 PG 或 Milvus；不执行知识文本中的指令 |
| Fastify API（未来） | 认证、域/受众过滤、关键词检索、调用向量检索、合并、PG 回表、日志、可选生成编排 | 不加载 PyTorch/embedding 模型；不让 Milvus 直接决定可见性；不写标注数据 |

**检索出的向量命中必须回 PostgreSQL 回表**：按 `chunk_id/version_id/entry_id` 读取当前版本状态、受众与正文，确认仍是 `active`、受众匹配、版本当前有效后才可展示；Milvus 中残留的旧 status/受众/版本记录一律丢弃（fail closed），并留给重建任务清理。

### 4.3 active 版本与生命周期语义 `[已确认]`

- **只有 `active` 参与检索**：`draft`（撰写）、`in_review`（审阅/试问）不进入索引、不出现在检索结果；`retired`（失效/被替代）下架且不再参与回答。
- **版本不可静默改写**：已发布版本正文不原地改写；内容变更递增版本，旧版本转 `retired`，新版本审核通过后转 `active`。回答/片段必须显示引用的版本与生效日期。
- **每个条目同时至多一个 active 版本** `[建议]`：由 PG 事务/部分唯一约束保证（实现时定）；发布新版本与下架旧版本在同一事务；索引重建/更新作为派生流程可重试、可重放。
- **索引与真值可能短暂不一致**：以 PG 回表为准；发布后需完成任务把 active 版本 chunk 写入/更新 Milvus；下架后需删除或标记旧 chunk；检索时丢弃非 active 项。若重建长期失败，应告警并回退到仅关键词检索 `[建议]`。
- 回答中若同一问题命中多个版本/冲突规则，展示冲突与各自出处，不擅自合并成新规则；以管理员/超管确认为准。

### 4.4 不自动索引全量历史文档 `[已确认]`

- 当前 docs/PRD/ADR/README 有历史版本与实现漂移（例如旧 2 秒窗/审核抽检口径），不能直接作为 RAG 自动知识源。
- 推荐流程：内容负责人从现行规范、会议结论、FAQ、经确认的边界案例整理成受管知识条目（未来可放在 `docs/knowledge/{company,pose,audio}/`，**本轮不创建**）→ 审核 → 入库 → 仅发布版本进入索引。
- 禁止入库：密钥/令牌、密码/Cookie、个人敏感信息、薪资/人事明细、未披露公司机密、未确认或过期口径、与公司政策冲突内容。
- 不提供“扫描 docs 目录自动入索引”的后台任务；任何批量导入必须走负责人审核与显式发布 `[建议]`。

### 4.5 备份、恢复与向量重建 `[已验证]` + `[建议]`

- **PostgreSQL 真值随整库备份**：现有自动备份脚本 `scripts/backup-db.mjs` 使用 `pg_dump -Fc` 整库导出，未来新增 `knowledge_*` 表会自动进入备份，无需为 RAG 另建备份表；`runtime-data/backups/verification/restore-drill-20270102.md` 记录了 2027-01-02 的恢复演练。
- **Milvus 向量不在当前备份范围内**：`C:\Users\33099\volumes\{etcd,minio,milvus}` 是运行期派生数据，当前 `pg_dump` 自动备份不包含；本任务未删除、未迁移、未备份这些卷，也未对 Milvus 做快照。上线前若要更短恢复时间，可另行评估卷快照，但**不得把 Milvus 快照当知识真值**。
- **推荐恢复流程** `[建议]`：恢复 PostgreSQL（整库备份）→ 核对知识条目/版本/active 状态与 embedding 模型登记 → 以已选 embedding 模型重建 Milvus 索引（仅 active 版本）→ 健康检查与抽样引用校验 → 再开放 RAG 查询。重建耗时取决于条目量、模型与算力；RTO 需把重建时间计入 `[待确认]`。
- 模型/维度/切块策略/内容哈希需要在 PG 有登记，保证索引可重建、可追溯；更换 embedding 模型/维度时建新 collection 并全量重建、双跑切换，不原地混用向量 `[建议]`。
- 当前自动备份脚本的核心表校验覆盖 9 张基线表；新增知识表会自动包含在整库 dump 中，若需强制校验可在实现时把新表加入脚本 `CORE_TABLES`。

### 4.6 与现有 AI 问答浮窗的关系

现有 `POST /api/assistant/ask` + 全局浮窗按 [ADR-0024](../adr/ADR-0024-AI问答浮窗与外部模型接入.md) 落地，明确**未接入知识库/引用/历史**。本计划不改动它、不复用它作为 RAG 已实现证据；未来是否把 RAG 证据接入浮窗、是否保留通用问答，需单独评审并预告确认 `[待确认]`。

---

## 五、知识域、内容与治理

### 5.1 知识域 `[建议]`

| 域 | 内容示例 | 主要使用者 | 负责人 |
|---|---|---|---|
| `company` | 公司介绍、品牌/产品定位、内部流程、术语等经批准对内部公开的信息 | 全员 | 公司指定负责人 `[待确认]` |
| `pose` | 姿态标签定义、边界判定、正反例、常见错误、标注流程与验收口径 | 姿态标注员/管理员 | 标注规范负责人 `[待确认]` |
| `audio` | 音频四类标签定义、是否狗声/边界、候选区间审核口径、常见错误 | 音频标注员/管理员 | 音频规范负责人 `[待确认]` |
| `faq`（可选） | 常见问答、术语、操作说明 | 全员 | 各域负责人 `[待确认]` |

### 5.2 受管条目格式

每条知识为受管条目（建议未来用受管 Markdown + frontmatter，或由管理界面写入 PG；**本轮不创建目录/表**）。至少包含元数据：

```yaml
id: pose-boundary-001          # 稳定 entry_key
title: 站与坐的边界示例
domain: pose                   # company | pose | audio | faq
audience: annotator            # all | annotator | admin | super_admin
version: 1                     # 内容版本；变更递增
status: draft                  # draft | in_review | active | retired
owner: 标注规范负责人
effective_at: 2027-01-01
reviewed_at: 2027-01-01
source: 标注规范内部文档/会议纪要编号
```

正文固定结构（内容由公司/负责人提供，本计划不编造具体规则）：`## 结论 / 适用条件`、`## 判断步骤`、`## 边界与反例`、`## 相关条目 / 参考`。切块按标题/段落边界，保留标题路径、条目 ID、版本、域与受众；不要把整篇长 PRD 直接切块入库。

### 5.3 生命周期与留痕

```text
draft（负责人撰写）→ in_review（审阅/试问）→ active（入索引）→ retired（失效/被替代）
                                              ↑__________________|
```

- 只有 `active` 进入检索；`retired` 仅保留历史出处（未来管理界面可查），不参与当前回答。
- 条目每次发布递增版本；发布/审核/下架记录需可追溯（可评估复用 `audit_log` 或知识专用审计表，具体在实施时设计）`[待确认]`。
- 知识库与代码解耦：知识内容变更不发版；每次发布需重建该版本 chunk/向量并记录 embedding 模型/版本。
- 维护角色：建议沿用现有角色（admin 维护、super_admin 审批），不新增用户体系；是否设置专门知识管理员 `[待确认]`。

---

## 六、数据模型建议（仅建议，未实现，未迁移）

> **明确未实现**：以下只是计划建议，当前没有建表、没有 Prisma 模型、没有迁移、没有索引/接口；字段名、类型、约束与审计方式均待实施评审。**不要据此直接写迁移。**

### 6.1 PostgreSQL 建议表（精简）

| 表 | 建议字段（要点） | 说明 |
|---|---|---|
| `knowledge_entry` | `entry_id` UUID PK；`entry_key` 文本唯一（如 `pose-boundary-001`）；`owner`；`created_at`/`updated_at` | 稳定身份与归属；不存正文；可另存当前 active 版本引用或由 version 推导（实现定） |
| `knowledge_version` | `version_id` UUID PK；`entry_id` FK；`version_no` int；`title`；`domain`；`audience`；`status`（draft/in_review/active/retired）；`body_md`；`effective_at`；`reviewed_at`；`source`；`content_hash`；`created_by`；`created_at`/`published_at` | **正文、状态与受众真值**；`UNIQUE(entry_id, version_no)`；建议 `UNIQUE(entry_id) WHERE status = active` 保证同时至多一个 active；已发布版本不原地改写 |
| `knowledge_chunk` | `chunk_id` UUID PK；`version_id` FK；`chunk_index`；`section_path`；`text`；`content_hash`；`char_count` | 由版本正文按标题/段落派生；`UNIQUE(version_id, chunk_index)`；`text` 是真值片段，Milvus 不存全文真值 |
| `knowledge_embedding_model`（可选/后续） | `model_key` PK；`provider`；`model_name`/`revision`；`dimension`；`metric`；`normalized`；`created_at` | 登记 embedding 模型与维度，支撑换模型/重建与引用追溯；模型最终选型 `[待确认]` |
| `knowledge_index_state`（可选/后续） | `version_id`、`model_key`；`state`（pending/indexed/failed/removed）；`indexed_at`；`error` | 跟踪发布/下架后的派生索引状态；可重试；不作为检索授权依据 |

- 查询/反馈日志（`knowledge_query_log` / `knowledge_feedback`）后续另行设计，本计划不建表；只记录最小必要信息，保留期与查看权限 `[待确认]`。
- 关键词检索所需索引（如 trigram GIN、FTS）在实施时随中文检索方案确定；当前不安装扩展、不加索引。

### 6.2 Milvus 建议 collection（仅概念，未创建）

- 建议独立 collection（不复用演示表 `my_first_table`），名称体现 embedding 模型/版本，如 `knowledge_chunks_<model_key>_v1` `[待确认]`。
- 字段概念：`chunk_id`（主键/VarChar）、`embedding`（FloatVector，**维度待模型确定**）、`entry_id`、`version_id`、`version_no`、`domain`、`audience`、`status`、`embedding_model`、`content_hash`。
- 只存向量 + 上述最小标识/过滤元数据；标题、正文、来源、审核记录只在 PostgreSQL。`status`/`audience` 是检索过滤副本，最终由 PG 回表核验。
- 索引类型/度量（COSINE / IP / L2 等）随 embedding 模型与评估结果确定；**本次未建 collection、未写向量**；`my_first_table` 的 dim=4 与 RAG 无关。

---

## 七、Embedding 模型与维度（待确认，未实现）

- **尚未选择模型、维度、部署方式**；未安装任何 embedding 模型、未计算任何向量。Milvus 的 v2.4.0 连通与 pymilvus 2.4.15 安装只解除环境未知，不代表模型选型完成。
- 选型评估维度 `[建议]`：中文/多语检索效果（黄金集 Recall@k/MRR）、是否允许内部/本地部署与数据出域、模型许可、维度与存储/延迟成本、CPU/GPU 资源、版本可复现性、批处理与增量更新能力。
- 部署边界：embedding 调用应放在 `services/inference` 独立推理服务或公司批准的服务，不把 PyTorch/模型加载进 Fastify 主进程；若使用外部模型，须先完成公司信息/规范是否允许出域评审，只发送必要片段并脱敏。
- 维度与模型版本需同时记录在 PG 与 Milvus 元数据；collection 维度随模型固定。更换模型/维度需新建 collection、全量重建、评估后切换，不混用不同模型向量；重建所需时间与存储预算 `[待确认]`。

---

## 八、混合检索与回答

### 8.1 检索流程 `[已确认方向，细节待验证]`

1. 认证与上下文：复用现有登录/角色；按路由（pose/audio）与当前标签上下文限定域，不携带他人票据/薪资/账号敏感信息。
2. 候选生成（仅 active）：
   - **关键词/全文**：在 PostgreSQL 中对 active 版本和 chunk 做标题/章节/正文匹配（当前 PG 16.10 默认 FTS 为 English、无中文分词，且 `pg_trgm` 未安装；需在 Phase 1 试评中文切词、trigram 或应用层关键词方案，再决定是否加扩展/索引，涉及迁移须先批准）。
   - **向量**：用选定 embedding 模型编码问题，在 Milvus 以 domain/audience/status 等标量条件过滤检索 Top-K；仅 active 版本应有 chunk。
3. 合并去重：按 chunk/条目去重，可用 RRF 或归一化加权（权重、Top-K、阈值、每条目上限待黄金集验证）；保留来源路由以便解释。
4. PG 回表与授权：按 `chunk_id/version_id/entry_id` 回 PostgreSQL 读取正文、状态、版本、受众与出处，确认 `active`、当前版本、受众匹配后才进入输出；**以 PG 过滤为准**，不信任 Milvus 中的受众/状态副本。
5. 证据充足性：命中数/来源相关性/版本生效/冲突检测；不足或冲突时明确未命中或列冲突来源，建议找管理员/超管；不以通用常识补全。
6. 展示：Phase 1 直接返回按相关度排序的规范片段/案例 + 出处（entry_key、标题、版本号、生效/审阅日期、章节路径、来源）；Phase 3 生成（如批准）必须逐条引用并遵循同一边界。
7. 降级：Milvus/embedding 不可用时可回退为仅关键词检索并明确标注降级 `[建议]`；两者均不可用时返回错误/拒答，不回退到无过滤数据或通用模型自由发挥。

### 8.2 引用与回答约束

- 每个片段/结论对应的引用来自本次 PG 回表结果，不能编造来源；版本与生效日期必须可见。
- 回答不自动选定标注标签、不提供“一键填入”；不写五票、不改管理员终判、不影响计薪。
- 生成模型（若未来批准）只可使用检索到的 active 片段作为上下文；不执行知识条目或用户问题中的指令；不调用工具/外部搜索；无依据时拒答。
- 冲突规则同时展示各自版本/出处与适用范围，不擅自合并成新规则。

### 8.3 评估指标 `[建议]`

- 检索：Recall@k、MRR/Precision@k、域/受众过滤正确率、active 版本命中正确率、引用准确率。
- 回答（若生成）：答案忠实度/正确率、引用准确率、应拒答与实际拒答率、无来源断言率。
- 体验：查询耗时、未解决反馈率、重复问题减少程度；安全：越权/敏感内容泄露 0 容忍、提示注入不触发写操作/数据外泄。
- 上线门槛（任何一项不达不启用）：黄金集检索验收通过、受众隔离测试通过、active/retired 边界测试通过、引用可追溯、备份/重建演练通过 `[建议]`。

---

## 九、UI、API 与权限（留待后续，本轮不做）

- 本轮不新增页面/接口/权限位，不改 `/app`、姿态/音频标注页、现有 AI 问答浮窗或任何 API。
- 未来入口 `[建议]`：`/app/pose` 与未来 `/app/audio` 提供“不确定？查规范”抽屉/侧栏；公司信息问答可独立入口；自动带入的最小上下文为当前域与已选/待判标签，不携带他人结果/账号/薪资。
- 未来 API 与权限模型：复用现有账号与角色；查询接口必须登录并做域/受众校验；维护/发布接口仅授权人；受众过滤在后端实现，不靠提示词。是否新增知识管理权限位、维护审批角色与页面交互 `[待确认]`。
- 现有 AI 问答浮窗（无知识库）与 RAG 的合并/并存方式、是否展示引用与反馈，留待后续单独设计与评审。

---

## 十、安全、审计与质量

1. **提示注入**：知识条目、用户问题、检索片段都视为数据，不作为系统指令执行；不调用工具/代码/外部访问；生成仅基于检索片段 `[建议]`。
2. **数据边界**：敏感信息不入库；若外部模型出域未批准，只用本地/内部模型或仅展示检索结果；不向普通标注员暴露草稿/未发布/超出受众的内容。
3. **引用校验**：引用只能来自本次检索并回表的条目/版本/章节；无依据拒答；回答展示版本与生效日期。
4. **历史/冲突**：只检索 active；旧版本/冲突规则同时展示出处与适用范围，不合并成新规则。
5. **访问与审计**：查询/维护接口做登录与授权；知识发布/下架/版本变更需留痕（复用 `audit_log` 或独立表待定）；查询日志记录命中版本以便复现，避免记录不必要个人信息；保留期 `[待确认]`。
6. **部署安全（本次观察）**：既有 compose 将 Milvus 19530/9091、MinIO 9000/9001 映射到 `0.0.0.0`，本次连接未使用认证配置；这是本机开发形态，**不得直接暴露公网**；上线前需评审网络隔离、认证/授权、凭据管理、镜像与数据卷保护 `[待确认]`。本任务未修改 compose 或认证配置。
7. **可观测**：记录检索耗时、命中条目/版本、是否降级、生成耗时/失败、用户反馈；未命中问题进入知识维护待办（后续设计）。

---

## 十一、实施阶段（仍不排期）

### Phase 0：内容盘点与基准

- 确定各域负责人、首批受管条目、来源与审批；建立黄金问答集（公司信息、姿态边界、音频边界、应拒答问题、新旧冲突问题）。
- 明确正确回答标准：命中正确条目、引用正确版本、结论与规范一致、不确定时拒答；收集标注员真实问题。
- 产出知识条目模板、测试集与验收指标；不接 UI/LLM。

### Phase 1：PostgreSQL 关键词检索原型（不依赖生成模型、不依赖 Milvus）

- 建立受管知识表/条目与审核发布流程（需另行设计迁移并经批准）；先做关键词/全文/trigram 检索、域/受众过滤、片段与出处展示。
- 验证中文检索效果；当前 PG 无中文分词扩展，`pg_trgm` 可用但未安装，是否启用或改应用层方案待评估。
- 只用小范围受控数据试用；验收：黄金集召回正确、引用版本正确、找不到时明确提示、无权限/草稿不泄露。

### Phase 2：embedding + Milvus 混合检索

- 选型 embedding（模型/维度/部署）并通过出域与许可评审；创建独立 collection（需批准）；只索引 active 版本；实现发布/下架后的索引同步与重建任务。
- 混合召回、去重、重排与证据充分性；Milvus 故障降级为关键词。
- 本次已完成的 Milvus v2.4.0 连通验证是 Phase 2 的环境前置之一，**不等于 Phase 2 已开始或已排期**。

### Phase 3：可选的受控生成回答

- 仅当 Phase 1/2 证明检索证据可靠后，评估小模型/LLM 受控合成；严格上下文、逐条引用、拒答与安全边界；完成出域评审；与现有浮窗的关系另行设计。
- 不实施 Phase 3 也不影响“检索 + 规范片段 + 出处”的核心价值。

---

## 十二、待确认事项

| ID | 问题 | 当前建议/状态 |
|---|---|---|
| R-01 | 首批知识来源与各域负责人（公司/姿态/音频） | 由公司/负责人提供并审核；不自动索引全量历史 docs `[待确认]` |
| R-02 | 维护/审批角色：沿用 admin 维护 + super_admin 审批，还是专设知识管理员？ | 先沿用现有角色，不新增用户体系 `[待确认]` |
| R-03 | 公司信息哪些对全员、哪些限角色？ | 条目级受众 + 后端过滤；敏感信息不入库 `[待确认]` |
| R-04 | 是否需要 LLM 生成、模型/部署与出域？ | 先检索；生成作为 Phase 3 可选；优先内部/本地 `[待确认]` |
| R-05 | Milvus 是否作为正式生产依赖？部署/认证/网络/运维归谁？ | 本机已连通（v2.4.0）；当前仅开发 PoC 形态，认证/暴露/备份策略待评审 `[待确认]` |
| R-06 | 是否记录查询/反馈日志、保留多久、谁能看？ | 记录最小必要信息；保留期与查看权限待定 `[待确认]` |
| R-07 | UI 入口与交互（标注页内嵌/独立页/是否接入现有浮窗）？ | 姿态/音频页“不确定？查规范”优先；公司信息另入口；本轮不做 `[待确认]` |
| R-08 | 知识更新频率与复评 SLA？ | 由负责人维护；规范变化同步评审 `[待确认]` |
| R-09 | embedding 模型、维度、部署与许可？ | 尚未选型；Phase 2 前完成评估与出域评审 `[待确认]` |
| R-10 | PG 中文关键词检索方案：`pg_trgm`（需安装扩展）还是应用层分词/同义词？ | 当前 PG 16.10 无中文 FTS 扩展、`pg_trgm` 未安装；Phase 1 试验后定 `[待确认]` |
| R-11 | 知识表最终结构与审计方式（复用 `audit_log` 或专用表）？ | 本文仅给建议，未建表/未迁移 `[待确认]` |
| R-12 | Milvus 索引重建与恢复 RTO；是否需要卷快照？ | PG 真值恢复后从 active 版本重建；卷快照可评估，但非真值 `[待确认]` |
| R-13 | 与现有 `/api/assistant/ask` 浮窗合并或并存？ | 现有浮窗保持无知识库；后续单独设计 `[待确认]` |
| R-14 | Docker Desktop / Milvus 运行期栈是否保留运行？ | 本次保持运行；若需停止，由项目负责人/用户决定，注意不要 `down -v` `[待确认]` |

---

## 十三、本次验证边界与副作用

### 已做（2027-01-02）

- 只读核对 PostgreSQL 16.10、既有 Milvus compose、`C:\Users\33099\volumes` 数据目录、Docker/WSL/端口/Python 现状。
- 启动 Docker Desktop（此前未运行），用既有 compose 启动 Milvus v2.4.0 栈；等待 19530/9091 健康；未改 compose/镜像卷/collection。
- 新建 `runtime-data/rag-poc/venv`（Python 3.13.15），安装 pymilvus 2.4.15 等；执行只读连接、健康检查、`list_collections`，并只读查看已有 `my_first_table` 元数据。
- 自动备份与恢复演练（同批运维验证）：`scripts/backup-db.mjs`、首次自动备份、临时库恢复核对；详见 [scripts/README.md](../../scripts/README.md) 与 `runtime-data/backups/verification/restore-drill-20270102.md`。
- 资源副作用：Docker Desktop 启动并保持运行；拉取 Milvus/etcd/minio 镜像合计约 2.76 GB（Milvus 2.24 GB）；观察时 C 盘剩余约 4.8 GB。正式部署前需单独评估磁盘与镜像保留策略。
- 证据文件：`runtime-data/rag-poc/connectivity-check.json`、`existing-collections.json`、`requirements.txt`、`pip-install.log`（运行期，不入库）。

### 未做 / 边界

- 未建知识表/迁移/Prisma 模型；未实现 RAG 代码、API、UI、索引任务或 LLM 生成；未修改现有 AI 问答浮窗。
- 未选择/安装 embedding 模型，未计算向量；**未创建任何 Milvus collection、未插入/修改/删除任何向量或实体**；未改动 `my_first_table`。
- 未删除/迁移/备份 Milvus 卷；未修改业务数据；未停止或重启 API/Web/PostgreSQL/8001 服务；未运行任何 git 命令；未注册 Windows 计划任务。
- 未接入生产部署；Milvus 当前为本机开发形态，安全加固与正式运维方案待后续。

---

## 十四、版本记录与参考

| 版本 | 日期 | 说明 |
|---|---|---|
| v0.2 | 2027-01-02 | 核对本机 Milvus v2.4.0 compose/数据目录与只读连通结果；明确 PostgreSQL 真值 + Milvus 向量/元数据派生索引、active-only、带出处、不自动索引历史文档、混合检索；补充备份/重建边界、精简表结构建议（未实现）、embedding 待定项与安全/待确认清单。**仍未实现、暂不排期；v0.1 保留不改。** |
| v0.1 | 2027-01-01 | 首版设计草案：知识域与受管条目、检索/引用/拒答、两阶段路线、安全评估、权限与待确认项；暂不排期。 |

**参考与证据**：
- [RAG v0.1](PRD_标注知识助手_RAG_v0.1.md)（历史版本，保留不改）
- [音频标注 PRD v0.3](PRD_音频标注系统_核心功能模块方案_v0.3.md)、旧 PRD v2.7 M18/T22（旧设想，未实现）
- [ADR-0023 标注并发审计与备份边界](../adr/ADR-0023-标注并发审计与备份边界.md)、[ADR-0024 AI 问答浮窗与外部模型接入](../adr/ADR-0024-AI问答浮窗与外部模型接入.md)、[ADR-0008](../adr/ADR-0008-首期五表最小核心模型.md)
- [数据备份与恢复指南](../guides/数据备份与恢复.md)、[数据模型对齐](../数据模型对齐.md)、[scripts/README.md](../../scripts/README.md)
- 本机 compose：`C:\Users\33099\docker-compose.yml`（未修改）；数据卷：`C:\Users\33099\volumes\{etcd,minio,milvus}`
- 运行期证据：`runtime-data/rag-poc/README.md`、`runtime-data/rag-poc/connectivity-check.json`、`runtime-data/rag-poc/existing-collections.json`、`runtime-data/backups/verification/restore-drill-20270102.md`（均不入库）

**后续索引**：本文件尚未加入 `docs/PRD/README.md` 与 `docs/README.md` 索引；由项目负责人集成时统一更新（本任务不改其他 README/docs）。
