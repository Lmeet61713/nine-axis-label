# ADR-0030-音频Phase0嵌入实验与模型资产入库

- 日期：2027-01-02
- 状态：Accepted（仅 Phase 0：最小受管模型资产、CC0 样例、本地嵌入/相似度 CLI 与实验；**不实施音频标注表/API/页面，不冻结阈值/正式参考集**）
- 关联：[音频标注 PRD v0.2](../PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md)、[音频 Phase 0 报告](../音频Phase0-模型相似度实验.md)、[audio_dog README](../../services/inference/audio_dog/README.md)、[模型资产 README](../../model_data/audio_model/README.md)、[CC0 样例 README](../../model_data/audio_samples/README.md)、[数据模型对齐](../数据模型对齐.md)、[ADR-0002](ADR-0002-postgresql-主库.md)、[ADR-0004](ADR-0004-语言边界.md)、[ADR-0028](ADR-0028-annotation_result-label作为当前最终标签.md)

## 背景

音频标注 PRD v0.1 设计了“完整源音频 → 逐窗门控/相似度 → 区间候选 → 人工审核 → 五票/抄送”的路线，但正式 10 条参考音频尚未提供，也没有验证过本地模型包的 embedding 提取、两两/参考相似度、真实视频耗时。用户批准先做 Phase 0：只验证与设计，不建音频表/API/页面；优先使用当前 registry 活跃狗头 `dog-v2-beats6-20261209` 和共享 BEATs，而不是 README 中过时的旧 dog-v1 十折；不微调、不设正式阈值。

## 决策

1. **最小模型资产入库**：只把狗声筛选与 embedding 实验必需的 10 个运行时文件复制到 `model_data/audio_model/`：共享 BEATs（346.32 MiB）、活跃狗头 `dog-v2-beats6-20261209/classifier.pt`（162.29 MiB，tuned 线性头）与 manifest、动物门控/物种门控（各约 1.52 MiB）、deployment/registry/门控/狗标签配置，共 536,499,630 字节。`model_asset_manifest.json` 固定相对路径、字节数与 SHA-256，加载前逐项校验，并交叉核对 registry → 活跃狗头 manifest → classifier / 门控 / 标签。猫头、旧 dog-v1 十折、语音回应 corpus、服务脚本、模型 zip 均不入库；不把整个模型包提交。
2. **代码与安全边界**：最小 BEATs 推理代码（MIT，保留 LICENSE）放 `services/inference/audio_dog/vendor/beats/`；新 Python 包 `services/inference/audio_dog/` 在仓库唯一允许 Python 的 `services/inference` 下，独立于 GPU 切片 `main.py`，不访问数据库、不启 HTTP 服务、不修改 `main.py`。权重加载前必须通过 SHA 校验；`torch.load(weights_only=False)` 仅用于已验证的本地 BEATs 文件，门控/狗头全部 `weights_only=True`。模型包**没有 LICENSE 文件**：BEATs 上游为 MIT（副本与来源说明见 `THIRD_PARTY_NOTICES`），狗头/门控的对外再分发/商用授权未明；本轮在用户批准的范围内用于内部 Phase 0 并纳入仓库，**上线/对外交付前必须由模型提供方确认授权**；不得据此推断可自由再分发。>100MB 的 `.pt` 由 Git LFS 跟踪（`.gitattributes`），不直接塞入普通 Git 对象。
3. **嵌入/预处理契约**：16 kHz 单声道；推理窗 3 秒、步长 1.5 秒；短于 3 秒右侧补零，长音频末尾追加尾部对齐窗。一次前向同时产出两个**不同空间**的 768 维 embedding：
   - base：`beats-as2m-frozen-12l-mean-768-v1`（冻结共享 BEATs 12 层均值池化）；
   - tuned：`dog-v2-beats6-tuned-12l-mean-768-v1`（冻结前 6 层 + 微调后 6 层的 TunedLinear 尾部）；
   并输出动物门控（animal/non_animal）、物种门控（cat/dog/neg）与狗四分类概率（bark/growl/whine/acute，对应犬吠/低吼/呜咽/尖细叫声）。两空间 ID 必须分开记录，禁止混用；四分类仅辅助证据，不作门控等价物或人工真值。
