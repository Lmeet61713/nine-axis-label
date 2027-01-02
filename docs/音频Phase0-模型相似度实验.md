# 音频 Phase 0：模型相似度实验（狗声 vs 非狗声筛选）

> 版本：v0.1（2027-01-02） · 状态：Phase 0 离线 POC 完成，待评审
> 关联：[音频标注 PRD v0.2](PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md)（§4.2/§4.3/§4.5/§4.7）、[audio_dog README](../services/inference/audio_dog/README.md)、[audio_model README](../model_data/audio_model/README.md)、[audio_samples README](../model_data/audio_samples/README.md)
> 说明：本文记录真实实验结果；临时参考集不是正式 10 条；不设正式阈值、不做微调、不做个体声纹识别。真实视频只作本地只读测试，未复制进仓库，本文不包含其文件名、路径、音频或转写。

## 一、摘要

1. **管线跑通**：新增独立 Python 包 `services/inference/audio_dog`（CLI + 50 项测试）与 CPU 虚拟环境（Python 3.13.15、torch 2.7.1+cpu）；模型资产按 SHA-256 校验后加载，10 项运行时资产全部匹配；与上游 `pet_voice` 原包在相同 16 kHz 输入上对拍 4 个案例，base/tuned/动物门控/物种门控/四分类**最大绝对误差均为 0.0**。
2. **嵌入与耗时**：base 与 tuned 均为 768 维但属不同空间（D01 上最大绝对差 0.7121）；真实视频 V2（170.24 s、113 窗）CPU 前向约 **16.7 s**（RTF≈0.098，约 6.8 窗/秒），V1（9.728 s、6 窗）约 **0.85 s**；模型加载约 2.2–2.3 s；CPU 吞吐满足 Phase 0/Phase 1 单机串行验证。
3. **临时参考集（3 条，非正式 10 条）**：14 条查询（7 狗 + 7 非狗）上，base/tuned 各聚合的 dog-vs-non-dog **ROC-AUC 均为 0.9592**；base 均值映射分：狗 0.874（0.776–0.929）、非狗 0.673（0.618–0.798）；tuned 均值映射分：狗 0.859、非狗 0.678。top-k=3 在 3 条参考时退化为 mean；max/centroid 略抬高两组分数。
4. **纯余弦不够**：映射分 ≥0.70 时，base 均值 7/7 狗命中，但 2/7 非狗也 ≥0.70（猫 0.798、鸟 0.715）；其余 5/7 非狗落在 0.40–0.70。**没有样本低于 0.40**，说明映射尺度被压缩，0.40/0.70 不能直接当正式阈值。
5. **门控有缺口**：7 条狗查询中，物种门控把 2 条“唱歌/长嚎”狗声判为猫（D08 猫 0.997、D09 猫 0.993），物种 dog≥0.5 只命中 5/7；非狗 7 条中物种 dog≥0.5 为 0/7（AUC=1.0）。动物门控 >0.65 命中 7/7 狗，但也命中 2/7 非狗（猫 1.000、鸟 0.944）。四分类输出与来源描述不一致（多条吠叫被判 growl），且无人工四分类真值，**不可当准确率或门控**。
6. **不是个体声纹**：同组（推断同狗/同场录音）5 对片段余弦 base 均值 0.887，不同狗 40 对均值 0.723，但不同狗最大值 0.896 高于同组最小值 0.822，分布重叠；不能用于“识别这只狗”。
7. **样本与许可风险**：首选 OpenBark 未取得音频（仓库只有 schema/数据卡，无音频/无 releases，HF 不可达）；改从 BigSoundBank 下载 17 段 CC0 OGG（10 狗 + 7 非狗，2,543,285 字节、141.74 s），许可证据与 SHA-256 已入库。上游模型包**没有 LICENSE**，狗头/门控权重许可未声明；BEATs 代码为 MIT；对外再分发前必须澄清。

## 二、范围、口径与约束

- 目标：狗声 vs 非狗声筛选的离线校准前验证（PRD Phase 0），**不是**犬只个体识别/声纹；模型输出只作候选筛选与预标注证据，不作人工真值。
- 固定 10 条正式参考音频仍缺；本实验用 3 条 CC0 开放样例组成**临时参考集**（D02/D04/D10），所有相关输出均标记 `is_official_reference_set=false`，**不得用于阈值校准或验收**。
- 不微调、不改模型包源文件、不训练；不设置正式业务阈值（0.40/0.70 仅为待校准初值）。模型包 `animal_gate`/`species_gate` 的 0.65/0.5 仅是参考阈值，输出未据此做自动发布/丢弃判定。
- 不接触数据库、不启动 HTTP 服务、不修改 `services/inference/main.py`；未运行任何 git 命令。
- 真实视频 `model_data/virce/` 只读；不复制视频/音频/转写进仓库，不输出逐字内容；本文只给时长、窗数、耗时与聚合数值。
- base 与 tuned 是不同 768 维空间：不得混用、不得跨空间比较；未把相似度称为“概率”。

## 三、运行环境与可复跑性

- OS：Windows；CPU：12 逻辑核；内存 15.7 GB；torch 默认线程数 6（本次实验未覆盖线程数）。
- 独立 venv：`runtime-data/audio-poc/venv`（不入库）；Python 3.13.15；`torch 2.7.1+cpu`、`torchaudio 2.7.1+cpu`、`numpy 2.6.0`、`soundfile 0.14.0`、`av 19.2.0`。
- **CPU-only**：本机虽有 RTX 3050 4GB，但为满足“先 CPU 跑通、不改全局环境”未安装 CUDA 版 torch，GPU 吞吐对比**未做**。
- 依赖与命令：[`services/inference/requirements-audio.txt`](../services/inference/requirements-audio.txt)、[`audio_dog README`](../services/inference/audio_dog/README.md)。
- 测试：`python -m unittest discover -s services\inference\audio_dog\tests -t services\inference -p "test_*.py" -v` → **50 passed（26.5 s）**，覆盖契约、解码/补零、评分、资产篡改检测、模型集成（维度/确定性/batch 不变性/torch.load 静态约束）与 CLI 端到端（JSON/JSONL/CSV、临时参考标记、重叠告警、错误码）。

## 四、模型资产、版本与校验

### 4.1 已入库最小资产（`model_data/audio_model/`，10 项运行时文件，536,499,630 字节）

