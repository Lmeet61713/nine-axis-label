# audio_model — 音频 Phase 0 狗声推理最小模型资产

> 状态：2027-01-02 新增。仅复制狗声筛选/嵌入所需的最小资产；**不是**完整模型包。
> 关联：[音频 Phase 0 模型相似度实验](../../docs/音频Phase0-模型相似度实验.md)、[音频标注 PRD v0.2](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.2/§4.3/§4.7

## 当前内容

- `models/shared/beats/BEATs_iter3_plus_AS2M_finetuned_on_AS2M_cpt1.pt`：共享冻结 BEATs 特征提取器（346.32 MiB，`7f936202…b34d6a`）。
- `models/heads/dog/dog-v2-beats6-20261209/classifier.pt`：**当前 registry 活跃狗头**（`tuned_linear`，单 checkpoint，162.29 MiB，`543299f7…f5c797`；前 6 层冻结 BEATs + 微调后 6 层，`TunedLinear.encode` 输出 768 维调优 embedding）。
- `models/heads/dog/dog-v2-beats6-20261209/manifest.json`：活跃狗头 manifest（`83434bf9…d490ce24`）。
- `models/shared/species_gate/species_gate_head.pt`：猫/狗/neg 物种门控（1.52 MiB）。
- `models/shared/animal_gate/animal_gate_head.pt`：动物声/非动物声预门控（1.52 MiB）。
- `config/deployment.json`、`config/model_registry.json`、`config/species_gate.json`、`config/animal_gate.json`、`config/dog_bark4.json`：上游原样配置。
- `model_asset_manifest.json`：本目录运行时资产的 SHA-256/字节数/角色清单，`services/inference/audio_dog` 加载前逐项校验。
- `SOURCE_PACKAGE_README.md`：上游模型包 README 原样副本（含过时的 dog-v1 描述，仅作来源留存，不作为本资产集口径）。
- `LICENSE-BEATs-MIT.txt`：Microsoft unilm（BEATs 代码）MIT 许可文本。
- 许可/来源/风险说明：`THIRD_PARTY_NOTICES.md`。

## 未复制内容（有意排除）

- 猫头 `cat-v1`、旧 `dog-v1` 十折、猫语料/语音回应 corpus、随机语料、`serve_model.py`/`serve_voice.py`、管理脚本及其他无关配置；模型 zip 未复制。
- `config/model_registry.json` 为上游原样文件，仍保留 `cat` 与 `dog-v1` 条目；本仓库仅 vendored 活跃狗头 `dog-v2-beats6-20261209`。加载器读取 `active.dog` 后只校验/加载该狗头，不要求 `cat`/`dog-v1` 文件存在；不要把该 registry 直接交给上游完整服务启动。
- 上游 README 仍写 “狗四分类头：10 折线性头，当前版本 dog-v1”，与 registry 和代码不一致；**以 `model_registry.json` 的 `active.dog = dog-v2-beats6-20261209` 与 manifest 为准**。

## 运行时资产清单（由 `model_asset_manifest.json` 固定）

| 角色 | 相对路径 | 字节数 | SHA-256 |
|---|---|---:|---|
| deployment_config | `config/deployment.json` | 1,336 | `44b344c4a9e5045c76dd41efc38a007f3512b344d7585450d7e3b8ad445fc1b8` |
| model_registry | `config/model_registry.json` | 736 | `b732cdc76bebdf18e989ba9ba596ac44f546ff7770ff761af1275ac721145d53` |
| species_gate_config | `config/species_gate.json` | 1,446 | `0b98adf7bdbf5ae1041eb18f8910176f38557668ebe641e97035175135e31773` |
| animal_gate_config | `config/animal_gate.json` | 790 | `f55aa30bd65e6d4d387708da93c72207c0dd9d1d803a5097e89ca7dd3348c79c` |
| dog_label_config | `config/dog_bark4.json` | 1,023 | `d49f9a53ea029df40c4a2dd9c8638503ed5c6241de14aba76d64f706e6f32ebf` |
| shared_beats_checkpoint | `models/shared/beats/BEATs_iter3_plus_AS2M_finetuned_on_AS2M_cpt1.pt` | 363,145,291 | `7f9362028ac6e5c049e8dc314d87e90e4f82a15a8e472deb56af55d7f9b34d6a` |
| species_gate_checkpoint | `models/shared/species_gate/species_gate_head.pt` | 1,590,458 | `38482bb5fda7c5212c656e0920da9d97112381f9666190396523a03a34622274` |
| animal_gate_checkpoint | `models/shared/animal_gate/animal_gate_head.pt` | 1,588,784 | `92a05745385e388e747433bc7aafc0bd5faf4ec6461fd7f5223c49b4abc585b4` |
| dog_head_manifest | `models/heads/dog/dog-v2-beats6-20261209/manifest.json` | 523 | `83434bf95d303fadf06bfb139e0bd055800c537384f5746b6cabb370d490ce24` |
| dog_head_checkpoint | `models/heads/dog/dog-v2-beats6-20261209/classifier.pt` | 170,169,243 | `543299f7aeb027b1ef6c4a64bc07814ce1127677a54ea9dee37e5c33b1f5c797` |

上游包来源：本地只读 `pet-voice-emotion-model`（zip `pet-voice-emotion-model-20270101.zip`，537,640,466 字节，SHA-256 `d2754d480405895057138b85f6831df7f5cb527285f7dcf0266b5f4a459592df`，与包外 `SHA256SUMS.txt` 一致）；以上 10 个运行时文件均为原样复制、SHA-256 与上游一致。**上游包内没有 LICENSE 文件**，详见 `THIRD_PARTY_NOTICES.md`。

## 校验与加载约定

- `python -m audio_dog verify-assets --model-dir model_data/audio_model`：不加载权重，仅按 `model_asset_manifest.json` 校验 10 项字节/SHA-256，并交叉核对 registry → 活跃狗头 manifest → classifier、deployment → BEATs/gates/labels。
- 加载顺序：先校验 SHA-256，再 `torch.load`：
  - `torch.load(weights_only=False)` **只**用于已通过 SHA-256 校验的本地 BEATs 文件（上游 BEATs 加载路径需要 `cfg` 字典）；
  - 门控、狗 classifier 等全部使用 `torch.load(weights_only=True)`。
- 预期维度：base 768、tuned 768（两个不同空间，不得混用）；门控输出 animal(2)/species(3)；狗四分类标签顺序 `bark / growl / whine / acute`（犬吠/低吼/呜咽/尖细叫声）。

## 实测发现（2027-01-02 Phase 0）

- `config/animal_gate.json` 的 `asset_version` 为 `animal-gate-v1-20261017`，而 `animal_gate_head.pt` 内嵌 `version` 为 `animal-incremental-candidate-20261102`；加载器不按版本字符串拒载，而是按 `model_asset_manifest.json` 的 SHA-256 固定两个文件，并在输出 `gates.config_versions` / `version_notes` 中显式记录不一致。审计/版本标识应记录 SHA 与 checkpoint 内嵌版本，不能只看配置字符串。
- `species_gate.json` 的 `asset_version` 为 `species-gate-v2-20261021-new-cat-video`；species gate checkpoint 未内嵌版本字符串，仅按 SHA-256 固定。
- 活跃狗头 checkpoint 的 `signature.settings.tail_layers = 6`，与 `dog-v2-beats6` 版本名一致；`signature.mode` 为 `full_last2`（上游训练标记），加载器按 `tail_layers` 与 SHA-256 校验，不据 `mode` 推断结构。
- 上述发现不改变推理数值；与上游包对拍 4 个案例（base/tuned/animal/species/4-class）最大绝对误差均为 0.0，详见 `docs/音频Phase0-模型相似度实验.md`。

## 版本与权重管理

- 权重文件较大，由 lead 通过 Git LFS 提交；请勿把模型 zip 或猫头/旧 dog-v1 加入本目录。
- 模型/参考集/提取器任一变更都必须视为新版本并重新校准；不要把 0.40/0.70 当成永久常量。
