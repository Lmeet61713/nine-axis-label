# audio_dog — 音频 Phase 0 狗声嵌入与相似度 CLI

> 状态：2027-01-02 新增。独立 Python 包，仅用于音频 Phase 0 离线校准与管线验证；**不是**已上线的音频标注服务。
> 关联：[音频 Phase 0 模型相似度实验](../../../docs/音频Phase0-模型相似度实验.md)、[音频标注 PRD v0.2](../../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.2/§4.3/§4.7

## 当前内容

| 模块 | 职责 |
|---|---|
| `contracts.py` | 预处理契约（16 kHz 单声道、3 s 窗/1.5 s 步长、768 维）、标签顺序、活跃狗头版本、`plan_windows` 纯函数（短音频补零、追加尾部对齐窗） |
| `audio_io.py` | 本地音频/视频解码为 16 kHz 单声道 float32（WAV/FLAC/OGG 用 SoundFile，其余用 PyAV）、重采样、切窗与补零 |
| `assets.py` | 校验 `model_data/audio_model/model_asset_manifest.json` 中 10 项资产的字节数/SHA-256，并交叉核对 deployment → registry → 活跃狗头 manifest → classifier、labels、gates 配置；**不加载权重** |
| `heads.py` | 以 `weights_only=True` 严格加载物种/动物门控与狗头；`TunedDogHead` 复刻上游后 6 层尾部（含 half→float）与 center/scale + 线性四分类 |
| `model.py` | 共享 BEATs + 门控 + 狗头组合推理；一次前向同时产出 base/tuned 嵌入（共享前 6 层只算一次）、门控/四分类概率与分阶段耗时；唯一 `weights_only=False` 调用（仅已校验 BEATs） |
| `scoring.py` | L2 归一化、片段嵌入、余弦、参考集 mean/max/top-k/质心聚合、`(S+1)/2` 映射、pairwise、ROC-AUC |
| `cli.py` / `__main__.py` | `verify-assets`、`analyze`、`pairwise`、`score-refs` 子命令；JSON/JSONL/CSV、临时参考集标记与重叠告警 |
| `tests/` | 6 个测试文件、50 项测试（契约/音频 IO/评分/资产/模型集成/CLI 端到端），权重缺失时自动跳过模型相关用例 |
| `vendor/beats/` | Microsoft BEATs 推理源码（MIT，原样复制）+ LICENSE；说明见 `vendor/README.md` |

## 环境与安装（独立 CPU venv，不改全局环境）

实测：Windows x64、Python 3.13.15、`torch 2.7.1+cpu`、`torchaudio 2.7.1+cpu`、`numpy 2.6.0`、`soundfile 0.14.0`、`av 19.2.0`；CPU-only，无 CUDA。

```powershell
# 在仓库根执行；虚拟环境只放 runtime-data（不入库）
E:\miniconda3\python.exe -m venv runtime-data\audio-poc\venv
runtime-data\audio-poc\venv\Scripts\python.exe -m pip install -r services\inference\requirements-audio.txt
```

说明：`torch==2.7.1+cpu` / `torchaudio==2.7.1+cpu` 由 PyTorch CPU 索引解析；Python 3.13 有对应 wheel（已实测安装成功）。
未安装 CUDA 版 torch，因此本包 `--device cuda` 在当前 venv 会报“CUDA 不可用”；本机 RTX 3050 4GB 未用于本次基准。

## 运行命令（仓库根执行）

```powershell
$env:PYTHONPATH = "services\inference"
$env:PYTHONIOENCODING = "utf-8"
$py = "runtime-data\audio-poc\venv\Scripts\python.exe"

# 1) 仅校验模型资产 SHA-256 与配置一致性（不加载权重，约 2 s）
& $py -m audio_dog verify-assets --out runtime-data\audio-poc\reports\verify_assets.json

# 2) 逐窗分析（默认 JSON + 每窗嵌入；可加 --csv；视频直接解码，不落临时音频）
& $py -m audio_dog analyze model_data\audio_samples --out runtime-data\audio-poc\reports\samples_analyze.json --csv runtime-data\audio-poc\reports\samples_analyze.csv --batch-size 8

# 3) 样例两两余弦（base 与 tuned 分开）
& $py -m audio_dog pairwise model_data\audio_samples --out runtime-data\audio-poc\reports\samples_pairwise.json --csv runtime-data\audio-poc\reports\samples_pairwise.csv --batch-size 8

# 4) 临时参考集评分（示例：3 条临时参考；正式参考到位后替换并改 --reference-set-status official）
& $py -m audio_dog score-refs <查询文件...> --references model_data\audio_samples\dog\old-dog-barking-2-s2353.ogg model_data\audio_samples\dog\barking-dog-2-s2954.ogg model_data\audio_samples\dog\dogs-barking-and-crying-1-s1544.ogg --top-k 3 --reference-set-status temporary --out runtime-data\audio-poc\reports\samples_ref_scores.json --csv runtime-data\audio-poc\reports\samples_ref_scores.csv

# 5) 测试（50 项，约 27 s；无模型资产时模型/CLI 用例自动 skip）
& $py -m unittest discover -s services\inference\audio_dog\tests -t services\inference -p "test_*.py" -v
```

`verify-assets` 不导入 torch；其余命令延迟导入。模型加载实测约 2.2–2.3 s（CPU，torch 默认 6 线程）。

## 输出契约

### `analyze`

- **JSON**（`--out *.json` 或默认 stdout）：`schema_version / tool / generated_at / command / parameters / model / model_load_seconds / file_count / total_windows / elapsed_seconds / files[]`。
  - `model`：活跃狗头版本、manifest/checkpoint/门控/BEATs/配置的 SHA-256、embedding space 标识、标签顺序、门控参考阈值、gate checkpoint 版本与差异说明、BEATs 源码哈希、设备/线程/Python/torch 版本、资产校验通过项。
  - `files[]`：`path / decoded_via / container / source_sample_rate_hz / source_channels / source_duration_seconds / container_duration_seconds / audio_stream_duration_seconds / decoded_duration_seconds / sample_count_16k / window_count / duration_seconds / embedding_ids / batch_size / windows[] / aggregate / timings`。
  - `windows[]`：`index / start_seconds / source_end_seconds / window_end_seconds / start_sample / end_sample / zero_padded_seconds / tail_aligned / appended_tail / base_embedding_l2 / tuned_embedding_l2 / base_embedding[768] / tuned_embedding[768] / animal_gate{animal,non_animal} / species_gate{cat,dog,neg} / dog_4class{bark,growl,whine,acute}`。
  - `aggregate`：逐窗概率在窗间均值后的 `animal_gate_mean/species_gate_mean/dog_4class_mean` 与 argmax；不含任何业务阈值判定。
  - `timings`：`decode_seconds / preprocess_seconds / encoder_setup_seconds / shared_layers_seconds / base_tail_seconds / tuned_tail_seconds / gates_seconds / dog_head_seconds / total_forward_seconds / windows_per_second / total_file_seconds / realtime_factor`。
- **JSONL**（`--out *.jsonl` 或 `--format jsonl`）：每行一个窗口记录 `{schema_version, tool, task, generated_at, model, file(不含 windows), window}`，自包含、可直接流式处理。
- **CSV**（`--csv`）：逐窗一行，21 列元数据/概率/L2 范数；`--csv-embeddings` 追加 `base_000..base_767, tuned_000..tuned_767`（共 1557 列）。CSV 不含文件级汇总（汇总在 JSON）。
- `--no-embeddings`：省略 768 维嵌入（但保留 L2 范数、概率、聚合与耗时）；与 `--csv-embeddings` 互斥。

### `pairwise`

- 片段嵌入定义：`clip_embedding = L2_normalize(mean_i(L2_normalize(window_embedding_i)))`；片段余弦为两片段嵌入点积。
- 同时给出窗口级：两片段所有窗对余弦的均值/最大值（对角线固定 1.0）。
- JSON：`files[] / matrices{order, base{clip_cosine,window_mean_cosine,window_max_cosine}, tuned{...}} / pairs[]`；可选 `--include-embeddings` 输出 768 维片段嵌入；CSV 为成对表。

### `score-refs`

- 参考音频嵌入：对每条参考的逐窗嵌入做 L2 归一化 → 求均值 → 再 L2 归一化（与片段嵌入同一约定）。
- 查询的每个窗口归一化后与每条参考嵌入求余弦 `s_i`；聚合：`mean`（默认基线）、`max`、`top_k`（最大 k 条均值）、`centroid`（与参考质心的余弦）；每个聚合同时给 raw cosine S 与映射分 `(S+1)/2`。
- 输出：`reference_set{status,is_official_reference_set,label,count,files,embedding_definition,aggregations,mapping,overlaps_queries,warning} / warnings / queries[]{path,duration_seconds,window_count,base,tuned}`；每个空间给出逐窗 `per_reference_raw/raw/mapped` 与跨窗 `summary`。
- 默认 `--reference-set-status temporary`，输出 `is_official_reference_set=false`、临时参考告警，并在参考文件同时出现在查询中时写入 `overlaps_queries` 与 warnings。**临时 3 条参考不是正式 10 条，不得用于阈值校准/验收。**
- 参考集/查询为同一批文件时会有泄漏风险；本仓库样例实验已将 D02/D04/D10 从查询中排除。

## 数值对拍与稳定性（实测）

- 与上游模型包 `pet_voice`（`BeatsEncoder.encode` + `TunedLinear.encode` + 两个门控 + `TunedLinear.predict`）在相同 16 kHz WAV 上对拍 4 个案例（3/6/1/9 窗，含补零窗与尾部对齐窗）：base/tuned/animal/species/dog4 **最大绝对误差均为 0.0**（batch=全部窗口）。
- base 与 tuned 确实是不同空间：D01 上最大绝对差 0.7121、平均绝对差 0.1439，**禁止混用**。
- batch 大小（1/4/8 vs 全部窗口）带来极小浮点差：base ≤1.10e-6，tuned ≤3.33e-5，概率 ≤2.86e-5；默认 `--batch-size 8`，逐窗结果不随批合并改变。
- 同输入重复推理确定（最大差 ≤1e-7，测试覆盖）。
- 相对上游实现，本包一次前向共享前 6 层：170.24 s / 113 窗的 V2 前向约 16.7 s（RTF≈0.098，约 6.8 窗/秒），详见实验文档。

## 边界与安全

- 不连接数据库、不启 HTTP 服务、不修改 `services/inference/main.py`；不写人工标注/计数；不设置正式阈值。
- `torch.load(weights_only=False)` **仅**用于已通过 SHA-256 校验的本地 BEATs checkpoint（`model.py::_load_beats_backbone`）；门控与狗头全部 `weights_only=True`；测试用 AST 静态校验。
- 加载前必须通过 `assets.load_and_verify_assets`（10 项资产 + 配置交叉校验）；模型路径来自受信 manifest，不接受任意权重上传/任意模型目录内容。
- 真实视频/音频只读：`analyze` 直接解码到内存，不落抽音频文件、不复制真实视频进仓库；实验只在 `runtime-data/audio-poc/reports/` 留本地数值报告。
- 不把模型输出当人工真值；四分类概率仅辅助证据；base/tuned 相似度不是个体声纹识别。
- 输入/输出中不写密钥、Token、Cookie、真实转写；模型包绝对路径不写入仓库文档。

## 已知限制（请先读）

- Phase 0 临时参考仅 3 条（来自 CC0 开放样本，非用户正式 10 条）；样本仅 10 狗/7 非狗、来源单一，不能用于估计真实场景准确率或设定阈值。
- `top_k=3` 在 3 条参考时等于 `mean`（top-1 等于 `max`）；只有在正式 10 条参考到位后 top-k 才与均值产生实质区别。
- 参考嵌入/片段嵌入定义为 Phase 0 约定，需评审后冻结；`BASE_EMBEDDING_ID` / `TUNED_EMBEDDING_ID` 为临时标识，选定后应写入策略版本。
- 纯余弦对其他动物（猫/鸟）也可能偏高；物种门控会把部分长嚎/唱歌狗声判成猫；四分类头未在此场景验证，输出不宜直接展示给标注员。
- CPU-only：未安装 CUDA torch，GPU 吞吐未测；当前实现一次性把整段波形载入内存，超长音频（>10 分钟）后续需分片流式。
- 模型包无 LICENSE；狗头/门控权重许可未明（仅在用户授权下用于内部 POC），对外再分发前需澄清；BEATs 代码为 MIT。
- 上游 README 写旧 dog-v1 十折，以 registry 活跃 `dog-v2-beats6-20261209` + manifest + SHA 为准；animal gate 配置版本与 checkpoint 内嵌版本不一致，加载器按 SHA 固定并显式记录。

## 入口文档

1. [音频 Phase 0 模型相似度实验](../../../docs/音频Phase0-模型相似度实验.md)（结果/局限/建议）
2. [音频标注 PRD v0.2](../../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.2/§4.3/§4.5/§4.7
3. [model_data/audio_model README](../../../model_data/audio_model/README.md) 与 [THIRD_PARTY_NOTICES](../../../model_data/audio_model/THIRD_PARTY_NOTICES.md)
4. [model_data/audio_samples README](../../../model_data/audio_samples/README.md)（CC0 样例与临时参考说明）
5. [vendor/beats README](vendor/README.md)
