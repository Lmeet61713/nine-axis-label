# 猫狗双四分类推理包（2026-10-10）

> ⚠️ **2026-10-13 语料改造已完成。当前状态与部署请看 docs/交接说明_20261013_定稿.md。**


> **2026-10-13 更新：识别和本地语音回应已合并到同一模型服务进程。**
> `/api/analyze` 只做识别；`/api/respond` 一次完成识别与选句，并返回文案和 WAV/M4A/AMR 三种本地音频路径。
> 同事客户端拿到文本后，在随包音频目录中选择设备支持的格式播放；服务端不返回音频二进制。
>
> - `docs/接口对接说明_Schema3.0_语音回应.md` — 给联调同事的接口契约
> - `docs/交接文档_猫狗语音回应系统.md` — **新会话先读这份**，含全包地图、设计决策、踩过的坑
> - `corpus/README.md` — 语料层结构与运行时链路
> - `audio/manifest.json` — 音频资产的时长/电平/哈希清单
>
> 相关顶层入口：
>
> | 文件 | 用途 |
> |---|---|
> | `serve_model.py` | 猫狗模型 HTTP 推理服务（兼容既有路径和 multipart 上传） |
> | `serve_voice.py` | 语音 HTTP 协议的独立本机调试入口；Docker 正常部署不启动它 |
> | `build_audio.py` | 批量合成音频资产（WAV 母版 + AAC-LC + AMR-WB） |
> | `manage_corpus_versions.py` | 语料版本管理（status / verify / register / activate / rollback） |
> | `pet_voice/engine.py` | 编排层：模型音类 → 选句 → 音频路径 |
> | `pet_voice/{context,selector,corpus,dimension_consistency}.py` | 上下文判定 / 打分发选句 / 语料加载 / 维度一致性检查 |
> | `tools/` | 语料生产、审阅、审计、试听工具（见交接文档 7.2 节） |

这是一个 Python 推理包：共享一份冻结 BEATs 特征提取器。猫和狗请求都会计算动物声/非动物声概率、猫/狗/负样本概率和对应四分类结果。模型服务不把这些阈值作为最终策略，也不会因阈值未通过而停止识别或阻止候选回应；调用方业务后端读取概率后，按自己的配置决定是否把文本和音频路径转发给设备。`serve_model.py` 同时加载语音选句引擎，默认监听 `0.0.0.0:6007`；生产部署只运行这个容器，与仍运行的旧模型服务 `6006` 并行。`/api/respond` 在同一进程内调用引擎，不需要第二个容器、容器网络或 `8002` 端口。

设备物种编号固定为 `1=猫`、`2=狗`。通用兼容入口 `/api/analyze` 和 `/v1/analyze` 接收 multipart 表单字段 `species=1` 或 `species=2`；未传 `species` 时按旧行为使用狗模型。指定物种路径 `/cat/analyze`、`/dog/analyze` 仍可直接调用，若同时传 `species` 会校验编号与路径一致。旧模型的情绪标签及其响应字段不能代表当前四分类结果；当前响应使用 Schema 3.0 的 `gate` / `emotion` 结构。

```text
音频 → 16 kHz 单声道 → 3 秒窗 / 1.5 秒步长
     → 一次 BEATs 批量特征 (每窗 768 维)
     → animal / non_animal 概率
     → cat / dog / neg 门控
          ├─ species=cat → 猫四分类头
          └─ species=dog → 狗四分类头
     → 返回概率、分类结果和候选回应
     → 调用方后端按阈值决定是否转发回应
```

## 模型来源与类别

- BEATs：与猫模型包一致的权重，SHA-256 为 `7f9362028ac6e5c049e8dc314d87e90e4f82a15a8e472deb56af55d7f9b34d6a`，只保存一份于 `models/shared/beats/`。
- 物种门控头：猫 / 狗 / 负样本三分类，位于 `models/shared/species_gate/`。
- 动物声预门控头：动物声 / 非动物声二分类，位于 `models/shared/animal_gate/`；对猫、狗请求都启用，阈值为严格 `animal_probability > 0.65`。
- 猫四分类头：10 折线性头，类别顺序 `companion / mating / food / alert`（陪伴 / 求偶 / 求食 / 警惕），当前版本 `cat-v1`。
- 狗四分类头：10 折线性头，类别顺序 `bark / growl / whine / acute`（犬吠 / 低吼 / 呜咽 / 尖细叫声），当前版本 `dog-v1`。每折继续使用 checkpoint 自带的 `feature_mean` 和 `feature_std`；BEATs embedding 冻结，没有 LoRA。

## 猫狗头独立版本

共享部分与可单独回退的头分开放置：

```text
models/shared/beats/                  # 一份共享 BEATs
models/shared/species_gate/            # 一份共享 cat/dog/neg 门控
models/shared/animal_gate/              # 猫狗请求使用的 animal/non_animal 预门控
models/heads/cat/cat-v1/               # 猫四分类头与 manifest
models/heads/dog/dog-v1/               # 狗十折四分类头与 manifest
config/model_registry.json             # 猫、狗分别记录 active 和可用版本
```

