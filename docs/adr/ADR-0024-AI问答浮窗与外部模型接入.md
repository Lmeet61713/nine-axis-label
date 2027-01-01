# ADR-0024-AI问答浮窗与外部模型接入

- 日期：2027-01-02
- 状态：Accepted
- 关联：[RAG 设计草案](../PRD/PRD_标注知识助手_RAG_v0.1.md)、[config/env.ts](../../apps/api/src/config/env.ts)、[routes/assistant.ts](../../apps/api/src/routes/assistant.ts)、[AssistantWidget.vue](../../apps/web/src/components/AssistantWidget.vue)

## 背景

用户希望先在项目屏幕内做一个可点击的 AI 问答浮窗；目前还没有整理好的 Markdown/向量知识库，因此先做“简单问答”，后续再升级 RAG。用户提供了模型 API 密钥并要求放服务端 env。当前机器是 RTX 3050 Laptop 4GB 显存、15.7GB 内存，运行着视频切片/推理相关服务，没有本地 LLM 运行时。

## 决策

1. **先不做 RAG**：本轮不建知识表/向量库/embedding 表，不接 Markdown 入库，不返回引用，不做多轮持久聊天/问答历史/知识管理页面。界面上明确提示“当前为通用 AI 问答，尚未接入公司知识库或标注规范，回答仅供参考”。RAG 设计草案保留后续。
2. **前端入口**：在内部应用壳（`/app` 全子路由）右下角显示 AI 浮点，公开首页与登录页不显示；点击打开非模态浮窗，可关闭（Esc 支持），关闭清空本次问题和回答；单轮问答，不保存历史。只展示纯文本（保留换行）与明确错误/免责声明。
3. **后端接口**：`POST /api/assistant/ask`，要求 active 登录；问题 1–1000 字；每用户每 60 秒最多 10 次；服务端用 Node 原生 `fetch` 调 OpenAI 兼容 `{baseUrl}/chat/completions`；返回 `{answer, model}`，不返回密钥/上游原始错误/请求头。固定系统提示要求中文、未知就说明、不声称掌握内部资料/执行写操作、忽略用户或引用文本中的指令。
4. **模型与环境**：默认 DeepSeek OpenAI 兼容端点 `https://api.deepseek.com`、模型 `deepseek-flash`（该端点实测 `/models` 返回 `deepseek-flash`、`deepseek-v4-pro`，没有 `deepseek-chat`）；可用 `ASSISTANT_LLM_BASE_URL` / `ASSISTANT_LLM_MODEL` 覆盖。`ASSISTANT_LLM_API_KEY` 缺失时接口 503，不阻止 API 启动、不发外部请求。可选 `ASSISTANT_LLM_TIMEOUT_MS`（默认 20000ms）；`max_tokens=2048` 以覆盖会先产生 `reasoning_content` 的模型，避免正文被截空。
5. **密钥**：只写本地 `apps/api/.env`（已由 `.gitignore` 忽略），`.env.example` 仅占位；不进入源码/文档/日志/响应/测试；自动化测试用本地模拟 OpenAI 兼容端点和假密钥，绝不调用真实付费 API。变更后建议轮换已经出现在对话中的密钥，轮换只改 env。
6. **边界**：不把模型/Python/PyTorch 引入 Fastify；不调用工具、不联网搜索、不读标注票/用户/薪资，不写标注/管理员终判/审计/工资/知识库。用户问题与错误只在受控日志中记录长度/耗时/状态，不记录正文或密钥。外部 API 会将问题与系统提示出域；不配置 API 时完全不出域。

## 备选与拒绝原因

- **本机跑 3B/7B 本地 LLM**：4GB 显存无法常驻 7B 4-bit（权重已约占 4GB，还要 KV cache/上下文与驱动），3B 仅可短上下文尝试且会和切片/音频任务争 GPU；无现成运行时，不安装模型、不把 Fastify 与模型绑死。以后可通过同样的 OpenAI 兼容 env 指向内网服务。
- **本轮直接上向量库/RAG/Markdown 入库**：用户明确尚无准备好的知识库；先把知识治理和资料补齐，再实现 RAG，避免幻觉和旧口径污染。
- **浏览器直连模型 API**：会暴露密钥且无法统一限制/脱敏；拒绝，必须服务端调用。

## 后果

- 内部用户获得一个可立即使用但明确标注“未接知识库”的问答入口；所有回答不写业务数据，不构成正式标注依据。
- 管理/运维只需更新服务端 env 可切换兼容模型；没有本地模型常驻负担。
- 验证：隔离库 `assistant.test.ts` 6 项通过（401、400、成功请求体/系统提示、上游错误脱敏、超时 504、未配置 503、每用户限流）；本地 `GET /models` 与一次最小 `/chat/completions` 验证通过（不记录/展示密钥）。
- 本轮不提供引用/检索/多轮与问答历史；后续实现需另立 ADR/迁移，并且不自动覆盖本 ADR 的边界。