| 角色 | 相对路径 | SHA-256 |
|---|---|---|
| 共享 BEATs checkpoint | `models/shared/beats/BEATs_iter3_plus_AS2M_finetuned_on_AS2M_cpt1.pt` | `7f9362028ac6e5c049e8dc314d87e90e4f82a15a8e472deb56af55d7f9b34d6a` |
| 活跃狗头 checkpoint | `models/heads/dog/dog-v2-beats6-20261209/classifier.pt` | `543299f7aeb027b1ef6c4a64bc07814ce1127677a54ea9dee37e5c33b1f5c797` |
| 活跃狗头 manifest | `models/heads/dog/dog-v2-beats6-20261209/manifest.json` | `83434bf95d303fadf06bfb139e0bd055800c537384f5746b6cabb370d490ce24` |
| species 门控 | `models/shared/species_gate/species_gate_head.pt` | `38482bb5fda7c5212c656e0920da9d97112381f9666190396523a03a34622274` |
| animal 门控 | `models/shared/animal_gate/animal_gate_head.pt` | `92a05745385e388e747433bc7aafc0bd5faf4ec6461fd7f5223c49b4abc585b4` |
| 配置/manifest | `config/{deployment,model_registry,species_gate,animal_gate,dog_bark4}.json` 与 `model_asset_manifest.json` | 见 `model_asset_manifest.json` / `verify_assets.json` |

- 来源：用户提供的本地只读模型包 `pet-voice-emotion-model`（zip `pet-voice-emotion-model-20270101.zip`，537,640,466 字节，SHA-256 `d2754d480405895057138b85f6831df7f5cb527285f7dcf0266b5f4a459592df`）；10 个运行时文件为原样复制，SHA-256 与上游一致。
- 未复制：猫头、旧 `dog-v1` 十折、语音回应 corpus、服务脚本、无关配置、模型 zip。`config/model_registry.json` 保留上游原样（仍列 cat/dog-v1），加载器只读取 `active.dog = dog-v2-beats6-20261209`。
- 活跃狗头：`tuned_linear`、单 checkpoint、`fold_count=1`、`tail_layers=6`；`signature.mode=full_last2`（上游训练标记）；可训练参数 42,533,500；无 LoRA。加载器按 manifest/registry/checkpoint 的 SHA-256 与 `tail_layers=6` 校验。
- **版本不一致（实测）**：`config/animal_gate.json` 的 `asset_version=animal-gate-v1-20261017`，而 `animal_gate_head.pt` 内嵌 `version=animal-incremental-candidate-20261102`；species gate checkpoint 未内嵌版本字符串（配置为 `species-gate-v2-20261021-new-cat-video`）。加载器不按版本字符串拒载，按 SHA-256 固定，并在输出 `model.gates.version_notes` 显式记录。后续审计/版本字段必须记录 SHA + checkpoint 内嵌版本，不能只看配置字符串。
- **上游 README 过时**：仍写狗头为 `dog-v1` 十折，与 registry/代码不一致；本实验以 registry 活跃版本 + manifest + 代码为准。
- **许可**：上游包内无 LICENSE；BEATs 代码为 MIT（`LICENSE-BEATs-MIT.txt`，来自 microsoft/unilm）；狗头/门控/配置的许可未声明，仅在用户授权下内部 POC 使用，详见 [`THIRD_PARTY_NOTICES.md`](../model_data/audio_model/THIRD_PARTY_NOTICES.md)。
- 加载安全：`torch.load(weights_only=False)` 仅用于已通过 SHA-256 校验的本地 BEATs 文件（`model.py::_load_beats_backbone`）；门控与狗头全部 `weights_only=True`；测试静态保证。

### 4.2 与上游包数值对拍

在相同 16 kHz 单声道 WAV（由样例解码得到）上，比较上游 `pet_voice`（`BeatsEncoder.encode` + `TunedLinear.encode` + `load_species_gate/load_animal_gate` + `TunedLinear.predict`）与 `audio_dog`（batch=全部窗口）：

| 案例 | 窗数 | base 最大差 | tuned 最大差 | animal/species/dog4 最大差 |
|---|---:|---:|---:|---:|
| D01（5.66 s，尾部对齐窗） | 3 | 0.0 | 0.0 | 0.0 |
| D06（9.38 s） | 6 | 0.0 | 0.0 | 0.0 |
| D07（1.29 s，补零窗） | 1 | 0.0 | 0.0 | 0.0 |
| D10（13.51 s） | 9 | 0.0 | 0.0 | 0.0 |

- 说明：`audio_dog` 一次前向共享前 6 层（base 用冻结后 6 层、tuned 用微调后 6 层），省去重复计算；算法等价性由上述对拍保证（max abs diff = 0.0，严格相等）。
- base 与 tuned 不同空间：D01 上两嵌入最大绝对差 0.7121、平均 0.1439。
- batch 不变性（batch=1/4/8 对比全部窗口，4 个案例）：base ≤1.10e-6、tuned ≤3.33e-5、概率 ≤2.86e-5；默认 batch=8，逐窗结果不随批合并改变（浮点级差异，不改变结论）。
- 同输入重复推理确定（≤1e-7）。

## 五、样例、临时参考集与许可

### 5.1 来源尝试：OpenBark 未取得音频（如实记录）

- 首选 `https://github.com/verdantbloom/openbark-dataset`：README/数据卡写明数据 CC0-1.0，但仓库只含 `schema/`、`tools/`、数据卡与许可文本，**没有任何音频文件，GitHub Releases 为 0**；数据卡称发布在 Hugging Face Datasets 并以 Zenodo DOI 发布。
- 本机 `huggingface.co` DNS 被解析到无关地址（162.125.18.133 / Facebook IPv6）导致超时；`hf-mirror.com` 查询 `author=verdantbloom`、`search=openbark` 均返回 `[]`；GitHub 该组织也无对应 HF 链接；Zenodo API 返回 500；archive.org 同样被 DNS 污染不可达。
- 结论：**未取得 OpenBark 音频**，未使用任何 OpenBark 文件，也未把其他数据伪装成 OpenBark。

### 5.2 实际采用：BigSoundBank（CC0-1.0）

