# audio_dog — 音频狗声嵌入、参考评分与候选切分 CLI

> 状态：2027-01-02 新增；2027-01-02 追加 **segment 候选切分**（v0.2.0）。独立 Python 包，仅用于离线校准与管线验证；**不是**已上线的音频标注服务，不接数据库、不写 audio 表、不改 API/UI。
> 关联：[音频 Phase 0 模型相似度实验](../../../docs/音频Phase0-模型相似度实验.md)、[音频标注 PRD v0.2](../../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.2/§4.3/§4.4/§4.7、[临时参考集 manifest](../../../model_data/audio_references/temporary-cc0-3-v1.json)

## 当前内容

| 模块 | 职责 |
|---|---|
| `contracts.py` | 预处理契约（16 kHz 单声道、3 s 窗/1.5 s 步长、768 维）、标签顺序、活跃狗头版本、`plan_windows` 纯函数（短音频补零、追加尾部对齐窗）、`EMBEDDING_ONLY_PIPELINE_VERSION` 缓存契约版本 |
| `audio_io.py` | 本地音频/视频解码为 16 kHz 单声道 float32（WAV/FLAC/OGG 用 SoundFile，其余用 PyAV）、重采样、切窗与补零；Phase 0 既有逻辑未改 |
| `assets.py` | 校验 `model_data/audio_model/model_asset_manifest.json` 中 10 项资产的字节数/SHA-256，并交叉核对 deployment → registry → 活跃狗头 manifest → classifier、labels、gates 配置；**不加载权重** |
| `heads.py` | 以 `weights_only=True` 严格加载物种/动物门控与狗头；`TunedDogHead` 复刻上游后 6 层尾部（含 half→float）与 center/scale + 线性四分类 |
| `model.py` | 共享 BEATs + 门控 + 狗头组合推理；`extract_embeddings` 一次前向产出 base/tuned 嵌入、门控/四分类概率与分阶段耗时；**新增 `extract_embeddings_only`**（只算请求空间 base/tuned 嵌入，不跑门控/四分类、不产生概率字段）；`load(..., verified_assets=...)` 可复用已校验资产避免重复哈希；唯一 `weights_only=False` 调用（仅已校验 BEATs）保持原样 |
| `scoring.py` | L2 归一化、片段嵌入、余弦、参考集 mean/max/top-k/质心聚合、`(S+1)/2` 映射、pairwise、ROC-AUC；**新增 `mean_reference_window_scores`**（segment 默认逐窗均值参考评分） |
| `segmentation.py` | 纯候选切分：三档阈值、`<low` 不保留、按未覆盖间隙合并、最短/最长区间、过长按最低分窗口边界递归切开、候选分数=纳入窗口映射分均值、同空间不重叠；窗口规划 → 整数毫秒换算 |
| `references.py` | 加载并强校验参考集 manifest（`status/is_official`、`file/sha256/bytes/duration_seconds`）；按 manifest 所在目录解析参考路径并重算 SHA-256；生成缓存失效用 `reference_fingerprint` |
| `score_cache.py` | 按 `source+space` 读写逐窗分数缓存（key 生成、文件命名、身份/窗口/映射校验、原子写入、失效原因）；只存阈值无关的逐窗 `raw_cosine` 与映射分 |
| `segment.py` | segment 编排：文件/目录输入（仅媒体后缀、不读 CSV）、参考/模型校验、逐空间缓存查询、延迟加载模型与 embedding-only 前向、参考评分、候选切分、JSON 输出、部分失败 errors/warnings；缓存全命中时不导入/加载模型 |
| `cli.py` / `__main__.py` | `verify-assets`、`analyze`、`pairwise`、`score-refs` 子命令保持不变；新增 `segment` 子命令（参数、退出码、JSON 输出） |
| `tests/` | 13 个测试文件、**145 项测试**（Phase 0 既有 50 项 + 新增 95 项：纯切分、参考评分、参考清单、分数缓存、embedding-only、编排/缓存复用与失效、CLI 端到端）；模型资产缺失时模型/CLI 用例自动跳过 |
| `vendor/beats/` | Microsoft BEATs 推理源码（MIT，原样复制）+ LICENSE；说明见 `vendor/README.md` |

相关资产目录：[临时参考集 manifest 与说明](../../../model_data/audio_references/README.md)、[CC0 样例集](../../../model_data/audio_samples/README.md)、[模型资产](../../../model_data/audio_model/README.md)。

## 环境与安装（独立 CPU / GPU venv，不改全局环境）

实测 CPU：Windows x64、Python 3.13.15、`torch 2.7.1+cpu`、`torchaudio 2.7.1+cpu`、`numpy 2.6.0`、`soundfile 0.14.0`、`av 19.2.0`。  
实测 GPU：独立 `runtime-data/audio-gpu/venv`，`torch 2.7.1+cu128`、`torchaudio 2.7.1+cu128`、`numpy 2.6.0`、`soundfile 0.14.0`、`av 19.2.0`；Python 3.13.15、RTX 3050 Laptop 4GB、驱动 610.91，`torch.cuda.is_available()=True`。

```powershell
# CPU（Phase 0 既有，另建 runtime-data/audio-poc/venv；虚拟环境只放 runtime-data，不入库）
E:\miniconda3\python.exe -m venv runtime-data\audio-poc\venv
runtime-data\audio-poc\venv\Scripts\python.exe -m pip install -r services\inference\requirements-audio.txt

# GPU（音频 API 默认 CUDA 环境，另建 runtime-data/audio-gpu/venv）
E:\miniconda3\python.exe -m venv runtime-data\audio-gpu\venv
runtime-data\audio-gpu\venv\Scripts\python.exe -m pip install -r services\inference\requirements-audio-gpu.txt
```

说明：`torch==2.7.1+cpu` / `torchaudio==2.7.1+cpu` 由 PyTorch CPU 索引解析；GPU 版用 cu128 索引（wheel 约 3.27GB；安装慢时可用可信镜像，但版本/包必须一致）。Python 3.13 有对应 wheel（已实测成功）。
**CUDA 说明**：`--device cuda` 只在已安装 CUDA 版 torch 且驱动可用的独立 venv 中可用；CPU venv 会明确报错 `CUDA was requested but is not available in this Python environment`。本包 CLI 默认仍为 `cpu`（保留 Phase 0 兼容），**产品 API 在用户未改设备时显式传 `--device cuda`**（默认 GPU）；CUDA venv 独立管理，本包不安装/不修改全局 torch。即使全部命中缓存，`--device cuda` 也会先校验 CUDA 可用性；`cpu` 全命中路径不导入 torch、不加载模型。真实 GPU 验证与显存/耗时见 [音频 Phase 0 报告](../../../docs/音频Phase0-模型相似度实验.md) 的后续 GPU 增补和 ADR-0031。

## 运行命令（仓库根执行）

```powershell
$env:PYTHONPATH = "services\inference"
$env:PYTHONIOENCODING = "utf-8"
$py = "runtime-data\audio-poc\venv\Scripts\python.exe"

# 1) 仅校验模型资产 SHA-256 与配置一致性（不加载权重）
& $py -m audio_dog verify-assets --out runtime-data\audio-poc\reports\verify_assets.json

# 2) 逐窗分析（Phase 0 既有；行为/字段不变；可加 --csv）
& $py -m audio_dog analyze model_data\audio_samples --out runtime-data\audio-poc\reports\samples_analyze.json --csv runtime-data\audio-poc\reports\samples_analyze.csv --batch-size 8

# 3) 样例两两余弦（Phase 0 既有）
& $py -m audio_dog pairwise model_data\audio_samples --out runtime-data\audio-poc\reports\samples_pairwise.json --csv runtime-data\audio-poc\reports\samples_pairwise.csv --batch-size 8

# 4) 临时参考集评分（Phase 0 既有）
& $py -m audio_dog score-refs <查询文件...> --references model_data\audio_samples\dog\old-dog-barking-2-s2353.ogg model_data\audio_samples\dog\barking-dog-2-s2954.ogg model_data\audio_samples\dog\dogs-barking-and-crying-1-s1544.ogg --top-k 3 --reference-set-status temporary --out runtime-data\audio-poc\reports\samples_ref_scores.json

# 5) 候选切分（新增；CPU 示例；缓存目录由调用方传入，不默认写仓库）
& $py -m audio_dog segment model_data\audio_samples\dog\old-dog-barking-1-s2352.ogg --spaces base,tuned --low-threshold 0.40 --high-threshold 0.70 --min-interval-ms 3000 --max-interval-ms 30000 --references-manifest model_data\audio_references\temporary-cc0-3-v1.json --scores-cache-dir runtime-data\audio-poc\segment-cache --device cpu --batch-size 8 --out runtime-data\audio-poc\reports\segment_d01.json

# 6) 只改阈值/切分参数再次调用：命中逐窗分数缓存，不加载模型
& $py -m audio_dog segment model_data\audio_samples\dog\old-dog-barking-1-s2352.ogg --spaces base,tuned --low-threshold 0.85 --high-threshold 0.95 --min-interval-ms 3000 --max-interval-ms 5000 --references-manifest model_data\audio_references\temporary-cc0-3-v1.json --scores-cache-dir runtime-data\audio-poc\segment-cache --device cpu --out runtime-data\audio-poc\reports\segment_d01_tight.json

# 7) 测试（145 项，约 60 s；无模型资产时模型/CLI 用例自动 skip）
& $py -m unittest discover -s services\inference\audio_dog\tests -t services\inference -p "test_*.py" -v
```

`verify-assets` 不导入 torch；其余命令延迟导入。模型加载实测约 1.9–2.3 s（CPU，torch 默认 6 线程）。Phase 0 既有 `analyze` / `pairwise` / `score-refs` 的模型加载与输出字段未改。

## `segment` 候选切分（新增）

### 命令形状

```powershell
python -m audio_dog segment <inputs...> --spaces base,tuned --low-threshold 0.40 --high-threshold 0.70 --min-interval-ms 3000 --max-interval-ms 30000 [--max-gap-ms 0] --references-manifest model_data\audio_references\temporary-cc0-3-v1.json [--scores-cache-dir <dir>] --device cpu|cuda --batch-size 8 --out <result.json>
```

> 位置参数 `inputs` 请放在 `segment` 之后、选项之前（`nargs="+"` 与 argparse 的标准约束；例如 `segment a.wav b.mp4 --spaces ...`）。`--device`、`--model-dir`、`--threads` 可放在子命令后，也兼容旧的全局位置（`--device cuda segment ...`）；子命令后的值优先。`--model-dir` / `--threads` 未给时继承全局值。

| 参数 | 默认 | 说明 |
|---|---|---|
| `inputs`（位置，可多个） | 必填 | 文件或文件夹。目录**递归**只收 `.mp4 .mov .mkv .avi .webm .m4v .mp3 .wav .flac .ogg .m4a .aac`；**CSV/其他扩展名不读取**（目录里被忽略；显式传入进 `errors`: `UNSUPPORTED_INPUT`）。显式文件后缀须在白名单内；不存在 ⇒ `INPUT_NOT_FOUND`。 |
| `--spaces` | `base,tuned` | `base`、`tuned` 或 `base,tuned`；按给定顺序对每个 source 分别输出 `source+space` 条目；两空间独立计算/独立缓存，绝不混用。重复/未知空间报错。 |
| `--low-threshold` | `0.40` | 映射分阈值；`score < low` 的窗口不参与候选。**非正式阈值，仅待校准初值。** |
| `--high-threshold` | `0.70` | `score >= high` 为 high 带；仅用于窗口/候选摘要 `band`，不自动发布。要求 `0 <= low < high <= 1`。 |
| `--min-interval-ms` | `3000` | 短于该时长的合并段/候选丢弃；要求 `1 <= min <= max`。 |
| `--max-interval-ms` | `30000` | 长于该时长的候选在最低分窗口边界递归切开；要求 `max >= 3000`（一个 3 s 窗长）且 `max >= min`。 |
| `--max-gap-ms` | `0` | 可选；允许桥接的**未覆盖间隙**毫秒（见下方规则）。 |
| `--references-manifest` | 必填 | 参考集 manifest JSON（如 `model_data\audio_references\temporary-cc0-3-v1.json`）。 |
| `--scores-cache-dir` | 不启用 | 逐窗分数缓存目录；**由调用方传入**，不默认写仓库；不传则既不读也不写缓存。 |
| `--device` | `cpu` | `cpu` 或 `cuda`；显式传 `--device cuda` 时先校验 CUDA 可用（不可用退出码 2 并给出明确信息）。 |
| `--batch-size` | `8` | 每批窗口数；正数。 |
| `--out` | stdout | JSON 输出路径（自动建父目录；`-` 表示 stdout）。 |
| 全局 `--model-dir` / `--threads` / `--debug` | — | 兼容 Phase 0；`--model-dir` / `--threads` 也可放子命令后；`--debug` 在子命令前。 |

### 打分口径（embedding-only）

1. 逐窗：`q` = 查询窗 768 维嵌入，逐窗 L2 归一化；参考嵌入 `r_i` = 该参考片段嵌入 = `L2_normalize(mean_j(L2_normalize(reference_window_embedding_j)))`（与 Phase 0 `score-refs` 一致）。
2. 每窗对每条参考求余弦 `s_i = cos(L2_normalize(q), L2_normalize(r_i))`；取算术平均 `S = mean_i(s_i)`；映射 `score = (S + 1) / 2` ∈ [0,1]。
3. 候选得分 = 纳入该候选的保留窗口（`score >= low`）的映射分**算术平均**；`band` = 该均值的同一 `low/high` 分带（仅摘要，不自动发布）。
4. **raw cosine `S` 只保存在分数缓存的 `raw_cosine` 字段**；候选 JSON 不输出 raw；数据库只应存映射分 `score`（本 CLI 不写数据库）。
5. 阈值比较使用未舍入映射分；输出候选 `score` 四舍五入到 8 位小数（`score_rounding_decimals: 8`）。缓存保存全精度 `raw_cosine` / `score` 并校验 `score == (raw + 1) / 2`。
6. **segment 只做 embedding 前向**：不计算、不输出动物门控、物种门控、四分类概率；模型元数据不含门控配置/标签/部署阈值。`AudioDogModel.load` 仍加载已校验完整模型包（`tuned` 空间本身需要狗头尾部；门控文件随资产清单校验），但 `extract_embeddings_only` 不调用 `species_gate` / `animal_gate` / `dog_head.predict_proba`。所有候选均只是候选，`auto_publish=false`。

### 窗口 → 候选规则（纯函数 `segmentation.build_candidates`）

1. 复用 `contracts.plan_windows`：3 s 窗 / 1.5 s 步长；短音频右侧补零；尾部不对齐时追加尾部对齐窗。窗范围换算为整数毫秒 `[start_ms, end_ms)`（四舍五入到最近毫秒；`end_ms` 为源实际覆盖结束，不补零到 3 s；常规窗仍精确 3000 ms 宽）。
2. 三档：`low` = `score < low`；`mid` = `low <= score < high`；`high` = `score >= high`。低分窗不保留、不直接生成候选。
3. 合并：保留窗按起点排序；相邻保留窗的**覆盖区间未覆盖间隙** `gap = next.start_ms - current_end_ms`；`gap <= max_gap_ms` 时合并（重叠/相邻的 `gap <= 0` 自然合并），`current_end_ms = max(current_end_ms, next.end_ms)`。3 s 窗、1.5 s 步长下相邻保留窗天然重叠；**一个低分窗若仍被两侧保留窗覆盖，则不形成时间间隙，`max_gap_ms=0` 也会合并**。被桥接间隙里的低分窗不计入候选分数（窗口数/均值只算保留窗）。
4. 丢弃：合并段时长 `< min_interval_ms` 丢弃（例如 < 3 s 短音频的单窗、被截短的尾部窗，除非与其他保留窗合并）。
5. 过长切开：段时长 `> max_interval_ms` 时，在该段**最低分保留窗口**的边界（起点或终点）切开；优先选择两侧均 `>= min_interval_ms` 的边界；同一最低分窗口两条边界都可行时取两侧时长差更小者；若最低分窗口没有可行边界，按分数从低到高尝试下一个窗口的边界；递归直到所有段 `<= max_interval_ms`。窗口按边界分配的 `window_indices` 不重叠；候选 `start_ms/end_ms` 在切点处裁剪，可能与个别证据窗的自然覆盖边界不同（这是 "推理窗 ≠ 标注区间" 的预期行为）。桥接间隙在切开后不会被填充：两段之间保留原未覆盖间隙。
6. 不重叠：同一 `source+space` 候选按 `start_ms` 升序，`previous.end_ms <= next.start_ms`（允许首尾相接）；`base` 与 `tuned` 是不同空间，各自独立，可与另一空间同起止（对应 `data_audio` 唯一键含 `embedding_space`）。
7. 不可满足的极端参数：例如 `max` 很接近 `min` 且段长度恰好尴尬时，可能不存在两侧都 `>= min` 的边界；此时会按最低分边界切开，切开后 `< min` 的段按第 4 条丢弃。默认 `3000/30000` 下不会出现该情况；要求 `max >= 3000` 且 `max >= min`。

### 输出 JSON 契约（`schema: "audio_dog.segment.v1"`）

顶层字段：

| 字段 | 说明 |
|---|---|
| `schema` / `schema_version` | `audio_dog.segment.v1` / `1`（同时保留 Phase 0 风格的 `schema_version`） |
| `ok` | `errors` 为空则 true；**部分文件失败也退出码 0**，此时 `ok=false`、`errors` 列出原因；配置级致命错误退出码 2（见下） |
| `tool` / `command` / `generated_at` | `{name:"audio_dog", version:"0.2.0", task:"audio-segment-candidates"}` / `segment` / UTC ISO 时间 |
| `parameters` | 输入（原样）、spaces、阈值、min/max/gap、manifest 路径、cache 目录、device、batch_size、threads、model_dir、window_seconds/hop_seconds、`score_definition`、`score_rounding_decimals`、`auto_publish:false`、`formal_thresholds:false` |
| `scoring` | 参考嵌入/逐参考相似度/聚合/映射/候选得分定义、`reference_count`、`spaces_separate:true`、`gates_or_4class_used:false`、`auto_publish:false` |
| `segmentation` | 上述全部切分规则摘要（与实现同源 `SegmentationPolicy.describe()`） |
| `model` | **仅必要 embedding 元数据**：`embedding_only:true`、`loaded`、package_name、active_dog_version、`active_dog_head{version,head_type,fold_count,manifest_sha256,checkpoint_sha256}`、`embedding_spaces{base,tuned: {id,dimension}}`、`preprocessing`、`hashes`（BEATs/狗 manifest/狗 checkpoint/deployment）、`pipeline_version`、`runtime{device,torch_version,torch_num_threads,python_version,threads_requested,batch_size}`、note；**不含 gates、门控/四分类标签、部署阈值** |
| `reference_set` | `id/status/is_official_reference_set/label/count/manifest/manifest_sha256/embedding_definition/preprocessing_contract/files[]/warning`；`files[]` 每条含 `id/file/path/sha256/bytes/duration_seconds` 及可选 `license/author/source_page/sample_id/note` 等 |
| `cache` | `enabled/dir/schema_version/hits/misses/writes/miss_reasons/invalidation_conditions` |
| `reference_embeddings` | `computed_spaces`（本次实际计算的参考空间；全命中为空）、`total_seconds` |
| `warnings` | 临时参考集告警、输入与参考文件重叠告警、缓存写入失败告警 |
| `sources` | 每个 `source+space` 一个条目（见下） |
| `errors` | `{source, space|null, code, message}`；输入/解码/前向失败 `space=null`，单空间评分失败带 `space` |
| `summary` | `input_count`、`source_count`（可 stat 的媒体文件数，含解码失败）、`entry_count`（实际输出条目数）、`candidate_count`、`cache_hits/misses/writes`、`error_count`、`warning_count` |
| `model_loaded` / `model_load_seconds` / `elapsed_seconds` | 本次是否实际加载模型、加载耗时、总墙钟耗时；全命中时 `model_loaded=false`、`model.loaded=false`、`model_load_seconds=0` |

`sources[]` 条目（一个 `source+space`）：

```json
{
  "source": "model_data/audio_samples/dog/old-dog-barking-1-s2352.ogg",
  "source_path": "<resolved absolute path>",
  "space": "base",
  "embedding_space": "base",
  "embedding_id": "beats-as2m-frozen-12l-mean-768-v1",
  "duration_ms": 5657,
  "sample_count_16k": 90514,
  "window_count": 3,
  "candidates": [
    {
      "source": "model_data/audio_samples/dog/old-dog-barking-1-s2352.ogg",
      "embedding_space": "base",
      "embedding_id": "beats-as2m-frozen-12l-mean-768-v1",
      "start_ms": 0,
      "end_ms": 5657,
      "score": 0.9072357,
      "band": "high",
      "window_count": 3,
      "window_index_start": 0,
      "window_index_end": 2,
      "band_counts": {"mid": 0, "high": 3}
    }
  ],
  "candidate_count": 1,
  "timings": {
    "cache_lookup_seconds": 0.0004,
    "decode_seconds": 0.22,
    "preprocess_seconds": 0.08,
    "encoder_setup_seconds": 0.13,
    "shared_layers_seconds": 0.2,
    "base_tail_seconds": 0.16,
    "tuned_tail_seconds": 0.18,
    "total_forward_seconds": 0.74,
    "windows_per_second": 4.04,
    "reference_scoring_seconds": 0.004,
    "cache_write_seconds": 0.003,
    "segmentation_seconds": 0.0001,
    "total_source_seconds": 9.33
  },
  "cache_hit": false,
  "cache_file": "<cache-dir>/scores-v1-base-<key32>.json",
  "cache_lookup_reason": "missing"
}
```

- `source` 是显示路径：仓库内文件为 POSIX 相对路径（如 `model_data/audio_samples/...`），仓库外文件保持调用方传入形式（通常为绝对路径）；`source_path` 为 resolved 绝对路径。候选的 `source` 与父条目一致，可直接映射 `data_audio.source`（受管路径口径由 API 决定）；`embedding_space` ∈ {`base`, `tuned`}；`start_ms` 含、`end_ms` 不含。
- `candidates[]` 字段：`source, embedding_space, embedding_id, start_ms, end_ms, score, band, window_count, window_index_start, window_index_end, band_counts{mid,high}`；**不含 raw cosine、门控/四分类概率**。`band` 是候选均值的分带摘要（`mid` 或 `high`；候选均值必 `>= low`）。
- `timings`：缓存命中条目只有 `cache_lookup_seconds / segmentation_seconds / total_source_seconds`，无 decode/forward；未命中条目含 decode、embedding-only 前向分阶段、参考评分、缓存写入、切分耗时。**同一 source 多空间同时 miss 时，共享的 decode/forward 会重复计入各 miss 条目，不应跨条目相加；墙钟总耗时看顶层 `elapsed_seconds`。**
- `errors` 错误码：`INPUT_NOT_FOUND`、`UNSUPPORTED_INPUT`、`NO_MEDIA_FILES`、`INPUT_UNREADABLE`、`SOURCE_UNREADABLE`、`DECODE_FAILED`、`FORWARD_FAILED`、`SCORE_FAILED`。部分输入/文件失败不中断整批；错误条目顺序为输入错误在前、源处理错误按处理顺序追加。**CSV 绝不读取/解析。**
- 退出码：命令行正常完成并写出 JSON（即使 `errors` 非空）→ `0`；参数非法（阈值/min/max/gap/spaces/batch/threads/device）、`cuda` 不可用、参考 manifest 缺失/格式错/哈希不符、模型资产校验失败、模型加载失败、参考解码/参考嵌入失败 → `2`（stderr 有 `audio_dog: error: ...`，`--debug` 显示 traceback）。缓存写入失败仅进 `warnings`，不影响退出码/候选返回。

### 逐窗分数缓存（`--scores-cache-dir`）

- 缓存目录完全由调用方传入；不传则不读不写；工具不默认写仓库。文件名：`<cache-dir>/scores-v1-<space>-<cache_key 前 32 hex>.json`；`cache_key` = SHA-256(canonical JSON(identity))，完整 64 hex 存在文件内 `cache_key`。缓存命中条目在 `cache_file` 返回绝对路径；`cache_lookup_reason` 返回 `ok` / 失效原因 / `cache_disabled`。
- 文件内容：`cache_schema_version`、`source{path,size_bytes,mtime_ns}`（+ `source_display_path/source_resolved_path`）、`space`、`embedding_id`、`model_fingerprint`（版本/类型/BEATs/狗 manifest/狗 checkpoint/deployment SHA-256/embedding_ids/pipeline_version）、`reference_fingerprint`（id/status/manifest_sha256/embedding_definition/references[{id,file,sha256,bytes,duration_seconds}]）、`runtime{device,batch_size,threads,torch_version}`、`preprocessing_contract`、`window_contract`、`scoring`、`pipeline_version`、`sample_count_16k`、`duration_ms`、`window_count`、`windows[{index,start_ms,end_ms,raw_cosine,score}]`、`created_at`、`cache_key`。**不保存阈值、候选、门控/四分类结果、嵌入张量。**
- **复用**：`--scores-cache-dir` 相同时，先对全部 `source+space` 查缓存；有效缓存直接重建候选。若所有条目命中，则**不加载模型、不导入 torch/audio_io（CPU 路径），不计算参考嵌入**；本机实测 2 个 CC0 查询、4 个 source+space 条目全命中墙钟约 0.9 s（仍会做模型资产与参考文件哈希校验）。任一空间缓存缺失/失效时只对该空间加载模型、只运行缺失空间的 embedding-only 前向（同一次共享前层），已命中空间继续用缓存（可部分命中：如 base 命中、仅 tuned 重算）。
- **失效条件**（任一变化 ⇒ 该 `source+space` 缓存不命中，按原因计数在 `cache.miss_reasons`）：
  1. 缓存 schema/格式或评分公式变化（`cache_schema_version` / `scoring`）；
  2. 前向/窗口契约变化（`pipeline_version` / `preprocessing_contract` / `window_contract`）；
  3. 源文件：resolved 路径变（生成新 key，旧缓存文件保留）；同一路径的 `size_bytes` 或 `mtime_ns` 变（同路径缓存校验失败 ⇒ 重算并**覆盖**同一缓存文件；不额外做内容哈希）；
  4. `space` 或 `embedding_id` 变化；
  5. 模型指纹变化（active dog version、BEATs/狗 manifest/狗 checkpoint/deployment SHA-256、pipeline_version）；
  6. 参考集变化（manifest SHA-256、id/status、参考条目 file/sha256/bytes/duration_seconds、embedding_definition）；manifest 内容变 ⇒ key 变；参考文件被篡改 ⇒ 加载 manifest 时哈希校验直接失败（退出码 2）；
  7. 运行时参数变化（`device`、`batch_size`、`threads`、torch 分发版本）；
  8. 缓存文件损坏/被手改（无效 JSON、schema/cache_key 不符、窗口几何或 `score=(raw+1)/2` 不符）⇒ 视为 miss 并重算覆盖。
- **不使缓存失效**：`low_threshold`、`high_threshold`、`min_interval_ms`、`max_interval_ms`、`max_gap_ms`（它们不进入 identity/key；缓存只存逐窗分数，候选每次按新参数重建）。阈值字段若误入缓存 identity 会被 `validate_cache_identity` 拒绝。
- 写入为同目录临时文件 + `os.replace` 原子替换；同一 key 并发写（同参数）最终内容一致。缓存目录/文件由调用方管理；本工具不自动清理旧缓存。
- 参考音频嵌入不单独缓存：任一空间需要重算时，会解码并前向该参考集一次（多空间合并为一次参考前向），随候选分析完成；缓存只保存查询逐窗分数。

## Phase 0 输出契约（既有命令，保持）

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

## 临时参考集（非正式）与 manifest

- 文件：`model_data/audio_references/temporary-cc0-3-v1.json`（`status=temporary`、`is_official=false`），3 条 CC0 参考：D02 `old-dog-barking-2-s2353.ogg`（13.863687 s, sha256 `f18312a0…8bad`）、D04 `barking-dog-2-s2954.ogg`（18.545063 s, `5663ebf5…df54`）、D10 `dogs-barking-and-crying-1-s1544.ogg`（13.514688 s, `eb54884c…4018`）。`file` 相对 manifest 目录解析（`../audio_samples/dog/…`）；逐条 SHA-256/bytes/duration 见 manifest 与 [README](../../../model_data/audio_references/README.md)。
- 临时参考集**不是**正式 10 条参考；manifest 的 `status/temporary` 与 `is_official` 必须一致，加载时核对；参考文件哈希不改写。正式参考到位后新建 `status=official` 的 manifest 版本并重新校准，旧缓存自动按 reference_fingerprint 失效。
- `segment` 输出 `reference_set.is_official_reference_set=false` 并把临时告警写入 `warnings`；若输入包含参考文件本身会追加重叠告警。

## 数值对拍与稳定性（Phase 0 实测，保留）

- 与上游模型包 `pet_voice`（`BeatsEncoder.encode` + `TunedLinear.encode` + 两个门控 + `TunedLinear.predict`）在相同 16 kHz WAV 上对拍 4 个案例（3/6/1/9 窗，含补零窗与尾部对齐窗）：base/tuned/animal/species/dog4 **最大绝对误差均为 0.0**（batch=全部窗口）。
- base 与 tuned 确实是不同空间：D01 上最大绝对差 0.7121、平均绝对差 0.1439，**禁止混用**。
- batch 大小（1/4/8 vs 全部窗口）带来极小浮点差：base ≤1.10e-6，tuned ≤3.33e-5，概率 ≤2.86e-5；默认 `--batch-size 8`，逐窗结果不随批合并改变。
- 同输入重复推理确定（最大差 ≤1e-7，测试覆盖）。
- 相对上游实现，本包一次前向共享前 6 层：170.24 s / 113 窗的 V2 前向约 16.7 s（RTF≈0.098，约 6.8 窗/秒），详见实验文档。
- 新增 embedding-only 对拍测试：`extract_embeddings_only` 的 base/tuned 与 `extract_embeddings` 最大绝对差 ≤1e-6；不调用门控/四分类头。
- segment 本机 CPU 实测（2 个 CC0 查询 D01+N06、3 条临时参考、base+tuned、batch 8）：冷启动墙钟约 10.9 s（内部 10.2 s；模型加载 1.9 s；参考嵌入 4.9 s；4 个缓存写入）；只改阈值/切分参数再跑墙钟约 0.9 s（内部 0.62 s；4/4 缓存命中；`model_loaded=false`）。
- segment 本机 GPU 实测（2027-01-02，RTX 3050 Laptop 4GB；2 段本地真实视频 9.728s/6 窗、170.24s/113 窗，base+tuned，3 条临时参考，batch 8，冷缓存）：2 个文件 4 个 source+space、31 个候选；整次调用 9.5–11.2 s（含模型加载约 2.68 s、解码/参考嵌入/切分）；170.24s 视频 113 窗前向约 2.02 s（约 55.9 窗/秒，CPU 对照 16.70 s 约 6.8 窗/秒）；`nvidia-smi` 观测显存峰值约 789 MiB / 4096 MiB、GPU 利用率峰值约 91%。改阈值同缓存命中任务不加载模型（4/4 命中）。只证明单任务/本机 POC，不代表多并发生产线吞吐。

## 边界与安全

- 不连接数据库、不启 HTTP 服务、不修改 `services/inference/main.py` 或 API/UI；不写人工标注/计数；不设置正式阈值；不自动发布候选；不读 CSV。
- `torch.load(weights_only=False)` **仅**用于已通过 SHA-256 校验的本地 BEATs checkpoint（`model.py::_load_beats_backbone`）；门控与狗头全部 `weights_only=True`；测试用 AST 静态校验。
- 加载前必须通过 `assets.load_and_verify_assets`（10 项资产 + 配置交叉校验）；模型路径来自受信 manifest，不接受任意权重上传/任意模型目录内容；`segment` 通过 `verified_assets` 复用同一校验结果，不绕过校验。
- 真实视频/音频只读：`analyze`/`pairwise`/`score-refs`/`segment` 直接解码到内存，不落抽音频文件、不复制真实视频进仓库；实验只在 `runtime-data/` 留本地报告/缓存（缓存目录由调用方传入）。真实视频只由 Lead 本地只读验证，不作提交性测试输入。
- 不把模型输出当人工真值；四分类概率仅 Phase 0 辅助证据；segment 完全不使用门控/四分类；base/tuned 相似度不是个体声纹识别。
- 输入/输出中不写密钥、Token、Cookie、真实转写；模型包绝对路径不写入仓库文档。

## 已知限制（请先读）

- **临时参考仅 3 条**（CC0 开放样本，非用户正式 10 条）；样本仅 10 狗/7 非狗、来源单一，不能用于估计真实场景准确率或设定阈值。实测中临时参考下非狗猫叫（N06）在 base/tuned 的映射分约 0.798（high 带）——进一步说明 0.40/0.70 不能直接作为正式阈值；所有候选都只是候选、不自动发布。
- 正式 10 条参考仍缺；`segment` 固定使用参考均值聚合，不支持 `max/top-k/质心`（对照仍用 Phase 0 `score-refs`）；正式参考到位后须新建 manifest 版本并重新校准。
- 默认 0.40/0.70 仅为待校准初值；`band` 是候选均值的摘要，不是自动审核/发布策略；PRD 要求的自动发布/自动丢弃需校准与超管启用，本 CLI 不做。
- `max_gap_ms` 按“保留窗覆盖区间的未覆盖间隙”定义；由于 3 s 窗/1.5 s 步长重叠，单个低分窗若被两侧保留窗覆盖会被隐式桥接（`max_gap_ms=0` 也合并），桥接低分窗不计入候选分数；如需严格按窗口索引不桥接需另行定义规则（当前未提供）。
- 过长切分在最低分窗口的起点/终点边界裁剪候选；重叠的证据窗可能跨过切点（`window_index_start/end` 记录纳入窗口，候选起止以切点裁剪）；极端 `min` 接近 `max` 时可能丢弃切开后不足 `min` 的小段（默认参数不会）。
- 缓存以 `resolved path + size_bytes + mtime_ns` 识别源（不做内容哈希）；同路径同大小且 mtime 被保留的替换可能命中旧缓存（罕见，可删除对应缓存文件或触碰源文件）。参考文件/模型资产使用 SHA-256 强校验。
- 缓存仅存逐窗分数，不含参考嵌入/查询嵌入；任一空间重算时仍需一次参考解码+前向；多空间需重算时合并为一次参考前向。并发进程写同一 key（同参数）内容一致；不提供跨进程锁/清理。
- `sources` 是扁平 `source+space` 列表；同一 source 多空间同时 miss 时 decode/forward 耗时重复计入各条目，不能跨条目相加；`summary.source_count` 含解码失败的文件、`entry_count` 只含成功输出条目；`cache.hits/misses` 统计缓存查询次数（含随后处理失败/被跳过的情况）。
- `segment` 仍通过 `AudioDogModel.load` 加载已校验完整模型包（含门控权重文件；`tuned` 需要狗头尾部），但 embedding-only 方法不调用门控/四分类头、不输出概率；如需“连门控文件都不加载”的最小加载器，后续可另加（当前不影响正确性/输出）。
- 当前仓库提供独立 CPU 与 GPU venv，均不入库；`--device cuda` 即使全缓存命中也会先校验 CUDA；若希望纯 CPU 节点读 GPU 生成的缓存，需显式 `--device cpu`（缓存 key 含 device，CPU/GPU 缓存不互通）。本机 GPU 为 4GB 移动显卡：单任务峰值约 789 MiB 可运行，但并发实例、音频与视频切片/NVENC 共用、模型/其他推理会争用显存与算力；生产线需独立推理进程/队列与并发限额，不能仅依赖 API 内存队列。
- 当前实现一次性把整段波形载入内存，超长音频（>10 分钟）后续需分片流式；真实视频只读验证的耗时见实验文档/Lead 记录。
- 模型包无 LICENSE；狗头/门控权重许可未明（仅在用户授权下用于内部 POC），对外再分发前需澄清；BEATs 代码为 MIT。
- 上游 README 写旧 dog-v1 十折，以 registry 活跃 `dog-v2-beats6-20261209` + manifest + SHA 为准；animal gate 配置版本与 checkpoint 内嵌版本不一致，加载器按 SHA 固定并显式记录（Phase 0 输出；segment 不输出门控配置）。
- 本包不写数据库/audio 表/API/UI；候选写入 `data_audio`、唯一约束与发布审核由 Lead 的 API/后续任务实现。数据库唯一键 `(source,start_ms,end_ms,embedding_space)` 与候选不重叠/可映射字段对应，但 `source` 的受管路径口径（相对/绝对）由 API 统一决定。

## 测试

```powershell
$env:PYTHONPATH = "services\inference"
$env:PYTHONIOENCODING = "utf-8"
runtime-data\audio-poc\venv\Scripts\python.exe -m unittest discover -s services\inference\audio_dog\tests -t services\inference -p "test_*.py"
```

- 2027-01-02 全量：**13 个测试文件 / 145 项通过**（约 58–61 s；CPU venv；权重缺失时模型/CLI 用例自动 skip）。既有 50 项 Phase 0 测试保持不变；新增 95 项：
  - `test_segmentation.py`：窗口毫秒换算、阈值/分档、丢弃/合并/短间隙/最长切开/递归/随机不变量/参数校验；
  - `test_segment_scoring.py`：均值参考评分、映射、与 Phase 0 mean 聚合一致；
  - `test_references.py`：真实临时 manifest 哈希/时长/状态 + 合成 manifest 相对/绝对路径、缺失/篡改/字段矛盾；
  - `test_score_cache.py`：缓存 key/字段、阈值不入 key、源 size/mtime/模型/参考/运行时/契约失效原因、损坏回退、原子覆盖；
  - `test_model_embedding_only.py`：embedding-only 与完整前向一致、base-only/tuned-only、不调用门控/分类头、元数据无门控/四分类；
  - `test_segment_internal.py`：假模型编排、全命中不加载模型、部分空间复用、源/manifest 失效、部分失败/CSV 忽略/告警/CLI parser；
  - `test_segment_cli.py`：真实模型 + 合成 WAV 的 CLI 冷启动/改阈值缓存命中/base-only/源失效/错误码/缺失输入 JSON。
- 不使用真实视频做提交性测试；临时 WAV/缓存只在系统临时目录，测试后清理。真实 CC0 样例验证由上述本机命令/报告完成。

## 入口文档

1. [音频 Phase 0 模型相似度实验](../../../docs/音频Phase0-模型相似度实验.md)（结果/局限/建议）
2. [音频标注 PRD v0.2](../../../docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md) §4.2/§4.3/§4.4/§4.5/§4.7
3. [临时参考集 manifest 与 README](../../../model_data/audio_references/README.md)
4. [model_data/audio_model README](../../../model_data/audio_model/README.md) 与 [THIRD_PARTY_NOTICES](../../../model_data/audio_model/THIRD_PARTY_NOTICES.md)
5. [model_data/audio_samples README](../../../model_data/audio_samples/README.md)（CC0 样例与临时参考说明）
6. [vendor/beats README](vendor/README.md)