4. **样例与临时参考集**：首选 OpenBark 仓库未提供可直接取得的音频（仅 schema/数据卡；Hugging Face/Zenodo 在本机不可达），改用许可清晰的 BigSoundBank CC0 1.0 小样例：10 段狗声 + 7 段非狗声，共 17 个 OGG、2,543,285 字节、解码总时长 141.74 秒；逐文件来源页/下载 URL/作者/许可/SHA/时长记在 `model_data/audio_samples/samples.json`，附 CC0 法律文本与来源许可证据。未使用 ESC-50、DogSpeak 等非商业/许可不明数据。正式 10 条参考仍未提供，实验用 **3 条临时参考**（D02/D04/D10，`temporary_reference=true`），从查询集排除；它们仅用于跑通 pairwise/raw cosine/`(S+1)/2` 映射/mean-max-top-k-centroid，**不得用于阈值校准或验收**，正式参考到位后需整体替换并重跑。
5. **CLI 与产物**：新增可复跑 `audio_dog` CLI（`verify-assets`/`analyze`/`pairwise`/`score-refs`），输出 JSON/JSONL/CSV，记录模型/SHA/预处理/嵌入空间、逐窗门控/概率/嵌入与分阶段耗时、临时参考标记与重叠告警；支持 `--device cpu|cuda`，但本次仅在 Python 3.13 + `torch==2.7.1+cpu`/`torchaudio==2.7.1+cpu` 的隔离 venv（`runtime-data/audio-poc/venv`，不入库）中运行，**GPU 未测**。新增依赖清单 `services/inference/requirements-audio.txt`，不与 GPU 切片依赖混合。
6. **本轮只设计不实现的部分**：音频三表/`audio_source`/`data_audio`/`audio_result`、导入 API/页面、候选审核/标注/终判页面均未创建；数据导入采用受管 Inbox 与数据资产展示设计写入 PRD v0.2 §4.8/§4.9，仅设计。不把真实视频或其音频/转写复制进仓库；真实视频只在本地只读解码并输出聚合数值/耗时。

## Phase 0 结果摘要（详见报告与本地 `runtime-data/audio-poc/reports/`）