- 来源 `https://bigsoundbank.com`（作者 Joseph Sardin 等）；许可页（`https://bigsoundbank.com/licenses.html`，2027-01-02 获取）明确写明 “Creative Commons CC0 1.0 Universal … Public Domain Dedication”；每个声音页标注 “License CC0 (public domain): Free and royalty-free”。
- 入库 17 个 OGG 原始文件（未修改），共 2,543,285 字节、解码总时长 141.74 秒；逐文件来源页 URL、下载 URL、作者、许可证据、实测解码参数与 SHA-256 见 [`model_data/audio_samples/samples.json`](../model_data/audio_samples/samples.json) 与 [README](../model_data/audio_samples/README.md)；许可文本见 `LICENSES/CC0-1.0.txt` 与 `LICENSES/BigSoundBank-CC0.txt`。
- 自愿署名：`Additional sounds: Joseph SARDIN - BigSoundBank.com`（个别作者已逐条记录）。未使用 ESC-50、DogSpeak 或任何非商业/许可不明数据。

### 5.3 样本构成

- **狗声 10 段**（OGG，48 kHz/44.1 kHz 单声道）：老年犬 3 段（D01–D03，同系列）、雪橇犬 2 段（D04–D05）、德国牧羊犬室内 1 段（D06）、小型犬低吼+吠 1 段（D07，1.29 s 补零）、狗“唱歌”/长嚎 2 段（D08 1.87 s、D09 2.30 s，同系列）、一只吠+另一只呜咽 1 段（D10）。
- **非狗声 7 段**：人声法语倒数（N01）、人声唱生日歌（N02）、号角（N03）、汽车引擎（N04）、雷声（N05）、猫叫（N06）、乌鸫鸣叫（N07）。
- **同狗/同组说明**：`old-dog-barking`（D01–D03）、`sled-dog`（D04–D05）、`singing-dog`（D08–D09）由来源页标题/系列、相同描述与作者**推断**，没有个体身份标注，**未经独立验证**。
- **临时参考集**：D02（老年犬 13.86 s）、D04（雪橇犬 18.55 s）、D10（吠+呜咽 13.51 s），共 3 条；查询集为其余 7 条狗声 + 7 条非狗声（14 条、64 窗；参考侧 24 窗）。**临时参考不是正式 10 条，不得用于校准/验收。**

## 六、方法

- 预处理：16 kHz 单声道；3.0 s 窗、1.5 s 步长；短于 3 s 右侧补零；长音频按步长切窗并追加尾部对齐窗（与上游 `window_waveform` 一致）。MP4 用 PyAV 解码（不依赖系统 ffmpeg），OGG/WAV 用 SoundFile；多声道按帧求均值；wav/flac/ogg 重采样用 torchaudio。
- **base 嵌入**：冻结共享 BEATs 全部 12 层 + 序列均值池化（`BeatsEncoder.encode`），768 维；动物门控与物种门控消费 base。
- **tuned 嵌入**：冻结前 6 层 + 微调后 6 层（`x.half().float()` 后过尾层）+ 序列均值池化（`TunedLinear.encode`），768 维；狗四分类消费 tuned（center/scale 归一化 → 线性 → softmax）。
- **片段/参考嵌入**：对每个片段的逐窗嵌入先 L2 归一化 → 窗间求均值 → 再 L2 归一化；参考音频用同一约定。
- **临时参考评分**：查询窗归一化后与每条参考嵌入求余弦 `s_i`；聚合 `mean`（默认基线）、`max`、`top_k`（最大 k 条均值，本实验 k=3）、`centroid`（与参考质心的余弦）；同时报告 raw cosine S 与映射分 `(S+1)/2`。空窗/非有限/零向量报错；cosine 截断在 [-1,1]（数值保护）。
- **Pairwise**：片段级余弦 = 两片段嵌入点积；窗口级 = 所有跨窗余弦的均值/最大值。base/tuned 分开报告。
- 4 分类与门控概率：逐窗输出后按窗求均值并 argmax；不做业务阈值判定。
- 批大小默认 8；耗时按阶段记录（解码、fbank、编码器准备、共享层、base 尾层、tuned 尾层、门控、狗头）；`realtime_factor = 文件总耗时 / 音频时长`。

## 七、实验结果

### 7.1 样例：门控与四分类（描述性，样本量 10 狗 + 7 非狗）

| ID | 类别 / 内容 | 时长 s | 窗 | animal | cat / dog / neg | 四分类 top1（均值概率） | 临时参考映射均值 base / tuned |
|---|---|---:|---:|---:|---|---|---|
| D01 | 狗 / 老年犬吠 | 5.66 | 3 | 0.991 | 0.000 / 0.995 / 0.004 | growl (0.974) | 0.907 / 0.883 |
| D02 | 狗 / 老年犬吠（**临时参考**） | 13.86 | 9 | 0.997 | 0.000 / 1.000 / 0.000 | growl (0.882) | 参考（不评分） |
| D03 | 狗 / 老年犬吠 | 7.32 | 4 | 0.999 | 0.000 / 1.000 / 0.000 | growl (0.753) | 0.929 / 0.908 |
| D04 | 狗 / 雪橇犬吠（**临时参考**） | 18.55 | 12 | 0.974 | 0.005 / 0.934 / 0.061 | bark (0.715) | 参考（不评分） |
| D05 | 狗 / 雪橇犬吠 | 4.38 | 2 | 0.999 | 0.272 / 0.720 / 0.009 | acute (0.800) | 0.897 / 0.860 |
| D06 | 狗 / 德牧室内吠 | 9.38 | 6 | 0.998 | 0.000 / 0.998 / 0.002 | growl (0.570) | 0.914 / 0.898 |
| D07 | 狗 / 小型犬低吼+吠 | 1.29 | 1 | 1.000 | 0.000 / 1.000 / 0.000 | growl (0.917) | 0.912 / 0.880 |
| D08 | 狗 / “唱歌”长嚎 | 1.87 | 1 | 0.997 | **0.997** / 0.003 / 0.001 | acute (0.730) | 0.783 / 0.794 |
| D09 | 狗 / “唱歌”长嚎 | 2.30 | 1 | 0.999 | **0.993** / 0.006 / 0.001 | growl (0.979) | 0.776 / 0.787 |
| D10 | 狗 / 吠+呜咽（**临时参考**） | 13.51 | 9 | 0.998 | 0.000 / 1.000 / 0.000 | bark (0.597) | 参考（不评分） |
| N01 | 非狗 / 人声法语倒数 | 12.20 | 8 | 0.042 | 0.000 / 0.000 / 1.000 | growl (0.548) | 0.625 / 0.645 |
| N02 | 非狗 / 人声唱歌 | 14.86 | 9 | 0.325 | 0.000 / 0.000 / 1.000 | acute (0.789) | 0.649 / 0.668 |
| N03 | 非狗 / 号角 | 18.22 | 12 | 0.250 | 0.000 / 0.000 / 1.000 | acute (0.963) | 0.648 / 0.646 |
| N04 | 非狗 / 汽车引擎 | 6.64 | 4 | 0.005 | 0.000 / 0.000 / 1.000 | growl (0.932) | 0.618 / 0.626 |
| N05 | 非狗 / 雷声 | 5.03 | 3 | 0.020 | 0.001 / 0.000 / 0.999 | acute (0.803) | 0.658 / 0.662 |
| N06 | 非狗 / 猫叫 | 3.05 | 2 | **1.000** | 0.998 / 0.001 / 0.001 | whine (0.917) | **0.798 / 0.798** |
| N07 | 非狗 / 鸟鸣 | 3.62 | 2 | 0.944 | 0.000 / 0.000 / 1.000 | acute (0.911) | 0.715 / 0.699 |

