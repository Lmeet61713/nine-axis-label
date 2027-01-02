"""逐窗分数缓存（音频候选切分 · 2027-01-02）。

模块名：audio_dog.score_cache
职责：为 segment 提供按 source+space 的逐窗分数缓存文件读写：生成稳定的缓存 key/文件名、
      写入含 source 身份（path/size_bytes/mtime_ns）、embedding space、模型与参考集指纹、运行时参数、
      sample_count_16k 与逐窗 raw cosine/映射分的 JSON；读取时逐项校验身份与窗口规划，
      任何不匹配都返回 miss 及原因（由调用方决定重算）。
边界：只读写调用方传入的缓存目录；不默认写入仓库；不加载模型、不解码音频、不访问数据库/网络；
      缓存只保存逐窗分数（阈值无关），不保存候选区间/阈值/门控/四分类结果。
      缓存目录由调用方显式传入；路径由 cache_key 决定，原子替换写入。
关联：audio_dog.segment、audio_dog.segmentation、audio_dog.references；docs/PRD/...v0.2 §4.4
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import time
from typing import Any, Mapping

from .assets import display_path
from .contracts import plan_windows
from .segmentation import WindowScore, window_times_from_plan


CACHE_SCHEMA_VERSION = 1
CACHE_FILE_PREFIX = "scores-v1"
CACHE_SOURCE_HASH_MODE = "mtime_ns+size_bytes"  # 不额外做内容哈希；源变化 → 重新计算并覆盖同路径缓存
ALLOWED_SPACES = ("base", "tuned")
REQUIRED_IDENTITY_KEYS = (
    "cache_schema_version",
    "source",
    "space",
    "embedding_id",
    "model_fingerprint",
    "reference_fingerprint",
    "runtime",
    "preprocessing_contract",
    "window_contract",
    "scoring",
    "pipeline_version",
)
CACHE_KEY_HEX = re.compile(r"^[0-9a-f]{64}$")

CACHE_INVALIDATION_CONDITIONS = [
    "cache_schema_version 或缓存文件格式/评分公式变更（CACHE_SCHEMA_VERSION、scoring 字段）",
    "pipeline_version / preprocessing_contract / window_contract 变更（embedding 前向或 3s 窗 1.5s 步长契约变化）",
    "源文件 resolved path、size_bytes 或 mtime_ns 变化（路径变化生成新 key；同路径内容/时间变化校验失败后重算覆盖）",
    "embedding space 或 embedding_id 变化",
    "模型版本/资产指纹变化（active dog version、BEATs/dog manifest/dog checkpoint/deployment config SHA-256）",
    "参考集变化（manifest SHA-256、id/status/参考条目 file/sha256/bytes/duration；参考文件哈希不符会直接报错）",
    "运行时参数变化（device、batch_size、threads、torch 版本）",
    "阈值与切分参数（low/high_threshold、min/max_interval_ms、max_gap_ms）不参与缓存 key：改阈值直接复用旧缓存",
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _is_finite_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


@dataclass(frozen=True)
class SourceFingerprint:
    """源文件轻量身份（不做内容哈希）：resolved path + size_bytes + mtime_ns。"""

    path: Path
    canonical_path: str
    resolved_path: str
    display_path: str
    size_bytes: int
    mtime_ns: int

    def identity(self) -> dict[str, Any]:
        return {"path": self.canonical_path, "size_bytes": self.size_bytes, "mtime_ns": self.mtime_ns}

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.canonical_path,
            "resolved_path": self.resolved_path,
            "display_path": self.display_path,
            "size_bytes": self.size_bytes,
            "mtime_ns": self.mtime_ns,
        }


def canonical_source_path(path: str | Path) -> str:
    """缓存身份用的源路径：resolved 绝对路径，Windows 下 normcase（大小写/分隔符归一）。"""
    return os.path.normcase(str(Path(path).resolve()))


def source_fingerprint(path: str | Path) -> SourceFingerprint:
    """读取源文件 stat 身份；文件不存在/不可读时抛 FileNotFoundError。"""
    candidate = Path(path)
    try:
        resolved = candidate.resolve(strict=True)
    except OSError as exc:
        raise FileNotFoundError(f"input file does not exist: {path}") from exc
    if not resolved.is_file():
        raise FileNotFoundError(f"input path is not a regular file: {path}")
    stat = resolved.stat()
    return SourceFingerprint(
        path=resolved,
        canonical_path=os.path.normcase(str(resolved)),
        resolved_path=str(resolved),
        display_path=display_path(resolved),
        size_bytes=int(stat.st_size),
        mtime_ns=int(stat.st_mtime_ns),
    )


def validate_cache_identity(identity: Mapping[str, Any]) -> dict[str, Any]:
    """校验缓存身份结构（调用方负责填充模型/参考集/运行时指纹），返回浅拷贝。"""
    if not isinstance(identity, Mapping):
        raise ValueError("cache identity must be a mapping")
    payload = {str(key): value for key, value in identity.items()}
    missing = [key for key in REQUIRED_IDENTITY_KEYS if key not in payload]
    if missing:
        raise ValueError(f"cache identity is missing required keys: {missing}")
    unexpected = sorted(key for key in payload if key not in REQUIRED_IDENTITY_KEYS)
    if unexpected:
        raise ValueError(f"cache identity contains unexpected keys (thresholds/policy must not enter cache identity): {unexpected}")
    schema = payload["cache_schema_version"]
    if isinstance(schema, bool) or schema != CACHE_SCHEMA_VERSION:
        raise ValueError(f"cache_schema_version must be {CACHE_SCHEMA_VERSION}, got {schema!r}")
    space = payload["space"]
    if space not in ALLOWED_SPACES:
        raise ValueError(f"cache identity space must be one of {list(ALLOWED_SPACES)}, got {space!r}")
    if not isinstance(payload["embedding_id"], str) or not payload["embedding_id"]:
        raise ValueError("cache identity embedding_id must be a non-empty string")
    source = payload["source"]
    if not isinstance(source, Mapping):
        raise ValueError("cache identity source must be a mapping")
    for key in ("path", "size_bytes", "mtime_ns"):
        if key not in source:
            raise ValueError(f"cache identity source is missing {key!r}")
    if not isinstance(source["path"], str) or not source["path"]:
        raise ValueError("cache identity source.path must be a non-empty string")
    for key in ("size_bytes", "mtime_ns"):
        value = source[key]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"cache identity source.{key} must be a non-negative integer, got {value!r}")
    if not isinstance(payload["pipeline_version"], str) or not payload["pipeline_version"]:
        raise ValueError("cache identity pipeline_version must be a non-empty string")
    return payload


def cache_key_material(identity: Mapping[str, Any]) -> dict[str, Any]:
    """缓存 key 的输入：完整身份，但 source 只取 canonical path（size/mtime 由缓存内容校验）。"""
    payload = validate_cache_identity(identity)
    material = {key: payload[key] for key in REQUIRED_IDENTITY_KEYS}
    material["source"] = {"path": payload["source"]["path"]}
    return material


def build_cache_key(identity: Mapping[str, Any]) -> str:
    """稳定 JSON 序列化后 SHA-256；source 的 size/mtime 不进 key。"""
    material = cache_key_material(identity)
    text = json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def cache_file_path(cache_dir: str | Path, *, space: str, cache_key: str) -> Path:
    """缓存文件路径：<cache-dir>/scores-v1-<space>-<key 前 32 hex>.json。"""
    if space not in ALLOWED_SPACES:
        raise ValueError(f"space must be one of {list(ALLOWED_SPACES)}, got {space!r}")
    if not isinstance(cache_key, str) or not CACHE_KEY_HEX.fullmatch(cache_key):
        raise ValueError("cache_key must be a 64-hex SHA-256 string")
    return Path(cache_dir) / f"{CACHE_FILE_PREFIX}-{space}-{cache_key[:32]}.json"


@dataclass(frozen=True)
class CacheLookup:
    """缓存查找结果；hit=False 时 reason 说明失效/缺失原因。"""

    hit: bool
    reason: str
    path: Path
    windows: tuple[WindowScore, ...] | None = None
    raw_cosines: tuple[float, ...] | None = None
    sample_count_16k: int | None = None
    duration_ms: int | None = None


def _mismatch_reason(expected: Mapping[str, Any], cached: Mapping[str, Any]) -> str | None:
    expected_source = expected["source"]
    cached_source = cached.get("source")
    if not isinstance(cached_source, Mapping):
        return "source_changed"
    if cached_source.get("path") != expected_source["path"]:
        return "source_path_changed"
    if cached_source.get("size_bytes") != expected_source["size_bytes"] or cached_source.get("mtime_ns") != expected_source["mtime_ns"]:
        return "source_changed"
    if cached.get("space") != expected["space"]:
        return "space_changed"
    if cached.get("embedding_id") != expected["embedding_id"]:
        return "embedding_id_changed"
    for key, reason in (
        ("model_fingerprint", "model_changed"),
        ("reference_fingerprint", "reference_changed"),
        ("runtime", "runtime_changed"),
        ("cache_schema_version", "schema_version_changed"),
        ("pipeline_version", "pipeline_changed"),
        ("preprocessing_contract", "preprocessing_changed"),
        ("window_contract", "window_contract_changed"),
        ("scoring", "scoring_changed"),
    ):
        if cached.get(key) != expected[key]:
            return reason
    for key in expected:
        if key == "source" or key in {"space", "embedding_id", "model_fingerprint", "reference_fingerprint", "runtime", "cache_schema_version", "pipeline_version", "preprocessing_contract", "window_contract", "scoring"}:
            continue
        if cached.get(key) != expected[key]:
            return f"identity_changed:{key}"
    return None


def _validate_cached_windows(payload: Mapping[str, Any]) -> tuple[tuple[WindowScore, ...], tuple[float, ...], int, int] | str:
    sample_count = payload.get("sample_count_16k")
    if isinstance(sample_count, bool) or not isinstance(sample_count, int) or sample_count <= 0:
        return "windows_invalid:sample_count_16k"
    try:
        plan = plan_windows(sample_count)
        times = window_times_from_plan(plan)
    except ValueError:
        return "windows_invalid:plan"
    duration_ms = payload.get("duration_ms")
    if isinstance(duration_ms, bool) or not isinstance(duration_ms, int) or duration_ms != times[-1].end_ms:
        return "windows_invalid:duration_ms"
    cached_windows = payload.get("windows")
    if not isinstance(cached_windows, list) or len(cached_windows) != len(times):
        return "windows_invalid:count"
    windows: list[WindowScore] = []
    raw_values: list[float] = []
    for expected, item in zip(times, cached_windows):
        if not isinstance(item, Mapping):
            return "windows_invalid:entry"
        if item.get("index") != expected.index or item.get("start_ms") != expected.start_ms or item.get("end_ms") != expected.end_ms:
            return "windows_invalid:geometry"
        raw = item.get("raw_cosine")
        score = item.get("score")
        if not _is_finite_number(raw) or not -1.0 <= float(raw) <= 1.0:
            return "windows_invalid:raw_cosine"
        if not _is_finite_number(score) or not 0.0 <= float(score) <= 1.0:
            return "windows_invalid:score"
        raw_value = float(raw)
        score_value = float(score)
        if abs(score_value - (raw_value + 1.0) / 2.0) > 1e-9:
            return "windows_invalid:mapping"
        windows.append(WindowScore(index=expected.index, start_ms=expected.start_ms, end_ms=expected.end_ms, score=score_value))
        raw_values.append(raw_value)
    return tuple(windows), tuple(raw_values), sample_count, int(duration_ms)


def load_score_cache(cache_dir: str | Path, identity: Mapping[str, Any]) -> CacheLookup:
    """按身份查找并校验缓存；不存在/损坏/身份不符/窗口不符均返回 hit=False 及原因，不抛异常。"""
    expected = validate_cache_identity(identity)
    cache_key = build_cache_key(expected)
    path = cache_file_path(cache_dir, space=str(expected["space"]), cache_key=cache_key)
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return CacheLookup(hit=False, reason="missing", path=path)
    except OSError:
        return CacheLookup(hit=False, reason="unreadable_cache", path=path)
    try:
        payload = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return CacheLookup(hit=False, reason="invalid_json", path=path)
    if not isinstance(payload, dict):
        return CacheLookup(hit=False, reason="invalid_json", path=path)
    if payload.get("cache_schema_version") != CACHE_SCHEMA_VERSION or isinstance(payload.get("cache_schema_version"), bool):
        return CacheLookup(hit=False, reason="schema_version_changed", path=path)
    if payload.get("cache_key") != cache_key:
        return CacheLookup(hit=False, reason="cache_key_mismatch", path=path)
    mismatch = _mismatch_reason(expected, payload)
    if mismatch is not None:
        return CacheLookup(hit=False, reason=mismatch, path=path)
    validated = _validate_cached_windows(payload)
    if isinstance(validated, str):
        return CacheLookup(hit=False, reason=validated, path=path)
    windows, raw_values, sample_count, duration_ms = validated
    return CacheLookup(
        hit=True,
        reason="ok",
        path=path,
        windows=windows,
        raw_cosines=raw_values,
        sample_count_16k=sample_count,
        duration_ms=duration_ms,
    )


def build_cache_payload(
    *,
    identity: Mapping[str, Any],
    sample_count_16k: int,
    raw_cosines: list[float] | tuple[float, ...],
    scores: list[float] | tuple[float, ...],
    created_at: str | None = None,
    display_path_value: str | None = None,
    resolved_path_value: str | None = None,
) -> dict[str, Any]:
    """构造待写入的缓存 JSON；逐窗分数必须与窗口规划等长且满足 score=(raw+1)/2。"""
    expected = validate_cache_identity(identity)
    if isinstance(sample_count_16k, bool) or not isinstance(sample_count_16k, int) or sample_count_16k <= 0:
        raise ValueError("sample_count_16k must be a positive integer")
    plan = plan_windows(sample_count_16k)
    times = window_times_from_plan(plan)
    raw_values = [float(value) for value in raw_cosines]
    score_values = [float(value) for value in scores]
    if len(raw_values) != len(times) or len(score_values) != len(times):
        raise ValueError(f"expected {len(times)} window scores, got raw={len(raw_values)} score={len(score_values)}")
    windows: list[dict[str, Any]] = []
    for expected_time, raw, score in zip(times, raw_values, score_values):
        if not _is_finite_number(raw) or not -1.0 <= raw <= 1.0:
            raise ValueError(f"window {expected_time.index} raw cosine must be finite and in [-1, 1], got {raw!r}")
        if not _is_finite_number(score) or not 0.0 <= score <= 1.0:
            raise ValueError(f"window {expected_time.index} score must be finite and in [0, 1], got {score!r}")
        if abs(score - (raw + 1.0) / 2.0) > 1e-9:
            raise ValueError(f"window {expected_time.index} score must equal (raw_cosine + 1) / 2")
        windows.append({
            "index": expected_time.index,
            "start_ms": expected_time.start_ms,
            "end_ms": expected_time.end_ms,
            "raw_cosine": raw,
            "score": score,
        })
    payload = dict(expected)
    payload["cache_key"] = build_cache_key(expected)
    payload["created_at"] = created_at or _now_iso()
    payload["source_display_path"] = display_path_value
    payload["source_resolved_path"] = resolved_path_value
    payload["sample_count_16k"] = int(sample_count_16k)
    payload["duration_ms"] = int(times[-1].end_ms)
    payload["window_count"] = len(windows)
    payload["windows"] = windows
    return payload


def write_score_cache(
    cache_dir: str | Path,
    *,
    identity: Mapping[str, Any],
    sample_count_16k: int,
    raw_cosines: list[float] | tuple[float, ...],
    scores: list[float] | tuple[float, ...],
    created_at: str | None = None,
    display_path_value: str | None = None,
    resolved_path_value: str | None = None,
) -> Path:
    """原子写入缓存文件（同目录临时文件 + os.replace），返回缓存路径。调用方负责处理写入异常。"""
    payload = build_cache_payload(
        identity=identity,
        sample_count_16k=sample_count_16k,
        raw_cosines=raw_cosines,
        scores=scores,
        created_at=created_at,
        display_path_value=display_path_value,
        resolved_path_value=resolved_path_value,
    )
    directory = Path(cache_dir)
    directory.mkdir(parents=True, exist_ok=True)
    target = cache_file_path(directory, space=str(payload["space"]), cache_key=str(payload["cache_key"]))
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    temporary = target.with_name(f"{target.name}.tmp.{os.getpid()}.{time.time_ns()}")
    try:
        temporary.write_text(text, encoding="utf-8", newline="\n")
        os.replace(temporary, target)
    except BaseException:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return target


__all__ = [
    "ALLOWED_SPACES",
    "CACHE_FILE_PREFIX",
    "CACHE_INVALIDATION_CONDITIONS",
    "CACHE_SCHEMA_VERSION",
    "CACHE_SOURCE_HASH_MODE",
    "CacheLookup",
    "REQUIRED_IDENTITY_KEYS",
    "SourceFingerprint",
    "build_cache_key",
    "build_cache_payload",
    "cache_file_path",
    "cache_key_material",
    "canonical_source_path",
    "load_score_cache",
    "source_fingerprint",
    "validate_cache_identity",
    "write_score_cache",
]