- **资产校验与数值对拍**：`verify-assets` 校验 10 项通过。与上游 `pet_voice`（BEATs + TunedLinear + 两门控 + 四分类）在 4 个案例（3/6/1/9 窗，含尾部对齐窗）上 base/tuned/animal/species/dog4 最大绝对误差均为 0.0（atol 1e-5）；batch=1/4/8 与 batch=全部窗口的差异 base≤1.10e-6、tuned≤3.33e-5、概率≤2.86e-5；base 与 tuned 空间明显不同（D01 最大绝对差 0.7121、平均 0.1439）。测试 50 项。
- **样例门控（7 狗 vs 7 非狗查询，3 条临时参考已排除）**：物种 dog 概率 AUC 1.000（均值 0.674 vs 0.0002，但狗类中位数 0.995 而有个别低值）；动物门控 AUC 0.857（狗均值 0.997 vs 非狗 0.369）；cat 门控 AUC 0.551，说明部分狗长嚎/唱歌可能被归为猫；负样本门控对非狗均值 0.857。**n=7+7，来源单一，不能用于估计真实准确率。**
- **临时参考相似度（3 条参考，查询排除参考本身；映射分 = (raw cosine + 1)/2）**：base 平均聚合的狗映射分均值 0.8740（中位 0.9072）、非狗 0.6730（中位 0.6490），AUC 0.9592；tuned 狗均值 0.8588、非狗 0.6777，AUC 也 0.9592（基线与微调在本次小样本上未拉开差距）。max/top-k/centroid 均同向，AUC 相近。**0.40/0.70 初值在样例上不能可靠区分**：狗样例 7/7 的均值都 ≥0.70；非狗 base 均值有 2/7 ≥0.70、5/7 落 0.40–0.70、0/7 <0.40（tuned 为 1/7 ≥0.70、6/7 落 0.40–0.70、0 低于 0.40）。若按 0.40 丢弃，本样例非狗一个都拦不住；按 0.70 自动发布，会放入非狗样例且把全部狗样例放行——不能据此启用自动发布/丢弃。
- **两两余弦（片段嵌入与逐窗）**：同狗/同录音组 5 对 base 片段余弦均值 0.8867、tuned 0.8575；不同狗 40 对 base 均值 0.7230、tuned 0.7088；狗 vs 非狗 70 对 base 均值 0.3538、tuned 0.3685；非狗 vs 非狗 21 对 base 均值 0.3090。同组整体更高，但不同狗最大可达 0.8964，高于同组最低 0.8218——**余弦可用于狗声/非狗声筛选，不足以做个体身份识别，也不能靠单一阈值消除重叠**。
- **真实视频本地耗时（CPU 6 线程，AAC 48 kHz 双声道，只读不落音频）**：V1 9.728 s / 6 窗，前向 0.875 s、总 0.941 s、RTF≈0.097；V2 170.24 s / 113 窗，前向 16.702 s、总 16.928 s、RTF≈0.099，batch=8 中位约 6.76 窗/秒；模型加载约 2.238 s。两段视频聚合门控输出不同（V1 species dog 均值 0.990；V2 animal 均值 0.565、species neg 均值 0.694，提示真实音频中可能混有大量非狗/不确定片段），**模型概率不是人工真值，未据此筛区间**。
- **结论**：本地 `dog-v2` + base/tuned embedding 管线数值可靠、CPU 速度可接受，适合继续做参考/阈值校准；当前没有足够参考或带真值评测集来确定 `embedding_extractor_id`、阈值或自动发布策略。正式 10 条参考音频与独立评测集仍缺，Phase 0 不通过验收/不启用自动发布。

## 备选

- **直接调用已有 6007 服务**：其 `/api/analyze` 只返回概率、不返回逐窗 embedding/时间偏移并限制约 5 秒，无法完成完整音频逐窗参考相似度；否决作为 Phase 0 唯一入口。
- **只微调后 tuned 头、不保留 base**：两个空间结论可能不同；本次直接对比 base/tuned 后未见 tuned 明显优势，保留两者便于后续校准，正式选择需参考/评测到位后另定。
- **先复制完整模型包**：包含猫头、dog-v1、语音回应资源等无关/超限内容；否决。
- **下载 ESC-50 等数据**：非商业/许可不明，不适合入库；否决。
- **把 3 条 Open 样例参考当正式参考并定阈值**：用户口径正式参考为 10 条且未提供；样例只验证管线，不用于阈值/验收。
- **现在建音频表/API/页面**：用户已批准本轮只设计不实现，且阈值/参考未定；否决提前实现。

## 后果

- 仓库新增约 512MB 的 LFS 模型资产与 2.5MB CC0 样例、独立 CPU 推理/实验工具和报告；普通 Git 仅保存 LFS 指针，克隆/拉取需安装 Git LFS。本机 `runtime-data/audio-poc/venv`（约 1.47GB）与全部实验中间文件不入库。
- Phase 0 证明了数值对拍、base/tuned 分开、门控/相似度评测与 CPU 性能，也暴露了小样本下 0.40/0.70 阈值不可靠、物种门控会把部分狗声归为猫、相似度与“同狗/同场”混淆等风险；正式参考/评测集缺失时不得进入自动发布。
- 模型包 LICENSE 风险仍未解决；对外交付/再分发前须获得模型提供方授权。体重/内存：当前一次载入整段波形，超长音频（>10 分钟）后续需分片流式；GPU 吞吐、更多设备/场景样本、独立评测集仍待验证。
- 相关实现/文档：`services/inference/audio_dog/`（README、tests、CLI、vendor BEATs）、`model_data/audio_model/`、`model_data/audio_samples/`、`docs/音频Phase0-模型相似度实验.md`、PRD v0.2、本 ADR。`services/inference/main.py`、现有 API/DB/Web 与姿态流程未改；真实视频仅本地使用。