**门控摘要（仅查询集 7 狗 vs 7 非狗）：**

| 指标 | 狗均值（范围） | 非狗均值（范围） | dog-vs-non-dog AUC | 按模型包参考阈值 |
|---|---|---|---:|---|
| 动物门控 animal 概率 | 0.9974（0.9906–0.9995） | 0.3693（0.0048–0.9996） | 0.8571 | >0.65：狗 7/7；非狗 2/7（猫 1.000、鸟 0.944） |
| 物种门控 dog 概率 | 0.6743（0.0025–1.0000） | 0.0002（0.0000–0.0012） | 1.0000 | ≥0.5：狗 5/7（D08/D09 判猫）；非狗 0/7 |
| 物种门控 cat 概率 | 0.3231（0.0000–0.9969） | 0.1427（0.0000–0.9976） | 0.5510 | 物种 argmax：狗 5 dog / 2 cat；非狗 6 neg / 1 cat |

- **门控 AUC 高但阈值行为有缺口**：dog 概率 AUC=1.0 是因为非狗最大值 0.0012 仍低于狗最小值 0.0025；按 0.5 阈值，两条“唱歌/长嚎”狗声（D08/D09）被物种门控判为猫，狗召回只有 5/7（71.4%）。这说明“狗声筛选”不能只靠物种门控，也需要参考相似度/人工审核；同时不能把狗的长嚎/呜咽等非典型吠叫简单当负样本。
- **动物门控**会把猫、鸟等其它动物当“动物声”放行（符合其训练定义），因此“动物声”不等于“狗声”；目标“非狗声”包含其它动物时，必须叠加物种门控或相似度。
- **四分类仅描述性**：10 条狗声 top1 为 growl 6、bark 2、acute 2、whine 0；多条来源描述为吠叫的片段被判 growl（如 D01 0.974、D06 0.570），D10 的吠+呜咽仅 bark 0.597；无人工四分类真值，**不能计算准确率，也不应据此下“情绪”结论**；PRD 建议不向标注员展示模型预测，与此一致。

### 7.2 临时参考集相似度（3 条临时参考；非正式 10 条）

**分组统计（查询 = 7 狗 + 7 非狗；数值为“片段内各窗映射分均值”的组统计；raw 与 mapped 单调对应，AUC 相同）：**

| 空间 | 聚合 | 狗均值 | 非狗均值 | 狗范围 | 非狗范围 | AUC |
|---|---|---:|---:|---|---|---:|
| base | mean（默认） | 0.8740 | 0.6730 | 0.776–0.929 | 0.618–0.798 | 0.9592 |
| base | max | 0.8993 | 0.7003 | 0.787–0.979 | 0.638–0.840 | 0.9592 |
| base | top_k（k=3） | 0.8740 | 0.6730 | = mean | = mean | 0.9592 |
| base | centroid | 0.8972 | 0.6837 | 0.793–0.956 | 0.625–0.817 | 0.9592 |
| tuned | mean（默认） | 0.8588 | 0.6777 | 0.787–0.908 | 0.626–0.798 | 0.9592 |
| tuned | max | 0.8873 | 0.7022 | 0.811–0.969 | 0.655–0.820 | 0.9592 |
| tuned | top_k（k=3） | 0.8588 | 0.6777 | = mean | = mean | 0.9592 |
| tuned | centroid | 0.8865 | 0.6915 | 0.809–0.940 | 0.635–0.821 | 0.9592 |

- 换算 raw（`2×mapped−1`，均值）：base mean 狗 raw≈0.748、非狗≈0.346；tuned mean 狗≈0.718、非狗≈0.355。
- **样本内排序**：猫 N06（base 0.798）高于最低狗 D09（base 0.776；tuned 0.787）；鸟 N07（base 0.715，tuned 0.699）低于狗；AUC=0.9592 反映此交叠。不能把 AUC 当准确率。
- **聚合对比**：3 条参考时 `top_k=3` 恒等于 `mean`、`max` 即 top-1，只有 `centroid` 与 `mean`/`max` 有区别；本次 max/centroid 同时抬高狗与非狗，**没有证据表明它们优于均值**；正式 10 条到位后需重跑（建议同时看 top-3/top-5 与质心）。
- **base vs tuned**：AUC 相同；base 的狗/非狗均值差 0.201 略大于 tuned 的 0.181，且狗均值更高、非狗均值略低；本样本上 tuned 未显示优势，不能据此断言 tuned 更差/更好（n=7+7）。

**映射分带（按模型“片段均值映射分”；仅描述本次样本）：**

| 空间/聚合 | 狗 ≥0.70 | 狗 0.40–0.70 | 狗 <0.40 | 非狗 ≥0.70 | 非狗 0.40–0.70 | 非狗 <0.40 |
|---|---:|---:|---:|---:|---:|---:|
| base mean（默认） | 7/7 | 0 | 0 | 2/7（N06 0.798、N07 0.715） | 5/7 | 0 |
| tuned mean（默认） | 7/7 | 0 | 0 | 1/7（N06 0.798；N07 0.699） | 6/7 | 0 |
| base max | 7/7 | 0 | 0 | 2/7 | 5/7 | 0 |
| tuned max | 7/7 | 0 | 0 | 2/7 | 5/7 | 0 |
| base centroid | 7/7 | 0 | 0 | 2/7 | 5/7 | 0 |
| tuned centroid | 7/7 | 0 | 0 | 2/7 | 5/7 | 0 |

