# vendor/beats — Microsoft BEATs 推理源码（MIT）

> 来源：本地只读模型包 `pet-voice-emotion-model` 的 `pet_voice/beats/` 目录（原样复制，未修改）；
> 上游：https://github.com/microsoft/unilm/tree/master/beats （论文 https://arxiv.org/abs/2212.09058）。

## 当前内容

- `BEATs.py`、`backbone.py`、`modules.py`、`quantizer.py`、`Tokenizers.py`、`__init__.py`：Microsoft BEATs 推理源码，文件头保留原始版权与 MIT 声明，未改动。
- `LICENSE`：从 Microsoft unilm 仓库根目录取得的 MIT 许可文本（本地模型包未附 LICENSE）。

## 为什么 vendored

`audio_dog.model` 需要按上游实现构造 `BEATs(BEATsConfig(...))` 并加载共享 checkpoint。把最小源码随包放入仓库，
使 Phase 0 复跑不依赖本机模型包源码目录；不引入训练、语料、语音回应、猫头等服务代码。

## 加载与安全

- `audio_dog/model.py` 在导入前校验模块文件路径位于本目录，避免误导入同名第三方模块；
- 只有共享 BEATs checkpoint 使用 `torch.load(weights_only=False)`（BEATs 的 `cfg` 为内建字典，必须在 SHA-256 校验通过后加载）；
- 门控与狗头 checkpoint 全部使用 `weights_only=True`；测试 `TorchLoadSafetyTests` 用 AST 静态约束该规则。

## 许可

BEATs 代码为 MIT（见 `LICENSE`）。上游模型包内没有 LICENSE 文件；狗头/门控/配置权重的再分发条款未声明，详见 `model_data/audio_model/THIRD_PARTY_NOTICES.md`。

