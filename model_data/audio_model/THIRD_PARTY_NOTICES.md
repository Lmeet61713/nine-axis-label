# THIRD_PARTY_NOTICES — audio_model

本目录只包含音频 Phase 0 狗声推理所需的最小资产。以下按来源列出第三方组件、许可状态与风险；与本目录 `README.md` 的清单互相引用。

## 1. Microsoft BEATs（代码与共享 checkpoint）

- 组件：BEATs: Audio Pre-Training with Acoustic Tokenizers（`BEATs_iter3_plus_AS2M_finetuned_on_AS2M_cpt1.pt`，以及 `services/inference/audio_dog/vendor/beats/` 下的 `BEATs.py`、`backbone.py`、`modules.py`、`quantizer.py`、`Tokenizers.py`、`__init__.py`）。
- 来源：https://github.com/microsoft/unilm/tree/master/beats（论文 https://arxiv.org/abs/2212.09058）。
- 版权/许可：代码文件头标注 `Copyright (c) 2022 Microsoft`、`Licensed under The MIT License [see LICENSE for details]`；上游仓库根目录 LICENSE 为 MIT，副本见 `LICENSE-BEATs-MIT.txt`。
- 说明：上游模型包本身未附 LICENSE；BEATs 代码与 checkpoint 的 MIT 许可文本从 Microsoft unilm 仓库取得。若对外再分发 checkpoint，请再次核对 Microsoft 对该预训练权重的发布条款。

## 2. pet-voice-emotion-model 模型包（狗头/门控/配置/manifest）

- 组件：`dog-v2-beats6-20261209/classifier.pt`、`dog-v2-beats6-20261209/manifest.json`、`species_gate_head.pt`、`animal_gate_head.pt`、`config/deployment.json`、`config/model_registry.json`、`config/species_gate.json`、`config/animal_gate.json`、`config/dog_bark4.json`，以及 `SOURCE_PACKAGE_README.md`。
- 来源：用户提供的本地只读模型包 `pet-voice-emotion-model`（`pet-voice-emotion-model-20270101.zip`，SHA-256 `d2754d480405895057138b85f6831df7f5cb527285f7dcf0266b5f4a459592df`）。
- 许可状态：**上游包内没有 LICENSE / NOTICE 文件，未声明开源许可**；本项目获得用户授权在内部 Phase 0 中使用并纳入仓库。不得据此推断可对外再分发或商用；上线/对外交付前须由模型提供方明确授权与再分发条款。
- 改动：未修改任何上游文件；仅做最小复制，SHA-256 与上游一致（见 `model_asset_manifest.json`）。

## 3. BigSoundBank 样例（仅 `model_data/audio_samples/`，不在本目录）

- 17 个 OGG 录音来自 https://bigsoundbank.com ，CC0 1.0（公有领域贡献）；证据与署名见 `../audio_samples/LICENSES/BigSoundBank-CC0.txt` 与 `../audio_samples/samples.json`。
- 自愿署名：`Additional sounds: Joseph SARDIN - BigSoundBank.com`。

## 4. 运行时 Python 依赖（不随仓库 vendored）

- 见 `services/inference/requirements-audio.txt`：`torch==2.7.1+cpu`、`torchaudio==2.7.1+cpu`、`numpy`、`soundfile`、`av`（PyAV）。这些依赖由 pip 安装，各自遵循其上游许可（BSD/MIT 等）；本仓库不复制其源码。

## 5. 未包含内容

- 猫头 `cat-v1`、旧 `dog-v1` 十折、语料/语音回应资源、模型包内的服务脚本与无关配置、模型 zip 均未复制。