- **窗口级**（按每窗映射均值分）：base 狗 18/18 ≥0.70、非狗 4/40 ≥0.70（36/40 在 0.40–0.70）；tuned 狗 18/18 ≥0.70、非狗 3/40 ≥0.70（37/40 在 0.40–0.70）；**两组均无 <0.40 窗口**。
- 结论：在本次数据上，映射分整体偏高端；`<0.40` 丢弃带**没有命中任何样本**，若业务“0.40/0.70”实际想对应 raw cosine 0.40/0.70，需要先按 PRD A-01 明确尺度（raw 0.40 ↔ mapped 0.70）。**0.40/0.70 不能直接作为正式阈值，尤其不能把 mapped<0.40 当丢弃线。**
- 纯余弦会把猫（0.798）和鸟（0.715/0.699）拉到 ≥0.70 或灰区；它们分别被物种门控判为 cat（0.998）/neg（1.000），说明“物种门控 + 参考相似度”联合比纯余弦更对口（与 PRD §4.5 建议一致）。

### 7.3 Pairwise：同组 / 不同狗 / 非狗

| 类别 | 对数 | base 片段余弦 均值（中位，最小–最大） | tuned 片段余弦 均值（中位，最小–最大） |
|---|---:|---|---|
| 同组（推断同狗/同场） | 5 | 0.887（0.877，0.822–0.981） | 0.858（0.846，0.787–0.979） |
| 不同狗 | 40 | 0.723（0.786，0.497–0.896） | 0.709（0.735，0.527–0.842） |
| 狗 vs 非狗 | 70 | 0.354（0.309，0.180–0.686） | 0.369（0.353，0.193–0.648） |
| 非狗 vs 非狗 | 21 | 0.309（0.288，0.226–0.521） | 0.304（0.287，0.211–0.444） |

- 同组 5 对：D02–D03 0.981/0.979（老年犬同场）、D01–D02 0.900/0.873、D01–D03 0.877/0.846；D04–D05 0.853/0.787；D08–D09 0.822/0.803。
- **重叠**：不同狗最大值 base 0.896 / tuned 0.842，高于/接近同组最小值 0.822/0.787；**片段余弦无法可靠区分同狗与不同狗**，与“模型不是个体声纹”一致。
- **非狗中最接近狗**：猫 N06 对狗最大 base 0.686 / tuned 0.648；鸟 N07 0.512 / 0.460；其余 5 条非狗对狗最大仅 0.316–0.372（base）/0.360–0.416（tuned）。猫/鸟是纯余弦的主要混淆源。
- base 在狗/非狗区分上略优（狗-狗均值 0.723 vs 狗-非狗 0.354，差 0.369；tuned 0.709 vs 0.369，差 0.340）；同样是小样本描述。

### 7.4 真实视频（只读本地；V1/V2 匿名；不输出内容/转写）

**输入与窗口：**

| 匿名 ID | 容器/音频 | 容器时长 | 解码后音频时长 | 窗数 | 说明 |
|---|---|---:|---:|---:|---|
| V1 | MP4 / AAC 48 kHz 双声道 | 9.728 s | 9.728 s | 6 | 短片段；6 窗含 1 个尾部对齐窗 |
| V2 | MP4 / AAC 48 kHz 双声道 | 170.24 s | 170.24 s | 113 | 长片段；112 个常规起点 + 1 个尾部对齐窗 |

**耗时（CPU，6 线程，batch=8；含解码与模型分阶段）：**

| 指标 | V1 | V2 |
|---|---:|---:|
| 窗数 | 6 | 113 |
| 解码耗时（PyAV，CLI 单次） | 0.066 s | 0.216 s |
| 前向耗时（CLI 单次） | 0.875 s | 16.702 s |
| 前向重复基准（batch=8） | 中位 0.854 s（3 次：0.829–0.863） | 中位 16.707 s（2 次：16.686–16.728） |
| 文件总耗时（解码+前向+组装） | 0.941 s | 16.928 s |
| RTF（文件总耗时/音频时长） | 0.0968 | 0.0994 |
| 吞吐（重复基准） | ≈7.02 窗/秒 | ≈6.76 窗/秒 |
| batch 对比（V2） | — | batch 4：17.32 s；batch 8：16.71 s；batch 16：16.05 s（≈7.04 窗/秒） |

- 模型加载：基准进程 2.238 s；CLI 单次 2.21–2.32 s；模型常驻后逐文件复用。
- `analyze V1+V2` 一次调用墙钟 22.36 s（含加载 2.26 s、119 窗、JSON/CSV 输出）；`score-refs V1+V2`（3 条临时参考 + 2 个查询 = 143 窗）墙钟 26.71 s（加载 2.32 s）。
- V2 分阶段（CLI 单次）：fbank 0.129 s、编码器准备 0.898 s、共享前 6 层 5.176 s、base 后 6 层 5.230 s、tuned 后 6 层 5.250 s、门控 0.015 s、狗头 0.003 s。主要成本在 12 层 Transformer 的共享+base+tuned 路径（tuned 仅多 6 层，base/tuned 嵌入共享前 6 层）。

**模型聚合输出（描述性，无真值，不计算准确率）：**

| 指标 | V1 | V2 |
|---|---:|---:|
| animal 概率均值（最小） | 0.9636（0.8797） | 0.5654（0.0290） |
| species cat / dog / neg 均值 | 0.0030 / 0.9898 / 0.0072 | 0.1522 / 0.1540 / 0.6938 |
| species 均值 argmax | dog | neg |
| 逐窗 species argmax 计数（cat/dog/neg） | 0 / 6 / 0 | 13 / 15 / 85 |
| 动物门控 >0.65 窗口 | 6/6（100%） | 44/113（38.9%） |
| species dog ≥0.5 窗口 | 6/6（100%） | 14/113（12.4%） |
| 四分类均值（bark/growl/whine/acute） | 0.2474 / 0.5026 / 0.0515 / 0.1985 | 0.0324 / 0.2975 / 0.4102 / 0.2598 |
| 四分类均值 argmax | growl | whine |

- 解读边界：V1 的模型门控整体偏“狗/动物”，V2 呈 neg 为主、混杂少量 dog/cat 的组合；**没有人工真值/内容核对，不能据此断言视频中实际是否有狗或狗声占比**；V2 四分类是在全部窗口上强制 softmax，均值 argmax=whine 并不代表狗声；不能把“四分类概率”当作候选筛选依据。
- V2 被物种门控判为 cat 的窗口有 13 个、dog 15 个、neg 85 个；提示长视频中可能存在猫声/其它动物/人声/噪声混合，需超管人工审核。

