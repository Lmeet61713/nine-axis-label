"""音频候选切分编排（音频候选切分 · 2027-01-02）。

模块名：audio_dog.segment
职责：实现 segment 子命令的核心编排：收集文件/文件夹输入（仅媒体后缀、不读 CSV）、加载并校验参考集
      manifest、按 source+space 查询/写入逐窗分数缓存、仅在缓存缺失/失效时加载模型并做 embedding-only
      前向（不计算/输出门控与四分类概率）、用参考集均值余弦相似度逐窗打分、把逐窗映射分交给
      audio_dog.segmentation 生成候选区间、输出 API 友好的 JSON（sources/errors/warnings/timings）。
边界：不访问数据库、不写 audio 表、不改 API/UI、不自动发布候选；不读取真实视频做提交性测试；
      不默认写仓库内缓存目录（--scores-cache-dir 由调用方显式传入）；临时参考集明确标记为非正式。
      缓存命中路径不导入 audio_dog.model / audio_dog.audio_io，也不加载模型（--device cuda 仍先校验可用性）。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2-§4.4/§4.7；audio_dog.cli、audio_dog.segmentation、
      audio_dog.references、audio_dog.score_cache、audio_dog.scoring
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import importlib.metadata as importlib_metadata
import os
from pathlib import Path
import platform
import time
from typing import Any, Callable, Mapping, Sequence

import numpy as np

from . import __version__
from .assets import (
    DEFAULT_MODEL_DIR,
    VerifiedAssets,
    display_path,
    load_and_verify_assets,
)
from .contracts import (
    BASE_EMBEDDING_ID,
    EMBEDDING_ONLY_PIPELINE_VERSION,
    FEATURE_DIM,
    HOP_SAMPLES,
    HOP_SECONDS,
    PREPROCESSING_CONTRACT,
    SAMPLE_RATE_HZ,
    TUNED_EMBEDDING_ID,
    WINDOW_SAMPLES,
    WINDOW_SECONDS,
)
from .references import (
    REFERENCE_EMBEDDING_DEFINITION,
    ReferenceSet,
    TEMPORARY_REFERENCE_WARNING,
    load_reference_manifest,
)
from .score_cache import (
    CACHE_INVALIDATION_CONDITIONS,
    CACHE_SCHEMA_VERSION,
    CacheLookup,
    SourceFingerprint,
    load_score_cache,
    source_fingerprint,
    write_score_cache,
)
from .scoring import clip_embedding_from_windows, mean_reference_window_scores
from .segmentation import (
    CANDIDATE_SCORE_RULE,
    SegmentationPolicy,
    WindowScore,
    build_candidates,
    scored_windows_from_plan,
    window_times_from_plan,
)


SEGMENT_SCHEMA = "audio_dog.segment.v1"
SEGMENT_SCHEMA_VERSION = 1
SEGMENT_TASK = "audio-segment-candidates"
TOOL_NAME = "audio_dog"
SCORE_ROUNDING_DIGITS = 8
DEFAULT_REFERENCES_MANIFEST = "model_data/audio_references/temporary-cc0-3-v1.json"

# 需求指定：输入仅文件/文件夹，递归扫描这些媒体后缀；不读取 CSV 或其他文档。
SEGMENT_MEDIA_SUFFIXES = frozenset({
    ".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v",
    ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac",
})

WINDOW_CONTRACT: dict[str, Any] = {
    "sample_rate_hz": SAMPLE_RATE_HZ,
    "window_seconds": WINDOW_SECONDS,
    "hop_seconds": HOP_SECONDS,
    "window_samples": WINDOW_SAMPLES,
    "hop_samples": HOP_SAMPLES,
    "short_audio": "zero-pad right to 3 s",
    "tail_window": "append tail-aligned window when last regular start != n - window",
    "window_timing": "window [start_ms, end_ms) is the source-covered range; regular 3 s windows stay 3000 ms wide after integer-ms rounding",
    "millisecond_rounding": "nearest ms (half-up); end clamped to source end; total duration at least 1 ms",
}

SCORING_CONTRACT: dict[str, Any] = {
    "reference_embedding_definition": REFERENCE_EMBEDDING_DEFINITION,
    "per_reference_similarity": "s_i = cos(L2_normalize(query_window_embedding), L2_normalize(reference_clip_embedding_i))",
    "reference_aggregation": "mean",
    "raw_cosine": "S = mean_i(s_i) (kept in score cache only; not written to candidates or database)",
    "mapped_window_score": "score = (S + 1) / 2 in [0, 1]",
    "candidate_score": "arithmetic mean of mapped window scores of the retained windows assigned to the candidate",
    "spaces_separate": True,
    "gates_or_4class_used": False,
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _round_float(value: float, digits: int = 6) -> float:
    return round(float(value), digits)


def _distribution_version(name: str) -> str | None:
    try:
        return importlib_metadata.version(name)
    except importlib_metadata.PackageNotFoundError:
        return None


def _add_warning(warnings: list[str], message: str) -> None:
    if message not in warnings:
        warnings.append(message)


def normalize_device(device: object) -> str:
    """只允许 cpu / cuda（大小写与首尾空白容错）；其他设备直接报错。"""
    if not isinstance(device, str):
        raise ValueError(f"--device must be 'cpu' or 'cuda', got {device!r}")
    value = device.strip().lower()
    if value not in ("cpu", "cuda"):
        raise ValueError(f"--device must be 'cpu' or 'cuda', got {device!r}")
    return value


def ensure_device_available(device: str) -> None:
    """cuda 请求先校验可用性（不加载模型）；不可用时给出明确错误。cpu 无需检查。"""
    if device != "cuda":
        return
    try:
        import torch
    except ImportError as exc:  # pragma: no cover - 取决于环境
        raise ValueError("CUDA was requested but PyTorch is not installed in this Python environment") from exc
    if not torch.cuda.is_available():
        raise ValueError(
            "CUDA was requested but is not available in this Python environment "
            f"(torch {torch.__version__}, torch.version.cuda={getattr(torch.version, 'cuda', None)!r}); use --device cpu or a CUDA-enabled venv"
        )


def parse_spaces(value: object) -> tuple[str, ...]:
    """解析 --spaces：支持 base / tuned / base,tuned（或序列）；去空白、拒绝空值与重复，保持给定顺序。"""
    if isinstance(value, str):
        raw = [part.strip().lower() for part in value.split(",")]
    elif isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        raw = [str(part).strip().lower() for part in value]
    else:
        raise ValueError(f"--spaces must be 'base', 'tuned' or 'base,tuned', got {value!r}")
    if not raw or any(not part for part in raw):
        raise ValueError("--spaces must be 'base', 'tuned' or 'base,tuned'")
    spaces: list[str] = []
    for part in raw:
        if part not in ("base", "tuned"):
            raise ValueError(f"unknown embedding space {part!r}; expected 'base' and/or 'tuned'")
        if part in spaces:
            raise ValueError(f"duplicate embedding space {part!r} in --spaces")
        spaces.append(part)
    return tuple(spaces)


@dataclass(frozen=True)
class SegmentRequest:
    """segment 一次调用的输入参数；由 CLI 组装，也可供测试直接调用。"""

    inputs: tuple[str, ...]
    references_manifest: str = DEFAULT_REFERENCES_MANIFEST
    spaces: tuple[str, ...] | str = ("base", "tuned")
    low_threshold: float = 0.40
    high_threshold: float = 0.70
    min_interval_ms: int = 3000
    max_interval_ms: int = 30000
    max_gap_ms: int = 0
    scores_cache_dir: str | None = None
    device: str = "cpu"
    batch_size: int = 8
    threads: int | None = None
    model_dir: str | None = None


def collect_segment_inputs(raw_inputs: Sequence[str]) -> tuple[list[Path], list[dict[str, Any]]]:
    """展开文件/文件夹输入；目录递归仅收媒体后缀（不读 CSV），显式非媒体输入记错误。

    返回 (按输入顺序去重的媒体文件列表, 输入级错误列表)。错误不抛异常，由调用方汇总到 JSON errors。
    """
    collected: list[Path] = []
    errors: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(path: Path) -> None:
        try:
            key = os.path.normcase(str(path.resolve()))
        except OSError:
            key = str(path).lower()
        if key in seen:
            return
        seen.add(key)
        collected.append(path)

    for raw in raw_inputs:
        path = Path(raw)
        if path.is_dir():
            try:
                candidates = sorted(
                    (item for item in path.rglob("*") if item.is_file() and item.suffix.lower() in SEGMENT_MEDIA_SUFFIXES),
                    key=lambda item: str(item).lower(),
                )
            except OSError as exc:
                errors.append({"source": display_path(path), "space": None, "code": "INPUT_UNREADABLE", "message": f"cannot scan directory {raw}: {exc}"})
                continue
            if not candidates:
                errors.append({
                    "source": display_path(path),
                    "space": None,
                    "code": "NO_MEDIA_FILES",
                    "message": f"directory contains no supported audio/video files (CSV and other extensions are ignored): {raw}",
                })
                continue
            for candidate in candidates:
                add(candidate)
        elif path.is_file():
            if path.suffix.lower() not in SEGMENT_MEDIA_SUFFIXES:
                errors.append({
                    "source": display_path(path),
                    "space": None,
                    "code": "UNSUPPORTED_INPUT",
                    "message": f"unsupported input suffix {path.suffix!r}; supported media suffixes: {', '.join(sorted(SEGMENT_MEDIA_SUFFIXES))} (CSV is never read)",
                })
                continue
            add(path)
        else:
            errors.append({
                "source": str(raw),
                "space": None,
                "code": "INPUT_NOT_FOUND",
                "message": f"input path does not exist: {raw}",
            })
    return collected, errors


def build_model_fingerprint(assets: VerifiedAssets) -> dict[str, Any]:
    """用于缓存失效的模型指纹（仅 embedding 相关资产；不包含门控/四分类头）。"""
    return {
        "package_name": assets.deployment.get("package_name"),
        "active_dog_version": assets.dog_version,
        "active_dog_head_type": assets.dog_manifest.get("head_type"),
        "active_dog_fold_count": assets.dog_manifest.get("fold_count"),
        "shared_beats_sha256": assets.beats_sha256,
        "dog_manifest_sha256": assets.dog_manifest_sha256,
        "dog_checkpoint_sha256": assets.dog_checkpoint_sha256,
        "deployment_config_sha256": assets.files["deployment_config"].sha256,
        "embedding_ids": {"base": BASE_EMBEDDING_ID, "tuned": TUNED_EMBEDDING_ID},
        "preprocessing_contract": PREPROCESSING_CONTRACT,
        "pipeline_version": EMBEDDING_ONLY_PIPELINE_VERSION,
    }


def build_model_metadata(
    assets: VerifiedAssets,
    *,
    device: str,
    loaded: bool,
    batch_size: int,
    threads: int | None,
    torch_version: str | None,
    torch_num_threads: int | None,
) -> dict[str, Any]:
    """segment 输出的最小模型元数据：只有 embedding 空间/资产哈希/运行环境，不含门控配置与阈值。"""
    return {
        "embedding_only": True,
        "loaded": bool(loaded),
        "package_name": assets.deployment.get("package_name"),
        "active_dog_version": assets.dog_version,
        "active_dog_head": {
            "version": assets.dog_version,
            "head_type": assets.dog_manifest.get("head_type"),
            "fold_count": assets.dog_manifest.get("fold_count"),
            "manifest_sha256": assets.dog_manifest_sha256,
            "checkpoint_sha256": assets.dog_checkpoint_sha256,
        },
        "embedding_spaces": {
            "base": {"id": BASE_EMBEDDING_ID, "dimension": FEATURE_DIM},
            "tuned": {"id": TUNED_EMBEDDING_ID, "dimension": FEATURE_DIM},
        },
        "preprocessing": {
            "sample_rate_hz": SAMPLE_RATE_HZ,
            "window_seconds": WINDOW_SECONDS,
            "hop_seconds": HOP_SECONDS,
            "feature_dim": FEATURE_DIM,
            "preprocessing_contract": PREPROCESSING_CONTRACT,
        },
        "hashes": {
            "shared_beats_sha256": assets.beats_sha256,
            "dog_manifest_sha256": assets.dog_manifest_sha256,
            "dog_checkpoint_sha256": assets.dog_checkpoint_sha256,
            "deployment_config_sha256": assets.files["deployment_config"].sha256,
        },
        "pipeline_version": EMBEDDING_ONLY_PIPELINE_VERSION,
        "runtime": {
            "device": device,
            "torch_version": torch_version,
            "torch_num_threads": torch_num_threads,
            "python_version": platform.python_version(),
            "threads_requested": threads,
            "batch_size": batch_size,
        },
        "note": "segment 只运行 base/tuned embedding 前向；不计算或输出动物门控、物种门控、四分类概率，也不应用模型包参考阈值。",
    }


def _runtime_identity(*, device: str, batch_size: int, threads: int | None, torch_version: str | None) -> dict[str, Any]:
    return {"device": device, "batch_size": batch_size, "threads": threads, "torch_version": torch_version}


def _cache_identity(
    *,
    fingerprint: SourceFingerprint,
    space: str,
    model_fingerprint: Mapping[str, Any],
    reference_set: ReferenceSet,
    runtime_identity: Mapping[str, Any],
) -> dict[str, Any]:
    embedding_id = BASE_EMBEDDING_ID if space == "base" else TUNED_EMBEDDING_ID
    return {
        "cache_schema_version": CACHE_SCHEMA_VERSION,
        "source": fingerprint.identity(),
        "space": space,
        "embedding_id": embedding_id,
        "model_fingerprint": dict(model_fingerprint),
        "reference_fingerprint": reference_set.fingerprint(),
        "runtime": dict(runtime_identity),
        "preprocessing_contract": PREPROCESSING_CONTRACT,
        "window_contract": dict(WINDOW_CONTRACT),
        "scoring": dict(SCORING_CONTRACT),
        "pipeline_version": EMBEDDING_ONLY_PIPELINE_VERSION,
    }


def _runtime_after_load(model: Any, *, device: str, threads: int | None, torch_version: str | None) -> dict[str, Any]:
    resolved_version = torch_version
    num_threads: int | None = None
    metadata = getattr(model, "metadata", None)
    if isinstance(metadata, dict) and isinstance(metadata.get("runtime"), dict):
        runtime = metadata["runtime"]
        resolved_version = runtime.get("torch_version", resolved_version)
        num_threads = runtime.get("torch_num_threads", num_threads)
    if num_threads is None:
        try:
            import torch

            resolved_version = getattr(torch, "__version__", resolved_version)
            num_threads = int(torch.get_num_threads())
        except Exception:
            pass
    return {
        "device": device,
        "torch_version": resolved_version,
        "torch_num_threads": num_threads,
        "python_version": platform.python_version(),
        "threads_requested": threads,
    }


def _default_model_loader(assets: VerifiedAssets, *, device: str, threads: int | None) -> Any:
    """延迟导入 torch/model：仅缓存缺失、真正需要 embedding 前向时调用。"""
    from .model import AudioDogModel

    if threads is not None:
        import torch

        torch.set_num_threads(threads)
    return AudioDogModel.load(assets.model_dir, device=device, verified_assets=assets)


def _candidate_dicts(
    *,
    source_display: str,
    space: str,
    embedding_id: str,
    windows: Sequence[WindowScore],
    policy: SegmentationPolicy,
) -> tuple[list[dict[str, Any]], float]:
    started = time.perf_counter()
    candidates = build_candidates(windows, policy)
    elapsed = time.perf_counter() - started
    payload = [
        {
            "source": source_display,
            "embedding_space": space,
            "embedding_id": embedding_id,
            **candidate.to_dict(score_digits=SCORE_ROUNDING_DIGITS),
        }
        for candidate in candidates
    ]
    return payload, elapsed


def run_segment(
    request: SegmentRequest,
    *,
    model_loader: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """执行一次候选切分并返回可 JSON 序列化的结果字典；不写文件（CLI 负责 --out）。

    model_loader 可注入用于测试（签名 (assets, *, device, threads) -> 模型）；真实调用时使用
    AudioDogModel.load(..., verified_assets=assets)。全部缓存命中时不会调用 model_loader。
    """
    started_at = time.perf_counter()
    spaces = parse_spaces(request.spaces)
    policy = SegmentationPolicy(
        low_threshold=request.low_threshold,
        high_threshold=request.high_threshold,
        min_interval_ms=request.min_interval_ms,
        max_interval_ms=request.max_interval_ms,
        max_gap_ms=request.max_gap_ms,
    ).validate()
    device = normalize_device(request.device)
    if isinstance(request.batch_size, bool) or not isinstance(request.batch_size, int) or request.batch_size <= 0:
        raise ValueError(f"--batch-size must be a positive integer, got {request.batch_size!r}")
    batch_size = int(request.batch_size)
    if request.threads is not None and (isinstance(request.threads, bool) or not isinstance(request.threads, int) or request.threads <= 0):
        raise ValueError(f"--threads must be a positive integer, got {request.threads!r}")
    threads = None if request.threads is None else int(request.threads)
    # 即使全部缓存命中，--device cuda 也先校验可用性，避免静默接受不可用设备。
    ensure_device_available(device)

    model_dir = Path(request.model_dir).resolve() if request.model_dir else DEFAULT_MODEL_DIR
    cache_dir = Path(request.scores_cache_dir).resolve() if request.scores_cache_dir else None
    cache_enabled = cache_dir is not None

    warnings: list[str] = []
    errors: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []
    cache_stats: dict[str, Any] = {"hits": 0, "misses": 0, "writes": 0, "miss_reasons": {}}

    # 1) 输入收集（文件/文件夹；不读 CSV）；部分路径错误进入 errors 不中断。
    sources, input_errors = collect_segment_inputs(request.inputs)
    errors.extend(input_errors)

    # 2) 参考集清单：校验哈希/状态；这是配置级依赖，失败直接抛错（CLI 退出码 2）。
    reference_set = load_reference_manifest(request.references_manifest)
    if reference_set.is_temporary:
        _add_warning(warnings, reference_set.warning or TEMPORARY_REFERENCE_WARNING)

    # 3) 校验模型资产（不加载 torch 权重）→ 模型指纹/元数据与缓存 key 基础。
    assets = load_and_verify_assets(model_dir)
    model_fingerprint = build_model_fingerprint(assets)
    torch_version = _distribution_version("torch")
    runtime_identity = _runtime_identity(device=device, batch_size=batch_size, threads=threads, torch_version=torch_version)

    # 4) 先对所有 source+space 做缓存查询（不加载模型），确定真正需要前向的空间。
    source_records: list[dict[str, Any]] = []
    reference_paths = {os.path.normcase(str(ref.path.resolve())) for ref in reference_set.references}
    overlap_sources: list[str] = []
    for source in sources:
        try:
            fingerprint = source_fingerprint(source)
        except OSError as exc:
            errors.append({
                "source": display_path(source),
                "space": None,
                "code": "SOURCE_UNREADABLE",
                "message": f"cannot stat input file: {type(exc).__name__}: {exc}",
            })
            continue
        source_display = display_path(source)
        if fingerprint.canonical_path in reference_paths:
            overlap_sources.append(source_display)
        contexts: list[dict[str, Any]] = []
        for space in spaces:
            embedding_id = BASE_EMBEDDING_ID if space == "base" else TUNED_EMBEDDING_ID
            identity = _cache_identity(
                fingerprint=fingerprint,
                space=space,
                model_fingerprint=model_fingerprint,
                reference_set=reference_set,
                runtime_identity=runtime_identity,
            )
            context: dict[str, Any] = {
                "space": space,
                "embedding_id": embedding_id,
                "identity": identity,
                "hit": False,
                "reason": "cache_disabled",
                "cache_path": None,
                "lookup_seconds": 0.0,
                "windows": None,
                "raw_cosines": None,
                "sample_count_16k": None,
                "duration_ms": None,
            }
            if cache_enabled:
                lookup_started = time.perf_counter()
                lookup: CacheLookup = load_score_cache(cache_dir, identity)
                context["lookup_seconds"] = time.perf_counter() - lookup_started
                context["cache_path"] = lookup.path
                context["hit"] = lookup.hit
                context["reason"] = lookup.reason
                if lookup.hit:
                    cache_stats["hits"] += 1
                    context["windows"] = lookup.windows
                    context["raw_cosines"] = lookup.raw_cosines
                    context["sample_count_16k"] = lookup.sample_count_16k
                    context["duration_ms"] = lookup.duration_ms
                else:
                    cache_stats["misses"] += 1
                    cache_stats["miss_reasons"][lookup.reason] = cache_stats["miss_reasons"].get(lookup.reason, 0) + 1
            contexts.append(context)
        source_records.append({"path": source, "display": source_display, "fingerprint": fingerprint, "contexts": contexts})

    if overlap_sources:
        _add_warning(
            warnings,
            f"{len(overlap_sources)} reference file(s) also appear in segment inputs; overlap inflates similarity and should be excluded for evaluation",
        )

    # 5) 延迟加载模型/参考嵌入：只有真正解码成功且存在 miss 空间时才加载，且一次调用只加载一次。
    loader = model_loader or _default_model_loader
    model: Any | None = None
    model_load_seconds = 0.0
    reference_stacks: dict[str, np.ndarray] = {}
    reference_embedding_seconds = 0.0
    needed_reference_spaces = [
        space
        for space in spaces
        if any(not context["hit"] for record in source_records for context in record["contexts"] if context["space"] == space)
    ]

    def ensure_reference_stacks() -> None:
        nonlocal reference_embedding_seconds
        pending = [space for space in needed_reference_spaces if space not in reference_stacks]
        if not pending:
            return
        from .audio_io import decode_audio

        started = time.perf_counter()
        rows: dict[str, list[np.ndarray]] = {space: [] for space in pending}
        for reference in reference_set.references:
            decoded_reference = decode_audio(reference.path)
            ref_result = model.extract_embeddings_only(decoded_reference.waveform, batch_size=batch_size, spaces=tuple(pending))
            for space in pending:
                rows[space].append(clip_embedding_from_windows(ref_result.embeddings(space)))
        elapsed = time.perf_counter() - started
        for space in pending:
            reference_stacks[space] = np.stack(rows[space], axis=0)
        reference_embedding_seconds += elapsed

    def cached_entry(record: dict[str, Any], context: dict[str, Any]) -> dict[str, Any]:
        """从有效缓存重建一个 source+space 条目：只做候选切分，不导入/加载模型，不做解码。"""
        source_display = record["display"]
        space = context["space"]
        candidates, segment_seconds = _candidate_dicts(
            source_display=source_display,
            space=space,
            embedding_id=context["embedding_id"],
            windows=context["windows"],
            policy=policy,
        )
        lookup_seconds = float(context["lookup_seconds"])
        return {
            "source": source_display,
            "source_path": record["fingerprint"].resolved_path,
            "space": space,
            "embedding_space": space,
            "embedding_id": context["embedding_id"],
            "duration_ms": int(context["duration_ms"]),
            "sample_count_16k": int(context["sample_count_16k"]),
            "window_count": len(context["windows"]),
            "candidates": candidates,
            "candidate_count": len(candidates),
            "timings": {
                "cache_lookup_seconds": _round_float(lookup_seconds),
                "segmentation_seconds": _round_float(segment_seconds),
                "total_source_seconds": _round_float(lookup_seconds + segment_seconds),
            },
            "cache_hit": True,
            "cache_file": str(context["cache_path"]),
            "cache_lookup_reason": "ok",
        }

    for record in source_records:
        source_display = record["display"]
        contexts: list[dict[str, Any]] = record["contexts"]
        hit_contexts = [context for context in contexts if context["hit"]]
        miss_contexts = [context for context in contexts if not context["hit"]]

        # 全部命中：不导入 model/audio_io，不加载模型，直接从缓存重建候选。
        if not miss_contexts:
            entries.extend(cached_entry(record, context) for context in hit_contexts)
            continue

        source_started = time.perf_counter()
        from .audio_io import decode_audio

        decode_started = time.perf_counter()
        try:
            decoded = decode_audio(record["path"])
        except Exception as exc:  # 单个源解码失败不中断整批
            errors.append({
                "source": source_display,
                "space": None,
                "code": "DECODE_FAILED",
                "message": f"{type(exc).__name__}: {exc}",
            })
            # 已命中的空间仍可从缓存返回；未命中空间跳过（errors 已记录）。
            entries.extend(cached_entry(record, context) for context in hit_contexts)
            continue
        decode_seconds = time.perf_counter() - decode_started
        sample_count = int(decoded.waveform.shape[0])

        if model is None:
            load_started = time.perf_counter()
            try:
                model = loader(assets, device=device, threads=threads)
            except AssertionError:
                raise
            except Exception as exc:
                raise ValueError(f"failed to load embedding model: {type(exc).__name__}: {exc}") from exc
            model_load_seconds = time.perf_counter() - load_started
        missing_spaces = tuple(context["space"] for context in miss_contexts)
        try:
            result = model.extract_embeddings_only(decoded.waveform, batch_size=batch_size, spaces=missing_spaces)
            result_plan = tuple(result.plan)
            if not result_plan or int(result_plan[0].source_samples) != sample_count:
                raise ValueError("embedding-only forward returned a window plan inconsistent with the decoded waveform")
            window_times = window_times_from_plan(result_plan)
            if len(window_times) == 0:
                raise ValueError("embedding-only forward returned no windows")
        except Exception as exc:
            errors.append({
                "source": source_display,
                "space": None,
                "code": "FORWARD_FAILED",
                "message": f"{type(exc).__name__}: {exc}",
            })
            entries.extend(cached_entry(record, context) for context in hit_contexts)
            continue
        duration_ms = int(window_times[-1].end_ms)

        # 先输出已命中的空间（无需等待 miss 空间评分）。
        entries.extend(cached_entry(record, context) for context in hit_contexts)

        # 参考嵌入是配置级依赖：任一参考解码/前向失败都视为致命配置错误（退出码 2），不混入单文件 errors。
        try:
            ensure_reference_stacks()
        except Exception as exc:
            raise ValueError(f"failed to compute reference embeddings: {type(exc).__name__}: {exc}") from exc

        for context in miss_contexts:
            space = context["space"]
            try:
                reference_stack = reference_stacks[space]
                embeddings = result.embeddings(space)
                score_started = time.perf_counter()
                scored = mean_reference_window_scores(embeddings, reference_stack)
                score_seconds = time.perf_counter() - score_started
                raw_values = [float(value) for value in scored["raw_mean"]]
                mapped_values = [float(value) for value in scored["score"]]
                if len(mapped_values) != len(window_times):
                    raise ValueError(f"window score count mismatch: {len(mapped_values)} vs {len(window_times)}")
                windows = list(scored_windows_from_plan(result_plan, mapped_values))
                candidates, segment_seconds = _candidate_dicts(
                    source_display=source_display,
                    space=space,
                    embedding_id=context["embedding_id"],
                    windows=windows,
                    policy=policy,
                )
                cache_file: str | None = None
                cache_write_seconds = 0.0
                if cache_enabled:
                    write_started = time.perf_counter()
                    try:
                        target = write_score_cache(
                            cache_dir,
                            identity=context["identity"],
                            sample_count_16k=sample_count,
                            raw_cosines=raw_values,
                            scores=mapped_values,
                            display_path_value=source_display,
                            resolved_path_value=record["fingerprint"].resolved_path,
                        )
                    except Exception as exc:
                        _add_warning(warnings, f"failed to write score cache for {source_display} [{space}]: {type(exc).__name__}: {exc}")
                    else:
                        cache_file = str(target)
                        cache_stats["writes"] += 1
                    cache_write_seconds = time.perf_counter() - write_started
                timings: dict[str, Any] = {
                    "cache_lookup_seconds": _round_float(context["lookup_seconds"]),
                    "decode_seconds": _round_float(decode_seconds),
                    **{key: value for key, value in result.timings.items()},
                    "reference_scoring_seconds": _round_float(score_seconds),
                    "cache_write_seconds": _round_float(cache_write_seconds),
                    "segmentation_seconds": _round_float(segment_seconds),
                    "total_source_seconds": _round_float(time.perf_counter() - source_started),
                }
                entries.append({
                    "source": source_display,
                    "source_path": record["fingerprint"].resolved_path,
                    "space": space,
                    "embedding_space": space,
                    "embedding_id": context["embedding_id"],
                    "duration_ms": duration_ms,
                    "sample_count_16k": sample_count,
                    "window_count": len(windows),
                    "candidates": candidates,
                    "candidate_count": len(candidates),
                    "timings": timings,
                    "cache_hit": False,
                    "cache_file": cache_file,
                    "cache_lookup_reason": context["reason"],
                })
            except Exception as exc:
                errors.append({
                    "source": source_display,
                    "space": space,
                    "code": "SCORE_FAILED",
                    "message": f"{type(exc).__name__}: {exc}",
                })
                continue

    model_loaded = model is not None
    if model_loaded:
        runtime = _runtime_after_load(model, device=device, threads=threads, torch_version=torch_version)
    else:
        runtime = {
            "device": device,
            "torch_version": torch_version,
            "torch_num_threads": None,
            "python_version": platform.python_version(),
            "threads_requested": threads,
        }
    model_metadata = build_model_metadata(
        assets,
        device=device,
        loaded=model_loaded,
        batch_size=batch_size,
        threads=threads,
        torch_version=runtime["torch_version"],
        torch_num_threads=runtime["torch_num_threads"],
    )

    elapsed_seconds = time.perf_counter() - started_at
    candidate_count = sum(int(entry["candidate_count"]) for entry in entries)
    cache_block = {
        "enabled": cache_enabled,
        "dir": str(cache_dir) if cache_dir is not None else None,
        "schema_version": CACHE_SCHEMA_VERSION,
        "hits": cache_stats["hits"],
        "misses": cache_stats["misses"],
        "writes": cache_stats["writes"],
        "miss_reasons": dict(sorted(cache_stats["miss_reasons"].items())),
        "invalidation_conditions": list(CACHE_INVALIDATION_CONDITIONS),
    }
    payload: dict[str, Any] = {
        "schema": SEGMENT_SCHEMA,
        "schema_version": SEGMENT_SCHEMA_VERSION,
        "ok": not errors,
        "tool": {"name": TOOL_NAME, "version": __version__, "task": SEGMENT_TASK},
        "command": "segment",
        "generated_at": _now_iso(),
        "parameters": {
            "inputs": list(request.inputs),
            "spaces": list(spaces),
            "low_threshold": float(request.low_threshold),
            "high_threshold": float(request.high_threshold),
            "min_interval_ms": int(request.min_interval_ms),
            "max_interval_ms": int(request.max_interval_ms),
            "max_gap_ms": int(request.max_gap_ms),
            "references_manifest": reference_set.manifest_display_path,
            "scores_cache_dir": str(cache_dir) if cache_dir is not None else None,
            "device": device,
            "batch_size": batch_size,
            "threads": threads,
            "model_dir": display_path(assets.model_dir),
            "window_seconds": WINDOW_SECONDS,
            "hop_seconds": HOP_SECONDS,
            "score_definition": "window score = (mean_i cosine(query_window, reference_clip_embedding_i) + 1) / 2; candidate score = mean of included window scores",
            "score_rounding_decimals": SCORE_ROUNDING_DIGITS,
            "auto_publish": False,
            "formal_thresholds": False,
        },
        "scoring": {
            "reference_embedding_definition": REFERENCE_EMBEDDING_DEFINITION,
            "per_reference_similarity": "s_i = cos(L2_normalize(query_window_embedding), L2_normalize(reference_clip_embedding_i))",
            "reference_aggregation": "mean",
            "raw_cosine": "S = mean_i(s_i); raw cosine is kept only in the score cache (raw_cosine field), not in candidates or database",
            "mapped_window_score": "score = (S + 1) / 2 in [0, 1]",
            "candidate_score_definition": CANDIDATE_SCORE_RULE,
            "score_rounding_decimals": SCORE_ROUNDING_DIGITS,
            "spaces_separate": True,
            "gates_or_4class_used": False,
            "reference_count": reference_set.count,
            "auto_publish": False,
        },
        "segmentation": policy.describe(),
        "model": model_metadata,
        "reference_set": reference_set.to_dict(),
        "cache": cache_block,
        "reference_embeddings": {
            "computed_spaces": [space for space in spaces if space in reference_stacks],
            "total_seconds": _round_float(reference_embedding_seconds),
        },
        "warnings": list(warnings),
        "sources": entries,
        "errors": list(errors),
        "summary": {
            "input_count": len(request.inputs),
            "source_count": len(source_records),
            "entry_count": len(entries),
            "candidate_count": candidate_count,
            "cache_hits": cache_stats["hits"],
            "cache_misses": cache_stats["misses"],
            "cache_writes": cache_stats["writes"],
            "error_count": len(errors),
            "warning_count": len(warnings),
        },
        "model_loaded": model_loaded,
        "model_load_seconds": _round_float(model_load_seconds, 4),
        "elapsed_seconds": _round_float(elapsed_seconds, 4),
    }
    return payload


__all__ = [
    "DEFAULT_REFERENCES_MANIFEST",
    "SCORE_ROUNDING_DIGITS",
    "SCORING_CONTRACT",
    "SEGMENT_MEDIA_SUFFIXES",
    "SEGMENT_SCHEMA",
    "SEGMENT_SCHEMA_VERSION",
    "SEGMENT_TASK",
    "SegmentRequest",
    "WINDOW_CONTRACT",
    "build_model_fingerprint",
    "build_model_metadata",
    "collect_segment_inputs",
    "ensure_device_available",
    "normalize_device",
    "parse_spaces",
    "run_segment",
]