新版本放进新的不可变目录，不覆盖已注册版本。每个 `manifest.json` 固定记录物种、版本、类别顺序、768 维、十折结构、checkpoint SHA-256、共享 BEATs SHA-256 和 `beats-16khz-mono-3s-hop1.5-v1` 预处理契约。猫版本使用一个打包的十折 checkpoint `cat_emotion_head.pt`；狗版本按顺序包含 `fold_1_best.pt` 至 `fold_10_best.pt`。管理器会实际加载头并验证十折和一次概率 smoke 输出；SHA、标签、维数、BEATs 或预处理契约不匹配都会拒绝注册/激活。

启动推理和运行版本管理 CLI 时，程序都会对包内 BEATs 文件的实际字节计算 SHA-256，并与固定发布指纹及配置声明同时比对；只改配置里的 SHA 字段不能绕过校验。registry 的跨进程读-改-写由旁边的 `config/model_registry.json.lock` 文件锁串行化，再通过同目录临时文件原子替换。该 lock 文件在发生写操作后会保留，不要在其他管理操作进行时手动删除。

查看状态或管理版本（在交付目录运行）：

```powershell
python manage_head_versions.py status
python manage_head_versions.py register --species dog --version dog-v2
python manage_head_versions.py activate --species dog --version dog-v2
python manage_head_versions.py rollback --species dog --version dog-v1
```

注册新头前，先将它和明确的 `manifest.json` 放入 `models/heads/<species>/<version>/`。`register --activate` 可在一次注册表原子写入中注册并激活。`rollback` 必须显式给出同物种的已注册版本；没有自动回退或模型删除命令。CLI 修改持久注册表供后续进程读取；已运行进程的即时切换使用其 `pipeline.head_manager.activate_version("dog", "dog-v2")`，只替换目标物种头。

进程长期只持有猫、狗各自的活动头；在途请求可在切换期间继续持有旧快照直到结束。单侧头故障只使该物种未就绪，健康一侧仍可推理；共享 BEATs 或门控故障则影响双方。

## 门控概率与下发策略

`config/deployment.json` 中的阈值只作为服务状态和联调参考，不是最终下发策略。调用方业务后端应在自己的配置中维护动物声阈值、猫声阈值和狗声阈值，并使用响应里的概率做最终判断。修改业务后端阈值不需要重新训练模型，也不需要重新构建模型镜像：

1. `animal_gate.probabilities.animal` 是否超过业务后端的动物阈值；
2. `gate.predicted_species` 是否与 `species` 一致；
3. `gate.probabilities[species]` 是否超过业务后端对应物种阈值。

`neg` 只是模型的预测类别；模型服务仍返回完整识别结果和候选回应。`animal_gate`、`gate` 中的 `accepted` 和 `threshold` 仅作模型参考字段，最终策略归调用方后端。门控概率和物种内四类概率是不同分布。业务阈值应以独立、带真值的真实设备音频评估误拒识与误放行后再定。

## 环境与命令行 smoke test

建议复用项目环境：

```powershell
E:\smart_dog_cat\dog11\.venv_torch251\Scripts\python.exe -m pip install -r requirements.txt
E:\smart_dog_cat\dog11\.venv_torch251\Scripts\python.exe manage_head_versions.py status
E:\smart_dog_cat\dog11\.venv_torch251\Scripts\python.exe demo_cli.py --audio E:\真实狗叫\example.wav --species dog --device cpu
E:\smart_dog_cat\dog11\.venv_torch251\Scripts\python.exe demo_cli.py --audio D:\samples\cat.wav --species cat --device cpu --model-version cat-v1
```

### HTTP 推理服务

RTX 5090 服务器使用包内 `Dockerfile` 构建容器；基础镜像需提供 CUDA 12.8，容器固定使用 `torch/torchaudio 2.7.1+cu128`。新容器只运行 `serve_model.py` 并监听 `6007`；选句与音频路径整理在同一 Python 进程内完成。旧服务保持原样监听 `6006`，不需要开放 `8002` 或配置 Docker 内网互访。

```bash
docker build -t pet-voice-dual-4class:20261017-animal-gate-cu128 .
docker run -d --name pet_voice_model_20261017_animal_gate --restart unless-stopped --gpus all \
  -p 127.0.0.1:6007:6007 -e DEVICE=cuda:0 pet-voice-dual-4class:20261017-animal-gate-cu128 \
  python serve_model.py --host 0.0.0.0 --port 6007 --device cuda:0
```

非 Docker 本机调试仍可通过 `HOST`、`PORT`、`DEVICE` 环境变量覆盖；`DEVICE=auto` 会优先使用 CUDA。

```bash
PORT=6007 HOST=0.0.0.0 DEVICE=auto bash start_model.sh
```