**真实视频对临时参考集的相似度（3 条临时参考，非正式）：**

| 指标 | V1 base | V1 tuned | V2 base | V2 tuned |
|---|---:|---:|---:|---:|
| 映射均值（raw 均值） | 0.8051（0.6102） | 0.7932（0.5864） | 0.6844（0.3688） | 0.6824（0.3647） |
| 映射 max 均值（raw） | 0.8196（0.6392） | 0.8124（0.6248） | 0.7086（0.4171） | 0.7018（0.4036） |
| 映射 centroid 均值（raw） | 0.8241（0.6481） | 0.8159（0.6317） | 0.6959（0.3918） | 0.6965（0.3929） |
| 逐窗映射均值范围 | 0.7326–0.8671 | 0.7143–0.8577 | 0.5839–0.8115 | 0.5956–0.8093 |
| ≥0.70 窗口 | 6/6 | 6/6 | 33/113（29.2%） | 29/113（25.7%） |
| 0.40–0.70 窗口 | 0/6 | 0/6 | 80/113（70.8%） | 84/113（74.3%） |
| <0.40 窗口 | 0 | 0 | 0 | 0 |

- V1 的 6 个窗口映射分均 ≥0.70；V2 约 26–29% 窗口 ≥0.70、其余在灰区、无 <0.40；这与“映射分高端压缩、0.40 丢弃带不触发”的样例观察一致。
- 以上仅说明在 3 条临时参考下的分数分布；**不是阈值校准结果**，也不代表正式参考集上的表现。

### 7.5 其他核验

- 资产：`verify-assets` 通过；运行时文件 10/10 SHA-256 与大小匹配；`dog-v2-beats6-20261209` 的 manifest/registry/checkpoint 交叉一致；`animal_gate` 版本差异已记录。
- 上游对拍：见 §4.2（全部 0.0）。
- 测试：50 passed / 26.5 s（`runtime-data/audio-poc/reports/unittest_run2.log`）。

## 八、局限与风险

1. **样本量很小且非随机**：10 狗 + 7 非狗、单一来源（BigSoundBank）、作者/场地/设备/犬种未知，非目标场景录音；无法估计真实线上误报率/漏检率，不能用于设定 0.40/0.70 或验收。
2. **临时参考集不是正式 10 条**：仅 3 条且来自同一开放样本池；D02 与 D01/D03、D04 与 D05 同组（推断），查询中的狗声与参考存在同场/同狗相关性，相似度数值偏乐观；正式参考到位后必须整体替换并重跑。
3. **同狗分组未验证**：`same_group` 仅由来源页系列/描述推断；同组 5 对中 D02–D03 达 0.981，说明同一会话/同录音相似度很高；不同狗最大 0.896 与同组最小 0.822 重叠，**不能用于个体识别**，也不能用相似度阈值替代“狗 vs 非狗”判断。
4. **纯余弦的“非狗”误收**：猫 0.798、鸟 0.715/0.699 进入 ≥0.70/灰区；若“非狗”包含其它动物，纯余弦必须与物种/动物门控或人工审核组合；不能把猫/鸟当普通非动物负样本。
5. **物种门控会把部分狗声判成猫**：两条“唱歌/长嚎”狗声（D08/D09）cat≈0.997/0.993、dog≈0.003/0.006；按 0.5 阈值会漏掉 2/7 狗查询。正式参考/校准集需包含长嚎、呜咽、低吼、远场、短促等多样狗声，不能只收集典型吠叫。
6. **四分类未验证**：无人工四分类真值；本次多条吠叫被判 growl、V2 上四分类均值 argmax=whine；不能当门控或准确率，也不应展示给标注员（与 PRD 建议一致）。
7. **映射分尺度压缩**：本次所有查询/真实视频窗口映射分均 ≥0.58（样例查询非狗最低 0.618；真实 V2 最低 0.584）；`<0.40` 带无命中。0.40/0.70 的尺度（raw vs mapped）须先定（PRD A-01）；直接用 mapped 0.40 做丢弃线目前不可行。
8. **base/tuned 选择未定**：两空间不可混用；本样本 AUC 相同、base 均值差略大，tuned 未显示优势；需在更大独立评测集上比较后再冻结 `embedding_extractor_id`。目前两个 ID 是临时标识。
9. **模型许可不明**：上游包无 LICENSE；BEATs 代码 MIT；狗头/门控/配置权重许可未声明；仅在用户授权下内部 POC 使用。对外再分发/商用前须由模型提供方确认授权；`SOURCE_PACKAGE_README.md` 仍是旧 dog-v1 描述，不可作权威。
10. **版本字符串不一致**：animal gate 配置版本与 checkpoint 内嵌版本不同、species gate checkpoint 无版本；本实现按 SHA 固定并记录到输出；后续审计/策略版本应保存真实 SHA + checkpoint 版本，不能只记录配置版本字符串。
11. **工程边界**：CPU-only（GPU 未测）；12 逻辑核/6 线程、本机同时运行其它服务，耗时非严格基准；整段波形一次载入内存（170 s 约 10.9 MB float32，约 2.7M 样本；>10 分钟需分片流式）；batch 1/4/8 有 1e-5 级浮点差；未测并发/多进程/长时稳定性；未接入主服务/DB/HTTP。
12. **真实视频无真值**：仅 2 段、只读；模型输出不能证明视频内容；V2 较长且可能混合多种声音；本文不输出其音频/转写/文件名。
13. **OpenBark 缺失**：首选数据源未发布音频；改用 BigSoundBank CC0；若后续 OpenBark 发布，可补充更多狗声/犬只分组样本，但仍需独立评测集，不能用参考集或同源片段证明效果。

## 九、建议（Phase 0 后续）

