# audio_references — 音频参考集 manifest（临时 CC0 3 条）

> 状态：2027-01-02 新增。`temporary-cc0-3-v1.json` 是 **temporary（非正式）** 参考集，仅用于 `audio_dog segment` 候选切分管线验证；**不是**用户正式 10 条参考音频，**不得**用于阈值校准、验收或自动发布。
> 关联：[音频 PRD v0.2](../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.3/§4.7、[audio_dog README](../../services/inference/audio_dog/README.md)、[audio_samples README](../audio_samples/README.md)

## 当前内容

| 文件 | 说明 |
|---|---|
| `temporary-cc0-3-v1.json` | 临时参考集 manifest：`id=temporary-cc0-3-v1`、`status=temporary`、`is_official=false`，3 条参考 D02/D04/D10；记录 `file`、`sha256`、`bytes`、`duration_seconds`、来源页与 CC0 许可 |
| `README.md` | 本说明（路径解析、校验、替换正式参考的流程与边界） |

参考音频本体**不复制**到本目录：`file` 是相对 manifest 所在目录的路径，指向 `model_data/audio_samples/dog/` 下已入库的 CC0 样例；manifest 只固定引用、哈希与时长。后续正式 10 条参考到位时，可将音频放入本目录（或受管参考目录），再新建 manifest 版本（例如 `official-10-v1.json`）。

## 临时参考清单（3 条，CC0-1.0，BigSoundBank）

| id | file（相对本目录） | 实际仓库路径 | sha256 | bytes | duration_seconds | 内容 |
|---|---|---|---|---:|---:|---|
| D02 | `../audio_samples/dog/old-dog-barking-2-s2353.ogg` | `model_data/audio_samples/dog/old-dog-barking-2-s2353.ogg` | `f18312a08f1faaa85811a28179cdab3b65e8348fcca3d7d79c41a82dadd08bad` | 134008 | 13.863687 | 老年犬吠叫（砂石路） |
| D04 | `../audio_samples/dog/barking-dog-2-s2954.ogg` | `model_data/audio_samples/dog/barking-dog-2-s2954.ogg` | `5663ebf5326cb7f3317ec2bf582e66bd62829491f2eac06f387c1b9356c4df54` | 141703 | 18.545063 | 雪橇犬吠叫 |
| D10 | `../audio_samples/dog/dogs-barking-and-crying-1-s1544.ogg` | `model_data/audio_samples/dog/dogs-barking-and-crying-1-s1544.ogg` | `eb54884c49c6c6a38d12d5ad48ef1c420fac7b184115800829da73f320e24018` | 326764 | 13.514688 | 一只狗吠叫、另一只呜咽 |

- 作者：Joseph Sardin（BigSoundBank，CC0-1.0；来源页见 manifest 逐条 `source_page`；许可证据见 `model_data/audio_samples/LICENSES/BigSoundBank-CC0.txt`）。
- 时长口径：`audio_dog.audio_io.decode_audio` 解码为 16 kHz 单声道后的实测时长（6 位小数；与 `samples.json` 中 PyAV 时长末位略有差异，如 D02 13.863687 vs 13.8636）。哈希为 OGG 原始文件 SHA-256。
- 参考集合选取沿用 Phase 0：`samples.json` 中 `temporary_reference=true` 的 D02/D04/D10；D02/D04 与查询样例中的 D01/D03、D05 同源组，评估时要注意同源泄漏；未见个体身份标注，不能当个体声纹。

## manifest 契约（`schema_version=1`）

- 顶层：`id`、`status`（`temporary` | `official`）、`is_official`（必须与 status 一致）、`label`、`created_at`、`path_base: "manifest_dir"`、`purpose`、`warning`、`embedding_definition`、`preprocessing_contract`、`source`、`references[]`。
- `references[]` 必填：`id`（唯一非空）、`file`、`sha256`（64 位十六进制）、`duration_seconds`（>0）；可选：`bytes`（若给出则必须与实际一致）、`license`/`author`/`source_page`/`source_description`/`note` 等来源元数据。
- `file` 解析：相对 manifest 所在目录；也允许绝对路径（仅本机受信 manifest 使用）。**加载时重新计算 SHA-256 并核对**；缺失、哈希不符、重复 id、`status`/`is_official` 矛盾、`duration_seconds` 非法都会让 `segment` 以退出码 2 失败（不会静默改用别的参考）。
- 参考音频嵌入定义（与 Phase 0 `score-refs` 一致）：对每条参考逐窗嵌入逐窗 L2 归一化 → 求均值 → 再 L2 归一化，得到 `clip_embedding`；查询每一窗与每条参考 `clip_embedding` 归一化后求余弦 `s_i`，取均值 `S = mean_i(s_i)`，映射 `score = (S + 1)/2`。
- `duration_seconds` 仅作元数据/审计记录（内容被 sha256 固定）；不会在缓存命中路径上重新解码参考音频。

## 用法（`audio_dog segment`）

```powershell
$env:PYTHONPATH = "services\inference"
& runtime-data\audio-poc\venv\Scripts\python.exe -m audio_dog segment <inputs...> `
  --references-manifest model_data\audio_references\temporary-cc0-3-v1.json `
  --spaces base,tuned --low-threshold 0.40 --high-threshold 0.70 `
  --min-interval-ms 3000 --max-interval-ms 30000 `
  --scores-cache-dir <cache-dir> --device cpu --out <result.json>
```

`segment` 输出 JSON 的 `reference_set` 会记录 `id/status/is_official_reference_set/count/manifest/manifest_sha256/files[]`；`temporary` 状态会写入 `warnings`，且 `is_official_reference_set=false`。阈值只是待校准候选初值（0.40/0.70），**所有候选都不自动发布**，也不会写数据库。

## 缓存与版本治理

- `--scores-cache-dir` 的缓存文件记录 `reference_fingerprint`：manifest 的 SHA-256 + `id/status/is_official` + 每条参考的 `id/file/sha256/bytes/duration_seconds`。manifest 或参考文件一变化，旧缓存自动失效（manifest 内容变 → key 变；参考文件被改动 → 加载时 hash 校验失败并报错）。
- 阈值 `low/high`、`min/max-interval-ms`、`max-gap-ms` **不进入**缓存 key：只改切分参数时直接复用逐窗分数缓存，不加载模型。
- 正式参考到位后：新建 manifest（建议 `official-10-v1.json`，`status=official`、`is_official=true`，10 条音频/hash/duration/来源齐全）→ 重新跑候选与校准 → 旧阈值作废。过渡期临时 manifest 保留作审计对照，不得与正式参考混算。

## 边界与已知限制

- 仅 3 条 CC0 开放样例、来源单一（BigSoundBank），不是正式 10 条参考；不得用于估计真实视频准确率、设定正式阈值或验收。
- 3 条参考中 D02/D04 与其他样例同源组；临时参考集对狗/非狗的映射分在 Phase 0 已有重叠（狗均值 0.874/0.859、非狗 0.673/0.678，base/tuned），0.40/0.70 不能直接当正式阈值。
- 参考集合目前仅支持语义为“每条参考各自均匀权重取均值”这一种聚合（`segment` 不使用 max/top-k/质心对照；后者仍可用 Phase 0 `score-refs` 离线比较）。
- 参考文件被 `sha256` 固定；若只想验证替换参考的影响，请新建 manifest 版本而不是原地改文件。
- 本目录只放 manifest/说明，不放真实视频或用户数据。

