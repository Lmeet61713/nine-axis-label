# audio_samples — 音频 Phase 0 CC0 小样例集

> 状态：2027-01-02 新增。仅用于 Phase 0 管线验证与示意性相似度实验；**不是**正式评测集，也**不含**正式 10 条参考音频。
> 关联：[音频 Phase 0 模型相似度实验](../../docs/音频Phase0-模型相似度实验.md)、[音频标注 PRD v0.2](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md)

## 当前内容

- `dog/`：10 段 CC0 狗声 OGG（犬吠、低吼+吠、长嚎/唱歌、吠+呜咽；含 3 组同源录音推断的同狗/同场录音）。
- `non_dog/`：7 段 CC0 非狗声 OGG（人声、人声歌唱、号角、汽车引擎、雷声、猫叫、鸟鸣）。
- `samples.json`：逐文件机器可读清单（来源页 URL、下载 URL、作者、许可、实测解码时长/采样率/声道、字节数、SHA-256、`same_group`、`temporary_reference`）。
- `LICENSES/CC0-1.0.txt`：CC0 1.0 法律文本（标准文本）；`LICENSES/BigSoundBank-CC0.txt`：来源许可证据与署名。

## 来源尝试与替代说明（如实记录）

1. **首选 OpenBark（`https://github.com/verdantbloom/openbark-dataset`）未取得音频**：该仓库 README 与数据卡写明数据为 CC0-1.0，但仓库仅含 schema、数据卡草稿与校验工具，**不含任何音频文件、GitHub Releases 为 0**；数据卡称发布在 Hugging Face Datasets（并以 Zenodo DOI 发布），但本机 `huggingface.co` DNS 被解析到无关地址、连接超时，`hf-mirror.com` 查询 `verdantbloom`/`openbark` 返回空；Zenodo 检索失败、archive.org 亦被 DNS 污染不可达。因此未使用 OpenBark 音频，也未将任何数据伪装为 OpenBark。
2. **实际采用 BigSoundBank**（`https://bigsoundbank.com`，作者 Joseph Sardin 等）：许可页明确写明 CC0 1.0 Universal / Public Domain Dedication，每个声音页标注 “License CC0 (public domain): Free and royalty-free”。选择原因：许可清晰、可直接下载、含同系列狗声与非狗负样本。
3. 未使用 ESC-50、DogSpeak 或其他非商业/许可不明数据。

## 样本清单（10 狗 + 7 非狗；OGG 原始下载，共 2,543,285 字节、解码总时长 141.74 秒）

| ID | 文件 | 作者 | 解码时长 | 内容 | 同源组（推断） |
|---|---|---|---:|---|---|
| D01 | `dog/old-dog-barking-1-s2352.ogg` | Joseph Sardin | 5.657 s | 老年犬吠叫 | `old-dog-barking` |
| D02 | `dog/old-dog-barking-2-s2353.ogg` | Joseph Sardin | 13.864 s | 老年犬吠叫（砂石路） | `old-dog-barking`（临时参考） |
| D03 | `dog/old-dog-barking-3-s2354.ogg` | Joseph Sardin | 7.321 s | 老年犬吠叫 | `old-dog-barking` |
| D04 | `dog/barking-dog-2-s2954.ogg` | Joseph Sardin | 18.545 s | 雪橇犬吠叫 | `sled-dog`（临时参考） |
| D05 | `dog/barking-dog-3-s2955.ogg` | Joseph Sardin | 4.376 s | 雪橇犬吠叫 | `sled-dog` |
| D06 | `dog/barking-dog-inside-s0112.ogg` | Joseph Sardin | 9.378 s | 德国牧羊犬室内吠叫 | `shepherd-indoor` |
| D07 | `dog/barking-of-a-spitz-s0682.ogg` | Joseph Sardin | 1.294 s | 小型犬低吼+吠叫 | `spitz` |
| D08 | `dog/dog-singing-1-s2450.ogg` | Joseph Sardin | 1.872 s | 狗长嚎/“唱歌” | `singing-dog` |
| D09 | `dog/dog-singing-2-s2451.ogg` | Joseph Sardin | 2.300 s | 狗长嚎/“唱歌” | `singing-dog` |
| D10 | `dog/dogs-barking-and-crying-1-s1544.ogg` | Joseph Sardin | 13.515 s | 一只狗吠叫、另一只呜咽 | `bark-cry-1544`（临时参考） |
| N01 | `non_dog/countdown-talkie-in-french-s1143.ogg` | Joseph Sardin | 12.205 s | 人声（法语倒数，对讲机） | `human-speech` |
| N02 | `non_dog/happy-birthday-s2194.ogg` | Joseph Sardin | 14.856 s | 人声歌唱 + 音乐 | `human-voice-music` |
| N03 | `non_dog/bugle-awake-morning-call-s3263.ogg` | Joseph Sardin | 18.216 s | 号角乐器 | `instrument` |
| N04 | `non_dog/car-engine-2-s0291.ogg` | DenisChardonnet | 6.635 s | 汽车引擎 | `vehicle` |
| N05 | `non_dog/thunder-2-s3113.ogg` | Joseph SARDIN & Axeline T. | 5.030 s | 雷声 | `weather` |
| N06 | `non_dog/meow-cat-1-s1889.ogg` | Joseph Sardin | 3.055 s | 猫叫 | `cat` |
| N07 | `non_dog/common-blackbird-30-s3503.ogg` | Le tiroir du fond | 3.620 s | 乌鸫鸣叫 | `bird` |

来源页 URL、下载 URL、说明与逐文件 SHA-256 见 `samples.json`。页面标注的时长经过四舍五入（例如 2 s/3 s），本表使用 PyAV 实测解码时长。

## 临时参考集（非正式 10 条）

- 正式 10 条参考音频尚未由用户提供。Phase 0 实验临时选用 `D02`、`D04`、`D10` 三段组成 **3 条临时参考集**（`samples.json` 中 `temporary_reference=true`），仅用于跑通 raw cosine 与 `(S+1)/2` 映射、均值/max/top-k 计算。
- 临时参考集来自同一开放样本池，不是用户审核过的典型狗声，**不得**作为阈值校准或验收依据；正式参考到位后必须整体替换并重新校准。
- 实验中把这 3 条参考从“测试集”中排除；但其中 D02/D04 分别与 D01/D03、D05 同源组，可用来观察“同狗/同录音相似度偏高”的现象；未见个体身份标注，**同组仅为源页面标题/系列与描述推断，未独立验证**。

## 许可与署名

- 许可：CC0 1.0 Universal（公有领域贡献）。来源页与许可页证据见 `LICENSES/BigSoundBank-CC0.txt`；法律文本见 `LICENSES/CC0-1.0.txt`。
- 自愿署名：`Additional sounds: Joseph SARDIN - BigSoundBank.com`（个别作者已在清单中逐条记录）。BigSoundBank 表示署名非强制但欢迎。
- 这些文件是 BigSoundBank 原始 OGG 文件的原样副本，未修改内容；仅重命名目录并保留原始 slug 文件名。

## 使用与边界

- 只作为本地/仓库内 POC 输入：`services/inference/audio_dog` CLI 的 `analyze` / `pairwise` / `score-refs` 可直接读取 `model_data/audio_samples`。
- 样本量很小（狗 10 / 非狗 7），且来源单一（BigSoundBank 一人录音为主）、设备/场景/犬种未知，不能用于估计真实视频上的准确率、误报率或设定 0.40/0.70 阈值。
- 不包含真实视频或其音频/转写；真实视频只作本地耗时与聚合测试（见实验文档）。