1. **先冻结参考集口径**：由用户提供正式 10 条参考音频（含来源/时长/SHA-256），明确参考嵌入/聚合方式（本实验用“逐窗归一化→均值→归一化”和 mean 基线，需评审确认）；用 `--reference-set-status official` 重跑全部样例与真实视频。
2. **建立独立带真值评测集**：按源视频/会话/犬只分组隔离参考与测试；覆盖人声、音乐/电视、汽车/机械、雷雨、猫/鸟等其它动物、环境噪声、多宠重叠、远场/短促/长嚎/呜咽等；按设备/日期/发声类型分层；对每个窗口与候选区间人工标注“狗声/非狗声”，再评估 precision/recall/FPR/PR-AUC/复核量。当前 17 段只够验证管线与暴露风险，不够校准。
3. **阈值与融合**：在所有候选先人工审核的前提下，先固定 A-01 的尺度（raw vs mapped）；不要采用 mapped<0.40 丢弃（本次无命中）；把“物种/动物门控 + 参考相似度 + 人工灰区审核”作为组合策略评估；猫/鸟与长嚎狗声分别作为硬负例/硬正例；参考分与门控概率并列保存，不混称概率。
4. **嵌入空间选择**：在更大的独立评测集上比较 base 与 tuned（同一参考口径）；本 POC 两者 AUC 相同、base 均值差略大，暂不能定论；选定后冻结 `embedding_extractor_id` 并写入策略/审计；禁止混用两个空间。
5. **聚合方式**：正式 10 条参考到位后再比较 mean/max/top-k/质心；当前 3 条参考使 top_k=mean、max=top1，无法评估真实 top-k；建议至少评估 top-3、top-5 与质心，默认仍保留 mean 基线；任何聚合/参考/模型变更都升 policy/ref 版本并重新校准。
6. **工程落地**：以 `services/inference/audio_dog` 为 Phase 0/Phase 1 起点，后续另起独立音频推理服务/入口（不并入 FastAPI 8001 切片服务，不接数据库）；CPU 约 6.8–7 窗/秒，170 s 视频前向 ~16.7 s（约 10× 实时），Phase 1 单机串行可用；GPU 吞吐对比可另行安排（本次未做）；长音频分片/流式、内存上限、并发与超时需在 Phase 1 实测。
7. **版本与审计**：输出/落库记录 `registry_version`、真实 SHA-256、`embedding_extractor_id`、`preprocessing_contract`、`reference_set_version`、`policy_version`；记录 animal gate 配置/权重版本不一致；保留逐窗证据（embedding/概率）或可复跑引用；模型/参考/阈值/聚合任一变化触发重新校准。
8. **四分类**：仅作为辅助证据/预标注候选，不参与门控、不作为真值；在独立人工四分类标注数据上重新评估其标签映射（growl/bark/whine/acute 与来源描述不一致的问题）；在此之前不向标注员展示。
9. **许可与合规**：与模型提供方确认狗头/门控/配置权重许可与再分发条款；保留 BEATs MIT 声明；样例保持 CC0 证据与署名；不要把真实视频/音频/转写入库；正式数据接入时沿用受管路径/权限/审计边界。
10. **OpenBark**：待其发布音频后可作为 CC0 扩展样本来源（尤其同狗/不同狗分组），但需检查实际发布许可与质量，且不得用参考集/同源片段证明效果。

## 十、复现与产物

### 10.1 复跑命令（仓库根，PowerShell）

```powershell
$env:PYTHONPATH = "services\inference"
$env:PYTHONIOENCODING = "utf-8"
$py = "runtime-data\audio-poc\venv\Scripts\python.exe"

# 0) 环境（已建；按需重装）
# E:\miniconda3\python.exe -m venv runtime-data\audio-poc\venv
# & $py -m pip install -r services\inference\requirements-audio.txt

# 1) 模型校验
& $py -m audio_dog verify-assets --out runtime-data\audio-poc\reports\verify_assets.json

# 2) 样例分析（17 段 / 88 窗）
& $py -m audio_dog analyze model_data\audio_samples --out runtime-data\audio-poc\reports\samples_analyze.json --csv runtime-data\audio-poc\reports\samples_analyze.csv --batch-size 8

# 3) Pairwise（17 段 / 136 对）
& $py -m audio_dog pairwise model_data\audio_samples --out runtime-data\audio-poc\reports\samples_pairwise.json --csv runtime-data\audio-poc\reports\samples_pairwise.csv --batch-size 8

# 4) 临时参考评分：查询 = D01/D03/D05/D06/D07/D08/D09 + N01..N07；参考 = D02/D04/D10
& $py -m audio_dog score-refs <7 条狗查询 + 7 条非狗查询的 ogg 路径> --references model_data\audio_samples\dog\old-dog-barking-2-s2353.ogg model_data\audio_samples\dog\barking-dog-2-s2954.ogg model_data\audio_samples\dog\dogs-barking-and-crying-1-s1544.ogg --top-k 3 --reference-set-status temporary --reference-set-label "temporary 3-clip CC0 reference set (D02/D04/D10); NOT the official 10-clip set" --out runtime-data\audio-poc\reports\samples_ref_scores.json --csv runtime-data\audio-poc\reports\samples_ref_scores.csv --batch-size 8

# 5) 真实视频（只读输入；--no-embeddings 仅减小本地报告；路径按本机实际）
& $py -m audio_dog analyze model_data\virce\<V1>.mp4 model_data\virce\<V2>.mp4 --out runtime-data\audio-poc\reports\real_videos_analyze.json --csv runtime-data\audio-poc\reports\real_videos_analyze.csv --no-embeddings --batch-size 8
& $py -m audio_dog score-refs model_data\virce\<V1>.mp4 model_data\virce\<V2>.mp4 --references <D02,D04,D10 路径> --top-k 3 --reference-set-status temporary --out runtime-data\audio-poc\reports\real_videos_ref_scores.json --csv runtime-data\audio-poc\reports\real_videos_ref_scores.csv --batch-size 8

# 6) 测试（50 项）
& $py -m unittest discover -s services\inference\audio_dog\tests -t services\inference -p "test_*.py" -v
```

### 10.2 仓库内交付物

| 路径 | 内容 |
|---|---|
| `services/inference/audio_dog/` | 9 个模块（contracts/audio_io/assets/heads/model/scoring/cli/__init__/__main__）、6 个测试文件（50 项）、2 个 README、vendored BEATs 源码 + LICENSE；约 0.25 MB（不含权重） |
| `services/inference/requirements-audio.txt` | 固定版本 CPU 依赖（torch 2.7.1+cpu 等） |
| `model_data/audio_model/` | 10 项运行时资产（536,499,630 字节）+ `model_asset_manifest.json` + README + THIRD_PARTY_NOTICES + 上游 README 副本 + BEATs MIT 文本（权重由 lead 走 Git LFS） |
| `model_data/audio_samples/` | 10 狗 + 7 非狗 CC0 OGG（2,543,285 字节）+ `samples.json` + README + LICENSES（CC0 法律文本与来源证据） |
| `docs/音频Phase0-模型相似度实验.md` | 本文 |