新容器只绑定本机 127.0.0.1:6007，由既有 Nginx 的公网 18888 转发到该端口；旧入口 18808 → 6006 保持不变。公网访问还要求调用方来源 IP 命中服务器白名单。

```bash
curl -sS -X POST 'http://127.0.0.1:6007/api/analyze' \
  -F 'species=1' \
  -F 'file=@cat.amr;type=audio/amr' | python -m json.tool

curl -sS -X POST 'http://127.0.0.1:6007/dog/analyze?model_version=dog-v1' \
  -F 'file=@dog.mp3;type=audio/mpeg' \
  -F 'session=device_001' | python -m json.tool

curl -sS -X POST 'http://127.0.0.1:6007/api/respond?model_version=dog-v1' \
  -F 'species=2' -F 'session=device_001' \
  -F 'context={"time_state":"night"}' \
  -F 'file=@dog.mp3;type=audio/mpeg' | python -m json.tool
```

接口包含 `/cat/health`、`/dog/health`、`/health`，音频解码后上限为 5 秒，上传文件上限为 20 MiB；服务会在 multipart 解析前拦截超限请求体，避免大文件先写入临时盘。旧公网入口 `18808 → 6006` 保持给旧服务使用；新服务公网入口为 `18888 → 6007`。`/health` 同时报告模型、语料和 WAV/M4A/AMR 音频资产是否就绪。

部署时，旧服务继续占用 `6006`，本包新服务使用 `6007`；HTTP 路由、`file` 上传字段和 `model_version` 查询参数兼容，但模型版本名与响应结构已变化：当前活动版本为 `cat-v1` / `dog-v1`，旧包的 `dog-v2` 是旧 11 类模型，不在当前 registry 中；请省略该参数或改传 `dog-v1`。响应是 Schema 3.0 的 `gate` / `emotion` 四分类结构，旧客户端不能继续读取 `sound_state`、`preset_audio`。

也可把 `--device cpu` 改为 `--device cuda:0`（需安装匹配的 CUDA 版 PyTorch/torchaudio）。WAV、FLAC、OGG 由 SoundFile 解码；MP4、MP3、M4A 等其他格式优先用系统 PATH 中的 `ffmpeg`，不可用时回退到 requirements 中的 PyAV。音频自动转为 16 kHz 单声道。短于 3 秒的片段会补零；较长音频以 1.5 秒步长切窗，并追加尾部对齐窗口以覆盖结尾。

CLI 输出 JSON，包含门控概率、模型参考阈值和参考判断原因；这些字段不代表最终下发策略。接入代码时可直接使用：

```python
from pet_voice import load_pipeline
from pet_voice.audio import load_audio, SAMPLE_RATE

pipeline = load_pipeline(device="cpu")  # 每个进程加载一次共享编码器和两侧活动头
result = pipeline.analyze(load_audio("dog.wav"), SAMPLE_RATE, requested_species="dog")
# 运行中的 Python 服务可通过 pipeline.head_manager.activate_version("dog", "dog-v2") 单侧热切换
```

`--model-version` 只用于本地验证同物种已注册版本，不会改活动版本。`emotion.model_version` 会标明这次实际使用的头版本。

## 验证边界

项目仓库的 `tests/` 单元测试覆盖门控概率、每折独立归一化、单次共享特征、调用方策略字段、切窗、版本注册/激活/回退、失败隔离、HTTP 上传与物种编号路由、模型资产完整性；这些测试文件不包含在独立交付目录中。复制或交付前，可在包目录执行资产自检：

```powershell
python -c "from pet_voice.asset_validation import validate_package_assets; print(validate_package_assets('.'))"
```

自检核对 BEATs 指纹、活动/可用版本、每份 manifest 和 checkpoint SHA、标签、类别顺序、猫狗 10 折头及禁用旧模型。样例音频只用于 smoke test（确认加载与推理链路可运行）；它们不是独立测试集，本包不据此宣称泛化准确率或 F1。

2026-10-12 旧版链路历史 smoke 记录（2026-10-17 backend-policy 包不按门控阈值拦截）：模型权重和 CPU/CUDA 推理服务均能启动，设备编号与 multipart 上传正常；犬样例进入 `dog-v1` 并输出 `bark`。经审核的猫声参考 `SWEETY Quick Meows x 3.wav` 被物种门控拒识：4.635 秒录音的三个窗口猫概率约 `0.110/0.269/0.723`，均值后为 `0.367`；三个单独的 0.43–0.45 秒事件片段补零到 3 秒后也被判为 `neg`。这不是性能基准，但表明当前模型对短猫叫和稀疏发声有误拒风险。`config/species_gate.json` 记载的 holdout accuracy 为 `0.934`、recording-level 为 `0.986`，但随包没有对应的样本清单和混淆明细供复核；不要仅凭这些汇总数字或 smoke test 宣称设备端效果已验收。阈值与窗口聚合需在独立设备录音集上复核后再调整。
