# ADR-0036-本地Milvus连通与RAG规划

- 日期：2027-01-02
- 状态：Accepted（仅只读连通 + 规划；不创建 collection、不写向量、不建知识表/API/UI）
- 关联：[RAG v0.2 设计计划](../PRD/PRD_标注知识助手_RAG_v0.2.md)（v0.1 保留）、[ADR-0024 AI 问答浮窗与外部模型接入](ADR-0024-AI问答浮窗与外部模型接入.md)、[备份与恢复指南](../guides/数据备份与恢复.md)

## 背景

用户要求 RAG 先做计划，并指出本机似乎有可用 Milvus。核对发现本机已有 `C:\Users\33099\docker-compose.yml`（Milvus v2.4.0 + etcd + minio）和 `C:\Users\33099\volumes\milvus` 数据目录，但 Docker Desktop/WSL 起初停止、19530 未监听；本机 PostgreSQL 无 pgvector，`E:\miniconda3` 的 ChromaDB 与本项目无关。

## 决策

1. **先连通、不使用**：启动本机 Docker Desktop 与既有 Milvus compose，确认三个容器 healthy、9091 健康检查 200、19530 可连；在独立临时 venv 安装 `pymilvus 2.4.15`（Python 3.13），只读调用版本/`list_collections`/既有 collection 元数据。**不修改 compose、不删除 volume、不创建 RAG collection、不写入向量、不计算 embedding、不改业务表/API/UI**。
2. **现状发现**：Milvus 已有启动前旧演示 collection `my_first_table`（1 entity、INT64 id + 4 维 vector、AUTOINDEX/COSINE），与 RAG 无关，保持只读不动；pymilvus 2.4.15 需固定 setuptools `<81`（80.10.2）以保留 `pkg_resources`。
3. **RAG 架构方向**（[RAG v0.2](../PRD/PRD_标注知识助手_RAG_v0.2.md)）：PostgreSQL 是知识条目/版本/状态/正文/受众/审核的唯一真值；Milvus 只存 chunk 向量与最小检索元数据，是可重建的派生索引。只检索 active 版本，向量命中后回 PG 校验授权与状态；混合检索 = PG 关键词/全文 + Milvus 向量 → 合并去重 → 带出处展示；证据不足拒答；不自动索引全部历史文档；不做 Agent/联网/改标注。
4. **备份边界**：知识真值随整库 pg_dump 自动备份；Milvus 卷不纳入当前备份，恢复后从 active 知识版本重建索引；本轮自动备份新增表不涉及 RAG（尚无知识表）。
5. **后续待确认**：embedding 模型/维度、中文检索方案（PG 无中文分词，默认 FTS 为 english；`pg_trgm`/`unaccent` 可用未安装）、知识表最终结构、UI/API/权限、索引任务与 Milvus 是否正式生产依赖；均不排期、不建表。

## 被否决的选项

- **直接用 ChromaDB 当生产向量库**：本机虽有 ChromaDB，但用户明确指向 Milvus；同时维护两套向量索引会分叉；只作环境事实记录，不使用。
- **把 Milvus 当权限/状态真值**：向量库不能替代 PostgreSQL 的授权、版本与审计；只做可重建索引。
- **本轮实现 RAG 表/API/页面或先建 collection**：用户只要求计划与连通；避免未定 embedding/治理前固化 schema 或写入无效向量。

## 后果与证据（2027-01-02）

- Docker Desktop + 既有 compose 启动成功；`milvus-standalone` 镜像 `milvusdb/milvus:v2.4.0`，三容器 healthy，19530/9091 监听，`GET :9091/healthz` = 200 OK；临时 venv `runtime-data/rag-poc/venv`，pymilvus 2.4.15；连接结果与 `list_collections=["my_first_table"]` 保存在 `runtime-data/rag-poc/connectivity-check.json`。
- 未创建新 collection、未写向量、未改旧 collection；RAG 无表/迁移/API/UI；RAG v0.2 仅为计划文档。
- 运行期副作用：Docker Desktop/三容器保持运行，镜像拉取约 2.76GB；C 盘空间较紧。compose 端口绑定 0.0.0.0 且无认证，仅适合本机开发，不暴露公网；是否长期保留由用户决定。

## 待办

- 用户确认是否将 Milvus 作为正式 RAG 依赖及长期保持运行；若暂不实施，可停止 Docker/Milvus（不要删除 volume）。
- 内容负责人确定首批审核知识条目；再启动 RAG 原型。
