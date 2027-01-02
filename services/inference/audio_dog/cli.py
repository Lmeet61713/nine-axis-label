"""音频狗声嵌入/相似度 CLI（音频 Phase 0 模型相似度实验）。

模块名：audio_dog.cli
职责：提供可复跑的 ``verify-assets``、``analyze``、``pairwise``、``score-refs`` 子命令；
     输出 JSON/JSONL、可选 CSV，记录模型哈希、逐窗嵌入/概率与分阶段耗时；支持临时参考集标记与重叠告警。
      另提供 ``segment`` 子命令：embedding-only 相似度 + 固定候选规则，输出 API 友好的候选 JSON 与可选逐窗分数缓存。
边界：纯本地 CLI；不访问数据库、不起 HTTP 服务、不修改 services/inference/main.py；
     不设置正式阈值、不写人工标注、不把真实视频/音频复制进仓库；临时参考集明确标记为非正式。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import sys
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np

from . import __version__
from .assets import (
    DEFAULT_MODEL_DIR,
    AssetValidationError,
    display_path,
    load_and_verify_assets,
)
from .contracts import ANIMAL_LABELS, DOG_LABELS, SPECIES_LABELS
from .scoring import (
    aggregate_reference_scores,
    clip_embedding_from_windows,
    pairwise_analysis,
    summarize_reference_scores,
)


TOOL_NAME = "audio_dog"
TOOL_TASK = "audio-phase0-dog-embedding"
REFERENCE_EMBEDDING_DEFINITION = "clip_embedding = L2_normalize(mean_i(L2_normalize(window_embedding_i)))"
PAIRWISE_EMBEDDING_DEFINITION = (
    "clip cosine = dot(clip_embedding_a, clip_embedding_b); "
    "window_* = mean/max over all cross-window cosine pairs of L2-normalized window embeddings"
)
TEMPORARY_REFERENCE_NOTE = (
    "临时参考集仅用于 Phase 0 管线验证；不是用户提供的正式 10 条参考音频，不得用于阈值校准或验收。"
)


class CliError(ValueError):
    """CLI 参数/输入错误。"""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _info(message: str) -> None:
    print(f"audio_dog: {message}", file=sys.stderr)


def _round_float(value: float, digits: int = 8) -> float:
    return round(float(value), digits)


def _round_list(values: Sequence[float], digits: int = 8) -> list[float]:
    return [round(float(value), digits) for value in values]


def _tool_info() -> dict[str, str]:
    return {"name": TOOL_NAME, "version": __version__, "task": TOOL_TASK}


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def _emit_json(payload: dict[str, Any], out: str | None) -> None:
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if out in (None, "-"):
        sys.stdout.write(text)
        sys.stdout.flush()
        return
    target = Path(out)
    _write_text(target, text)
    _info(f"wrote {display_path(target)}")


def _emit_jsonl(records: Sequence[dict[str, Any]], out: str | None) -> None:
    lines = [json.dumps(record, ensure_ascii=False) for record in records]
    text = "\n".join(lines) + ("\n" if lines else "")
    if out in (None, "-"):
        sys.stdout.write(text)
        sys.stdout.flush()
        return
    target = Path(out)
    _write_text(target, text)
    _info(f"wrote {display_path(target)} ({len(lines)} JSONL records)")


def _write_csv(path: str, fieldnames: Sequence[str], rows: Sequence[dict[str, Any]]) -> None:
    import csv

    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(fieldnames), extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    _info(f"wrote {display_path(target)} ({len(rows)} rows)")


def _collect_inputs(raw_inputs: Sequence[str], *, description: str = "inputs") -> list[Path]:
    """展开文件/目录参数；目录只收音频/视频后缀，显式文件原样接受并去重。"""
    from .audio_io import MEDIA_SUFFIXES

    collected: list[Path] = []
    seen: set[str] = set()
    for raw in raw_inputs:
        path = Path(raw)
        if path.is_dir():
            candidates = sorted(item for item in path.rglob("*") if item.is_file() and item.suffix.lower() in MEDIA_SUFFIXES)
            if not candidates:
                raise CliError(f"directory contains no supported audio/video files: {raw}")
        elif path.is_file():
            candidates = [path]
        else:
            raise FileNotFoundError(f"{description} file does not exist: {raw}")
        for candidate in candidates:
            key = str(candidate.resolve()).lower()
            if key in seen:
                continue
            seen.add(key)
            collected.append(candidate)
    if not collected:
        raise CliError(f"no {description} provided")
    return collected


def _load_model(args: argparse.Namespace):
    """延迟导入 torch/model，加载并校验仓库模型；返回 (model, load_seconds)。"""
    from .model import AudioDogModel

    if args.threads is not None:
        if args.threads <= 0:
            raise CliError("--threads must be a positive integer")
        import torch

        torch.set_num_threads(args.threads)
    model_dir = Path(args.model_dir).resolve() if args.model_dir else DEFAULT_MODEL_DIR
    started = time.perf_counter()
    model = AudioDogModel.load(model_dir, device=args.device)
    load_seconds = time.perf_counter() - started
    return model, load_seconds


def _check_batch_size(batch_size: int) -> None:
    if batch_size <= 0:
        raise CliError("--batch-size must be a positive integer")


def _base_payload(args: argparse.Namespace, model: Any, model_load_seconds: float, command: str) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "tool": _tool_info(),
        "task": TOOL_TASK,
        "generated_at": _now_iso(),
        "command": command,
        "parameters": {
            "device": args.device,
            "batch_size": getattr(args, "batch_size", None),
            "threads": args.threads,
        },
        "model": model.metadata,
        "model_load_seconds": _round_float(model_load_seconds, 4),
    }


def _analyze_file(model: Any, path: Path, *, batch_size: int, include_embeddings: bool) -> dict[str, Any]:
    """解码单个文件并完成逐窗分析；timings 包含 decode/model/stage。"""
    from .audio_io import decode_audio

    started = time.perf_counter()
    stage = time.perf_counter()
    decoded = decode_audio(path)
    decode_seconds = time.perf_counter() - stage
    analysis = model.analyze_waveform(decoded.waveform, batch_size=batch_size, include_embeddings=include_embeddings)
    total_seconds = time.perf_counter() - started
    timings = {
        "decode_seconds": _round_float(decode_seconds, 6),
        **analysis["timings"],
        "total_file_seconds": _round_float(total_seconds, 6),
        "realtime_factor": _round_float(total_seconds / max(analysis["duration_seconds"], 1e-9), 6),
    }
    record: dict[str, Any] = {
        **decoded.to_dict(),
        **{key: analysis[key] for key in ("window_count", "duration_seconds", "sample_count_16k", "embedding_ids", "batch_size", "windows", "aggregate")},
        "path": display_path(path),
        "timings": timings,
    }
    if not include_embeddings:
        record["embeddings_omitted"] = True
    return record


def _csv_fields(*, include_embeddings: bool) -> list[str]:
    fields = [
        "path", "duration_seconds", "window_count", "window_index", "start_seconds",
        "source_end_seconds", "window_end_seconds", "tail_aligned", "appended_tail",
        "zero_padded_seconds", "animal_prob", "non_animal_prob", "cat_prob", "dog_prob",
        "neg_prob", "bark_prob", "growl_prob", "whine_prob", "acute_prob",
        "base_embedding_l2", "tuned_embedding_l2",
    ]
    if include_embeddings:
        fields.extend(f"base_{index:03d}" for index in range(768))
        fields.extend(f"tuned_{index:03d}" for index in range(768))
    return fields


def _analyze_csv_rows(files: Sequence[dict[str, Any]], *, include_embeddings: bool) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for file_record in files:
        for window in file_record["windows"]:
            row: dict[str, Any] = {
                "path": file_record["path"],
                "duration_seconds": file_record["duration_seconds"],
                "window_count": file_record["window_count"],
                "window_index": window["index"],
                "start_seconds": window["start_seconds"],
                "source_end_seconds": window["source_end_seconds"],
                "window_end_seconds": window["window_end_seconds"],
                "tail_aligned": window["tail_aligned"],
                "appended_tail": window["appended_tail"],
                "zero_padded_seconds": window["zero_padded_seconds"],
                "animal_prob": window["animal_gate"]["animal"],
                "non_animal_prob": window["animal_gate"]["non_animal"],
                "cat_prob": window["species_gate"]["cat"],
                "dog_prob": window["species_gate"]["dog"],
                "neg_prob": window["species_gate"]["neg"],
                "bark_prob": window["dog_4class"]["bark"],
                "growl_prob": window["dog_4class"]["growl"],
                "whine_prob": window["dog_4class"]["whine"],
                "acute_prob": window["dog_4class"]["acute"],
                "base_embedding_l2": window["base_embedding_l2"],
                "tuned_embedding_l2": window["tuned_embedding_l2"],
            }
            if include_embeddings:
                row.update({f"base_{index:03d}": value for index, value in enumerate(window["base_embedding"])})
                row.update({f"tuned_{index:03d}": value for index, value in enumerate(window["tuned_embedding"])})
            rows.append(row)
    return rows


def cmd_verify_assets(args: argparse.Namespace) -> int:
    model_dir = Path(args.model_dir).resolve() if args.model_dir else DEFAULT_MODEL_DIR
    assets = load_and_verify_assets(model_dir)
    payload = {
        "schema_version": 1,
        "tool": _tool_info(),
        "generated_at": _now_iso(),
        "command": "verify-assets",
        **assets.summary(),
    }
    _emit_json(payload, args.out)
    return 0


def cmd_analyze(args: argparse.Namespace) -> int:
    _check_batch_size(args.batch_size)
    include_embeddings = not args.no_embeddings
    if args.csv and args.csv_embeddings and not include_embeddings:
        raise CliError("--csv-embeddings requires embeddings; do not combine with --no-embeddings")
    files = _collect_inputs(args.inputs, description="analyze inputs")
    model, load_seconds = _load_model(args)
    _info(f"loaded {model.metadata['active_dog_head']['version']} on {args.device}; analyzing {len(files)} file(s), batch_size={args.batch_size}")
    started = time.perf_counter()
    records = [_analyze_file(model, path, batch_size=args.batch_size, include_embeddings=include_embeddings) for path in files]
    elapsed = time.perf_counter() - started
    payload = {
        **_base_payload(args, model, load_seconds, "analyze"),
        "parameters": {
            **_base_payload(args, model, load_seconds, "analyze")["parameters"],
            "include_embeddings": include_embeddings,
            "floor_note": "逐窗概率未做业务阈值判定；argmax 仅描述模型输出。",
        },
        "file_count": len(records),
        "total_windows": sum(record["window_count"] for record in records),
        "elapsed_seconds": _round_float(elapsed, 4),
        "files": records,
    }
    fmt = args.format
    if fmt is None:
        fmt = "jsonl" if args.out and str(args.out).lower().endswith(".jsonl") else "json"
    if fmt == "jsonl":
        lines: list[dict[str, Any]] = []
        for record in records:
            file_meta = {key: value for key, value in record.items() if key != "windows"}
            for window in record["windows"]:
                lines.append({
                    "schema_version": 1,
                    "tool": _tool_info(),
                    "task": TOOL_TASK,
                    "generated_at": payload["generated_at"],
                    "model": model.metadata,
                    "file": file_meta,
                    "window": window,
                })
        _emit_jsonl(lines, args.out)
    else:
        _emit_json(payload, args.out)
    if args.csv:
        _write_csv(args.csv, _csv_fields(include_embeddings=args.csv_embeddings), _analyze_csv_rows(records, include_embeddings=args.csv_embeddings))
    _info(f"analyzed {len(records)} file(s), {payload['total_windows']} window(s) in {elapsed:.2f} s")
    return 0


def _extract_for_pairwise(model: Any, path: Path, *, batch_size: int) -> tuple[dict[str, Any], np.ndarray, np.ndarray]:
    from .audio_io import decode_audio

    started = time.perf_counter()
    stage = time.perf_counter()
    decoded = decode_audio(path)
    decode_seconds = time.perf_counter() - stage
    result = model.extract_embeddings(decoded.waveform, batch_size=batch_size)
    total_seconds = time.perf_counter() - started
    meta = {
        **decoded.to_dict(),
        "path": display_path(path),
        "window_count": result.window_count,
        "duration_seconds": _round_float(result.duration_seconds, 6),
        "timings": {
            "decode_seconds": _round_float(decode_seconds, 6),
            **result.timings,
            "total_file_seconds": _round_float(total_seconds, 6),
            "realtime_factor": _round_float(total_seconds / max(result.duration_seconds, 1e-9), 6),
        },
    }
    return meta, result.base, result.tuned


def cmd_pairwise(args: argparse.Namespace) -> int:
    _check_batch_size(args.batch_size)
    files = _collect_inputs(args.inputs, description="pairwise inputs")
    if len(files) < 2:
        raise CliError("pairwise requires at least two input files")
    model, load_seconds = _load_model(args)
    _info(f"loaded {model.metadata['active_dog_head']['version']} on {args.device}; pairwise over {len(files)} file(s)")
    started = time.perf_counter()
    records: list[dict[str, Any]] = []
    base_by_file: dict[str, np.ndarray] = {}
    tuned_by_file: dict[str, np.ndarray] = {}
    for path in files:
        meta, base_embeddings, tuned_embeddings = _extract_for_pairwise(model, path, batch_size=args.batch_size)
        name = meta["path"]
        records.append(meta)
        base_by_file[name] = base_embeddings
        tuned_by_file[name] = tuned_embeddings
    base_analysis = pairwise_analysis(base_by_file)
    tuned_analysis = pairwise_analysis(tuned_by_file)
    names = base_analysis["files"]
    if names != tuned_analysis["files"]:
        raise RuntimeError("base/tuned file order diverged")
    pairs: list[dict[str, Any]] = []
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            pairs.append({
                "file_a": names[i],
                "file_b": names[j],
                "base_cosine": _round_float(base_analysis["clip_cosine"][i, j]),
                "tuned_cosine": _round_float(tuned_analysis["clip_cosine"][i, j]),
                "base_window_mean_cosine": _round_float(base_analysis["window_mean_cosine"][i, j]),
                "base_window_max_cosine": _round_float(base_analysis["window_max_cosine"][i, j]),
                "tuned_window_mean_cosine": _round_float(tuned_analysis["window_mean_cosine"][i, j]),
                "tuned_window_max_cosine": _round_float(tuned_analysis["window_max_cosine"][i, j]),
            })
    elapsed = time.perf_counter() - started
    payload = {
        **_base_payload(args, model, load_seconds, "pairwise"),
        "parameters": {
            **_base_payload(args, model, load_seconds, "pairwise")["parameters"],
            "include_embeddings": bool(args.include_embeddings),
        },
        "embedding_definition": PAIRWISE_EMBEDDING_DEFINITION,
        "note": "base 与 tuned 为不同 768 维空间，分别计算、分别报告，不跨空间比较。",
        "file_count": len(records),
        "files": records,
        "matrices": {
            "order": names,
            "base": {
                "clip_cosine": [[_round_float(value) for value in row] for row in base_analysis["clip_cosine"].tolist()],
                "window_mean_cosine": [[_round_float(value) for value in row] for row in base_analysis["window_mean_cosine"].tolist()],
                "window_max_cosine": [[_round_float(value) for value in row] for row in base_analysis["window_max_cosine"].tolist()],
            },
            "tuned": {
                "clip_cosine": [[_round_float(value) for value in row] for row in tuned_analysis["clip_cosine"].tolist()],
                "window_mean_cosine": [[_round_float(value) for value in row] for row in tuned_analysis["window_mean_cosine"].tolist()],
                "window_max_cosine": [[_round_float(value) for value in row] for row in tuned_analysis["window_max_cosine"].tolist()],
            },
        },
        "pairs": pairs,
        "elapsed_seconds": _round_float(elapsed, 4),
    }
    if args.include_embeddings:
        payload["clip_embeddings"] = {
            "base": {name: _round_list(base_analysis["clip_embeddings"][name]) for name in names},
            "tuned": {name: _round_list(tuned_analysis["clip_embeddings"][name]) for name in names},
        }
    _emit_json(payload, args.out)
    if args.csv:
        fields = ["file_a", "file_b", "base_cosine", "tuned_cosine", "base_window_mean_cosine", "base_window_max_cosine", "tuned_window_mean_cosine", "tuned_window_max_cosine"]
        _write_csv(args.csv, fields, pairs)
    _info(f"pairwise computed for {len(names)} file(s) in {elapsed:.2f} s")
    return 0


def _reference_stack(model: Any, references: Sequence[Path], *, batch_size: int) -> tuple[list[dict[str, Any]], dict[str, np.ndarray]]:
    from .audio_io import decode_audio

    records: list[dict[str, Any]] = []
    base_rows: list[np.ndarray] = []
    tuned_rows: list[np.ndarray] = []
    for path in references:
        started = time.perf_counter()
        decoded = decode_audio(path)
        result = model.extract_embeddings(decoded.waveform, batch_size=batch_size)
        total_seconds = time.perf_counter() - started
        name = display_path(path)
        base_clip = clip_embedding_from_windows(result.base)
        tuned_clip = clip_embedding_from_windows(result.tuned)
        base_rows.append(base_clip)
        tuned_rows.append(tuned_clip)
        records.append({
            "path": name,
            "duration_seconds": _round_float(result.duration_seconds, 6),
            "window_count": result.window_count,
            "embedding": REFERENCE_EMBEDDING_DEFINITION,
            "timings": {"total_file_seconds": _round_float(total_seconds, 6)},
        })
    return records, {"base": np.stack(base_rows, axis=0), "tuned": np.stack(tuned_rows, axis=0)}


def _reference_space_block(
    *,
    space: str,
    embedding_id: str,
    windows: np.ndarray,
    reference_stack: np.ndarray,
    plan: Sequence[Any],
    top_k: int,
) -> dict[str, Any]:
    aggregated = aggregate_reference_scores(windows, reference_stack, top_k=top_k)
    raw = aggregated["raw"]
    mapped = aggregated["mapped"]
    window_records: list[dict[str, Any]] = []
    for index, spec in enumerate(plan):
        window_records.append({
            "index": index,
            "start_seconds": round(spec.start_seconds, 6),
            "source_end_seconds": round(spec.source_end_seconds, 6),
            "per_reference_raw": _round_list(aggregated["per_reference_raw"][index]),
            "raw": {key: _round_float(raw[key][index]) for key in ("mean", "max", "top_k", "centroid")},
            "mapped": {key: _round_float(mapped[key][index]) for key in ("mean", "max", "top_k", "centroid")},
        })
    return {
        "space": space,
        "embedding_id": embedding_id,
        "reference_count": aggregated["reference_count"],
        "top_k_requested": aggregated["top_k_requested"],
        "top_k_effective": aggregated["top_k_effective"],
        "aggregation": {
            "raw": "S = raw cosine (query window vs reference clip embedding)",
            "mapped": "score = (S + 1) / 2",
            "mean": "mean of s_i over references (default baseline)",
            "max": "max of s_i over references",
            "top_k": "mean of k largest s_i over references",
            "centroid": "cosine(query window, L2-normalized mean of reference embeddings)",
        },
        "windows": window_records,
        "summary": summarize_reference_scores(aggregated),
    }


def cmd_score_refs(args: argparse.Namespace) -> int:
    _check_batch_size(args.batch_size)
    if args.top_k <= 0:
        raise CliError("--top-k must be a positive integer")
    queries = _collect_inputs(args.queries, description="query inputs")
    references = _collect_inputs(args.references, description="reference inputs")
    query_keys = {str(path.resolve()).lower() for path in queries}
    overlap = [display_path(path) for path in references if str(path.resolve()).lower() in query_keys]
    warnings: list[str] = []
    if overlap:
        warnings.append(f"{len(overlap)} reference file(s) also appear in queries; overlap inflates similarity and should be excluded for evaluation")
    if args.reference_set_status == "temporary":
        warnings.append(TEMPORARY_REFERENCE_NOTE)
    model, load_seconds = _load_model(args)
    _info(f"loaded {model.metadata['active_dog_head']['version']} on {args.device}; scoring {len(queries)} query file(s) against {len(references)} reference file(s)")
    started = time.perf_counter()
    ref_records, ref_stacks = _reference_stack(model, references, batch_size=args.batch_size)
    query_records: list[dict[str, Any]] = []
    for path in queries:
        from .audio_io import decode_audio

        file_started = time.perf_counter()
        stage = time.perf_counter()
        decoded = decode_audio(path)
        decode_seconds = time.perf_counter() - stage
        result = model.extract_embeddings(decoded.waveform, batch_size=args.batch_size)
        total_seconds = time.perf_counter() - file_started
        base_block = _reference_space_block(
            space="base",
            embedding_id=model.metadata["embedding_spaces"]["base"]["id"],
            windows=result.base,
            reference_stack=ref_stacks["base"],
            plan=result.plan,
            top_k=args.top_k,
        )
        tuned_block = _reference_space_block(
            space="tuned",
            embedding_id=model.metadata["embedding_spaces"]["tuned"]["id"],
            windows=result.tuned,
            reference_stack=ref_stacks["tuned"],
            plan=result.plan,
            top_k=args.top_k,
        )
        query_records.append({
            **decoded.to_dict(),
            "path": display_path(path),
            "window_count": result.window_count,
            "duration_seconds": _round_float(result.duration_seconds, 6),
            "embedding_ids": {
                "base": model.metadata["embedding_spaces"]["base"]["id"],
                "tuned": model.metadata["embedding_spaces"]["tuned"]["id"],
            },
            "base": base_block,
            "tuned": tuned_block,
            "timings": {
                "decode_seconds": _round_float(decode_seconds, 6),
                **result.timings,
                "total_file_seconds": _round_float(total_seconds, 6),
                "realtime_factor": _round_float(total_seconds / max(result.duration_seconds, 1e-9), 6),
            },
        })
    elapsed = time.perf_counter() - started
    if args.reference_set_label:
        label = args.reference_set_label
    elif args.reference_set_status == "official":
        label = "official reference set"
    else:
        label = "temporary reference set (NOT the official 10-clip reference set)"
    payload = {
        **_base_payload(args, model, load_seconds, "score-refs"),
        "parameters": {
            **_base_payload(args, model, load_seconds, "score-refs")["parameters"],
            "top_k": args.top_k,
            "reference_set_status": args.reference_set_status,
        },
        "warnings": warnings,
        "reference_set": {
            "status": args.reference_set_status,
            "is_official_reference_set": args.reference_set_status == "official",
            "label": label,
            "count": len(ref_records),
            "files": ref_records,
            "embedding_definition": REFERENCE_EMBEDDING_DEFINITION,
            "aggregations": ["mean", "max", "top_k", "centroid"],
            "mapping": "mapped = (raw + 1) / 2",
            "overlaps_queries": overlap,
            "warning": TEMPORARY_REFERENCE_NOTE if args.reference_set_status == "temporary" else None,
        },
        "query_count": len(query_records),
        "queries": query_records,
        "elapsed_seconds": _round_float(elapsed, 4),
    }
    _emit_json(payload, args.out)
    if args.csv:
        fields = [
            "space", "query", "window_index", "start_seconds", "mean_raw", "mean_mapped",
            "max_raw", "max_mapped", "top_k_raw", "top_k_mapped", "centroid_raw", "centroid_mapped",
        ]
        rows: list[dict[str, Any]] = []
        for query in query_records:
            for space in ("base", "tuned"):
                for window in query[space]["windows"]:
                    rows.append({
                        "space": space,
                        "query": query["path"],
                        "window_index": window["index"],
                        "start_seconds": window["start_seconds"],
                        "mean_raw": window["raw"]["mean"],
                        "mean_mapped": window["mapped"]["mean"],
                        "max_raw": window["raw"]["max"],
                        "max_mapped": window["mapped"]["max"],
                        "top_k_raw": window["raw"]["top_k"],
                        "top_k_mapped": window["mapped"]["top_k"],
                        "centroid_raw": window["raw"]["centroid"],
                        "centroid_mapped": window["mapped"]["centroid"],
                    })
        _write_csv(args.csv, fields, rows)
    _info(f"scored {len(query_records)} query file(s) against {len(ref_records)} reference file(s) in {elapsed:.2f} s")
    return 0


def cmd_segment(args: argparse.Namespace) -> int:
    """音频候选切分：仅 embedding 相似度 + 固定候选规则；不读 CSV、不写数据库、不自动发布。"""
    from .segment import SegmentRequest, run_segment

    device = args.segment_device if getattr(args, "segment_device", None) is not None else args.device
    model_dir = getattr(args, "segment_model_dir", None) or args.model_dir
    threads = args.segment_threads if getattr(args, "segment_threads", None) is not None else args.threads
    request = SegmentRequest(
        inputs=tuple(args.inputs),
        references_manifest=args.references_manifest,
        spaces=args.spaces,
        low_threshold=args.low_threshold,
        high_threshold=args.high_threshold,
        min_interval_ms=args.min_interval_ms,
        max_interval_ms=args.max_interval_ms,
        max_gap_ms=args.max_gap_ms,
        scores_cache_dir=args.scores_cache_dir,
        device=device,
        batch_size=args.batch_size,
        threads=threads,
        model_dir=model_dir,
    )
    payload = run_segment(request)
    try:
        _emit_json(payload, args.out)
    except OSError as exc:
        raise CliError(f"cannot write output {args.out!r}: {exc}") from exc
    summary = payload["summary"]
    lookup_total = summary["cache_hits"] + summary["cache_misses"]
    _info(
        f"segment: {summary['source_count']} source file(s), {summary['entry_count']} source+space entries, "
        f"{summary['candidate_count']} candidate(s), cache {summary['cache_hits']}/{lookup_total} hit(s), "
        f"{summary['error_count']} error(s), model_loaded={payload['model_loaded']} in {payload['elapsed_seconds']:.2f} s"
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m audio_dog",
        description="音频 Phase 0：狗声 base/tuned 嵌入、门控/四分类概率、pairwise 余弦与临时参考集相似度。",
    )
    parser.add_argument("--model-dir", default=None, help=f"模型资产目录（默认 {display_path(DEFAULT_MODEL_DIR)}）")
    parser.add_argument("--device", default="cpu", help="推理设备（默认 cpu；需安装对应 torch 才可用 cuda）")
    parser.add_argument("--threads", type=int, default=None, help="torch CPU 线程数（默认使用 torch 默认值）")
    parser.add_argument("--debug", action="store_true", help="出错时显示完整 traceback")
    sub = parser.add_subparsers(dest="command", required=True)

    verify = sub.add_parser("verify-assets", help="校验模型资产 SHA-256 与配置一致性（不加载权重）")
    verify.add_argument("--out", default=None, help="JSON 输出路径（默认 stdout）")
    verify.set_defaults(func=cmd_verify_assets)

    analyze = sub.add_parser("analyze", help="逐窗分析音频/视频，输出嵌入、门控/四分类概率与耗时")
    analyze.add_argument("inputs", nargs="+", help="音频/视频文件或目录（目录递归收集常见音视频后缀）")
    analyze.add_argument("--out", default=None, help="输出路径（.json 或 .jsonl；默认 stdout）")
    analyze.add_argument("--format", choices=("json", "jsonl"), default=None, help="输出格式（默认按 --out 后缀推断）")
    analyze.add_argument("--csv", default=None, help="可选逐窗 CSV 输出路径（不含嵌入列）")
    analyze.add_argument("--csv-embeddings", action="store_true", help="CSV 中附带 1536 列 base/tuned 嵌入")
    analyze.add_argument("--no-embeddings", action="store_true", help="不输出 768 维嵌入（仅摘要/概率；JSON/JSONL 更小）")
    analyze.add_argument("--batch-size", type=int, default=8, help="每批窗口数（默认 8；不改逐窗结果）")
    analyze.set_defaults(func=cmd_analyze)

    pairwise = sub.add_parser("pairwise", help="计算输入文件两两之间的片段级/窗口级余弦（base 与 tuned 分开）")
    pairwise.add_argument("inputs", nargs="+", help="音频/视频文件或目录（至少 2 个文件）")
    pairwise.add_argument("--out", default=None, help="JSON 输出路径（默认 stdout）")
    pairwise.add_argument("--csv", default=None, help="可选成对 CSV 输出路径")
    pairwise.add_argument("--batch-size", type=int, default=8, help="每批窗口数（默认 8）")
    pairwise.add_argument("--include-embeddings", action="store_true", help="在 JSON 中附带每个片段的 base/tuned 片段嵌入")
    pairwise.set_defaults(func=cmd_pairwise)

    score = sub.add_parser("score-refs", help="查询窗对参考集的 raw cosine 与 (S+1)/2 映射分（mean/max/top-k/centroid）")
    score.add_argument("queries", nargs="+", help="查询音频/视频文件或目录")
    score.add_argument("--references", nargs="+", required=True, help="参考音频/视频文件或目录")
    score.add_argument("--out", default=None, help="JSON 输出路径（默认 stdout）")
    score.add_argument("--csv", default=None, help="可选逐窗逐空间 CSV 输出路径")
    score.add_argument("--batch-size", type=int, default=8, help="每批窗口数（默认 8）")
    score.add_argument("--top-k", type=int, default=3, help="top-k 聚合的 k（默认 3；超过参考数时取全部）")
    score.add_argument("--reference-set-status", choices=("temporary", "official"), default="temporary", help="参考集状态；默认 temporary（非正式）")
    score.add_argument("--reference-set-label", default=None, help="参考集说明文字（默认按状态生成）")
    score.set_defaults(func=cmd_score_refs)

    segment = sub.add_parser(
        "segment",
        help="按 embedding 相似度生成候选区间（仅 embedding 前向；不计算门控/四分类；不自动发布）",
        description="用临时/正式参考集对输入文件/文件夹逐窗打分并生成候选区间；不读取 CSV、不写数据库、不自动发布。",
    )
    segment.add_argument("inputs", nargs="+", help="音频/视频文件或文件夹（目录递归仅收媒体后缀；不读 CSV）")
    segment.add_argument("--spaces", default="base,tuned", help="embedding 空间：base、tuned 或 base,tuned（默认 base,tuned；分别计算不混用）")
    segment.add_argument("--low-threshold", type=float, default=0.40, help="低于该映射分的窗口不生成候选（默认 0.40，非正式阈值）")
    segment.add_argument("--high-threshold", type=float, default=0.70, help="大于等于该映射分为 high 带（默认 0.70；仅摘要，不自动发布）")
    segment.add_argument("--min-interval-ms", type=int, default=3000, help="候选最短时长 ms（默认 3000；更短丢弃）")
    segment.add_argument("--max-interval-ms", type=int, default=30000, help="候选最长时长 ms（默认 30000；更长在最低分窗口边界切开）")
    segment.add_argument("--max-gap-ms", type=int, default=0, help="允许桥接的未覆盖间隙 ms（默认 0）")
    segment.add_argument("--references-manifest", required=True, help="参考集 manifest JSON（如 model_data\\audio_references\\temporary-cc0-3-v1.json）")
    segment.add_argument("--scores-cache-dir", default=None, help="逐窗分数缓存目录（由调用方传入；不传则不读不写缓存）")
    segment.add_argument("--device", dest="segment_device", default=None, metavar="cpu|cuda", help="推理设备 cpu|cuda（默认继承全局 --device，即 cpu；可放在子命令后）")
    segment.add_argument("--batch-size", type=int, default=8, help="每批窗口数（默认 8）")
    segment.add_argument("--model-dir", dest="segment_model_dir", default=None, help="模型资产目录（默认继承全局 --model-dir）")
    segment.add_argument("--threads", dest="segment_threads", type=int, default=None, help="torch CPU 线程数（默认继承全局 --threads）")
    segment.add_argument("--out", default=None, help="JSON 输出路径（默认 stdout）")
    segment.set_defaults(func=cmd_segment)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (AssetValidationError, FileNotFoundError, CliError, ValueError, ImportError) as exc:
        if getattr(args, "debug", False):
            raise
        print(f"audio_dog: error: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("audio_dog: interrupted", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