### 10.3 本地实验产物（`runtime-data/audio-poc/`，不入库）

- `reports/verify_assets.json`：10 项资产校验结果。
- `reports/equivalence/equivalence_report.json`、`batch_invariance.json`、`original_*.npz`、`ours_*.npz`：上游对拍与 batch 核验。
- `reports/samples_analyze.json`（4.58 MB，含逐窗嵌入）、`samples_analyze.csv`（88 行）。
- `reports/samples_pairwise.json`（136 对 + 矩阵）、`samples_pairwise.csv`。
- `reports/samples_ref_scores.json` / `.csv`（14 查询 × 2 空间 × 逐窗 raw/mapped + 汇总）。
- `reports/real_videos_analyze.json` / `.csv`（V1/V2 逐窗概率与耗时，`--no-embeddings`）。
- `reports/real_videos_ref_scores.json` / `.csv`（V1/V2 对 3 条临时参考的逐窗 raw/mapped 与汇总）。
- `reports/real_video_probe.json`、`real_video_benchmark.json` / `.log`、`real_video_experiment_runs.json`。
- `reports/experiment_summary.json`：机器可读汇总（本文全部数字来源）；`unittest_run1.log`（首轮 3 个测试期望笔误）、`unittest_run2.log`（50 passed）。
- `venv/`、`sources/`（OpenBark 仓库快照、BigSoundBank 页面与下载缓存）、`equiv/`、辅助脚本（`run_*_experiments.py`、`benchmark_real.py`、`analyze_results.py`、`equiv_*.py` 等）。

## 十一、未完成 / 阻塞事项

- **正式 10 条参考音频缺失**：本实验仅 3 条临时参考；正式参考到位后必须替换并重跑（本文任何阈值结论均不成立）。
- **OpenBark 音频不可得**：仓库无音频、无 releases；HF 不可达/未找到；已用 BigSoundBank CC0 替代并记录。
- **无人工真值评测集**：未评估准确率/召回/FPR/PR-AUC/复核量；未做分层采样；未做候选区间合并/边界实验（PRD §4.4 后续）。
- **GPU 吞吐对比（Phase 0 时未做）**：后续已在独立 CUDA venv 补测，见本文第十三节；Phase 0 原始实验仍为 CPU 结果。
- **模型许可未解决**：上游包无 LICENSE；狗头/门控权重再分发条款需确认。
- **四分类未验证**：无人工四分类标注；不建议用于预标注展示。
- **未接入主链路**：未新增音频表/API/页面、未改 `services/inference/main.py`、未改运行中服务/端口；符合 Phase 0 边界。
- **未运行 git**：文件变更留给 lead 审核/提交与 LFS 配置。

## 十二、版本记录

| 版本 | 日期 | 说明 |
|---|---|---|
| v0.1 | 2027-01-02 | 首版 Phase 0 报告：模型资产校验/对拍、CC0 样例与临时参考、门控/四分类/base+tuned 相似度、pairwise、真实视频耗时与聚合、局限与建议。 |

## 十三、后续 GPU 验证（2027-01-02 音频候选工作台阶段补测）

> 本节是 Phase 0 报告之后的补充，不改变 Phase 0 的模型数值对拍/临时参考结论；原“GPU 吞吐对比未做”已被本节取代。

- **环境**：独立 `runtime-data/audio-gpu/venv`（Python 3.13.15、`torch 2.7.1+cu128`、`torchaudio 2.7.1+cu128`、numpy 2.6.0、soundfile 0.14.0、av 19.2.0）；RTX 3050 Laptop GPU 4GB、驱动 610.91；`torch.cuda.is_available()=True`。CPU 对照仍为 `runtime-data/audio-poc/venv`（Phase 0 CPU 环境）。
- **输入与规则**：两段本地真实视频（9.728s/6 窗、170.24s/113 窗；不入库、不在本文写文件名）；`audio_dog segment`，base+tuned 分别计算，3 条临时 CC0 参考，3s 窗/1.5s 步长，batch 8；默认低/高阈值 0.40/0.70，最短/最长区间 3000/30000ms；embedding-only（不使用门控/四分类输出）；冷缓存。
- **结果**：2 个文件 → 4 个 source+space 条目、**31 个候选区间**（9.728s 视频 base/tuned 各 1；170.24s 视频 base 14、tuned 15）；整次 CLI 墙钟 **9.52–11.15s**（含模型加载约 2.68s、解码、参考嵌入、缓存写入与切分；较小值来自重复冷缓存测试）；170.24s 视频 113 窗前向约 **2.02s**（约 55.9 窗/秒），相较 Phase 0 CPU 的 16.70s（约 6.8 窗/秒）约 **8 倍**。
- **显存/利用率**：`nvidia-smi` 约 100ms 轮询观测，GPU 显存使用峰值 **789 MiB / 4096 MiB**，利用率峰值约 **91%**；仅本机单任务 POC，未测试并发实例、与视频 NVENC/其他推理共用 GPU 或更长视频。
- **缓存复用**：同源/同空间/同设备/同参考与运行参数下，修改阈值后再次分析命中 4/4 逐窗缓存，不加载模型（`model_loaded=false`），CPU 对照仅约 0.6–0.9s；GPU 环境下的 Node 任务也显示 `scoreCache={hits:4,misses:0}`。说明改阈值主要复用分数而非重复前向。
- **边界与后果**：4GB 显卡单任务约 0.77GB 显存，看似有余量，但模型加载/潜在并发/NVENC/其他推理会竞争，不宜据此承诺多并发生产吞吐；API 仍是单机内存串行队列、无 GPU 调度、无租约。正式 10 条参考与阈值校准仍缺；默认 0.40/0.70 不能视为准确率或自动发布阈值。

## 十四、版本记录（续）

| 版本 | 日期 | 说明 |
|---|---|---|
| v1.1 | 2027-01-02 | 追加 GPU 实测：两段真实视频冷缓存墙钟、170s 前向约 2.02s、显存峰值 789 MiB/4096 MiB、缓存复用；Phase 0 原始 50 项测试与数值结论保持不变，后续 `audio_dog segment` 总共 145 项测试通过。 |
