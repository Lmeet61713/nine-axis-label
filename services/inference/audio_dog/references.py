"""参考集 manifest 加载与校验（音频候选切分 · 2027-01-02）。

模块名：audio_dog.references
职责：读取并校验参考音频 manifest（id/status/is_official/参考条目 file/sha256/bytes/duration_seconds），
      按 manifest 所在目录解析参考文件、重新计算 SHA-256、生成用于缓存失效的 reference fingerprint。
边界：只读 manifest 与参考音频文件（流式 SHA-256），不解码音频、不加载模型、不写缓存/数据库；
      manifest 视为受信本地配置（支持 manifest 相对/绝对路径），但参考文件内容仍以 SHA-256 强校验；
      不设置正式阈值、不自动发布。临时参考集明确标记为非正式。
关联：model_data/audio_references/README.md；audio_dog.segment、audio_dog.score_cache
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import math
from pathlib import Path
import re
from typing import Any, Mapping

from .assets import display_path, sha256_file
from .contracts import PREPROCESSING_CONTRACT


REFERENCE_EMBEDDING_DEFINITION = "clip_embedding = L2_normalize(mean_i(L2_normalize(window_embedding_i)))"
TEMPORARY_REFERENCE_WARNING = (
    "临时参考集仅用于候选切分管线验证；不是正式 10 条参考音频，不得用于阈值校准或验收。"
)
SHA256_PATTERN = re.compile(r"^[0-9a-fA-F]{64}$")
ALLOWED_STATUSES = ("temporary", "official")
PATH_BASE = "manifest_dir"
OPTIONAL_REFERENCE_FIELDS = (
    "sample_id",
    "license",
    "license_evidence",
    "author",
    "source_page",
    "source_description",
    "note",
    "container",
    "source_sample_rate_hz",
    "source_channels",
)


class ReferenceManifestError(ValueError):
    """参考集 manifest 缺失、格式错误、哈希不符或参考文件不可用。"""


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _require_text(value: object, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ReferenceManifestError(f"{name} must be a non-empty string, got {value!r}")
    return value


def _require_positive_number(value: object, name: str) -> float:
    if not _is_number(value) or float(value) <= 0.0:
        raise ReferenceManifestError(f"{name} must be a positive finite number, got {value!r}")
    return float(value)


def _require_nonnegative_int(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ReferenceManifestError(f"{name} must be a non-negative integer, got {value!r}")
    return value


@dataclass(frozen=True)
class ReferenceFile:
    """一条已校验的参考音频记录（file 为 manifest 声明值，path 为解析后的实际路径）。"""

    id: str
    file: str
    path: Path
    display_path: str
    sha256: str
    bytes: int
    duration_seconds: float
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "file": self.file,
            "path": self.display_path,
            "sha256": self.sha256,
            "bytes": self.bytes,
            "duration_seconds": round(float(self.duration_seconds), 6),
        }
        for key in OPTIONAL_REFERENCE_FIELDS:
            if key in self.metadata and self.metadata[key] is not None:
                payload[key] = self.metadata[key]
        return payload


@dataclass(frozen=True)
class ReferenceSet:
    """已加载并验证的参考集；segment 用它计算参考嵌入与缓存 fingerprint。"""

    id: str
    status: str
    is_official: bool
    label: str
    manifest_path: Path
    manifest_display_path: str
    manifest_sha256: str
    references: tuple[ReferenceFile, ...]
    warning: str | None
    purpose: str | None
    embedding_definition: str
    preprocessing_contract: str
    created_at: str | None = None

    @property
    def count(self) -> int:
        return len(self.references)

    @property
    def is_temporary(self) -> bool:
        return self.status == "temporary"

    def fingerprint(self) -> dict[str, Any]:
        """缓存失效指纹：manifest 内容哈希 + 身份/状态 + 每条参考声明路径/哈希/大小/时长。"""
        return {
            "id": self.id,
            "status": self.status,
            "is_official": self.is_official,
            "manifest_sha256": self.manifest_sha256,
            "embedding_definition": self.embedding_definition,
            "preprocessing_contract": self.preprocessing_contract,
            "references": [
                {
                    "id": item.id,
                    "file": item.file,
                    "sha256": item.sha256,
                    "bytes": item.bytes,
                    "duration_seconds": item.duration_seconds,
                }
                for item in self.references
            ],
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "is_official_reference_set": self.is_official,
            "label": self.label,
            "count": self.count,
            "manifest": self.manifest_display_path,
            "manifest_sha256": self.manifest_sha256,
            "embedding_definition": self.embedding_definition,
            "preprocessing_contract": self.preprocessing_contract,
            "files": [item.to_dict() for item in self.references],
            "warning": self.warning,
        }


def _resolve_manifest_path(manifest_path: Path, file_value: str) -> Path:
    path = Path(file_value)
    if not path.is_absolute():
        path = manifest_path.parent / path
    try:
        return path.resolve()
    except OSError as exc:
        raise ReferenceManifestError(f"cannot resolve reference path {file_value!r}: {exc}") from exc


def load_reference_manifest(manifest: str | Path) -> ReferenceSet:
    """加载并校验参考集 manifest；任何缺失/篡改/矛盾都抛 ReferenceManifestError。"""
    manifest_path = Path(manifest)
    if not manifest_path.exists():
        raise ReferenceManifestError(f"reference manifest does not exist: {manifest}")
    if not manifest_path.is_file():
        raise ReferenceManifestError(f"reference manifest is not a file: {manifest}")
    manifest_path = manifest_path.resolve()
    try:
        raw_bytes = manifest_path.read_bytes()
    except OSError as exc:
        raise ReferenceManifestError(f"cannot read reference manifest {display_path(manifest_path)}: {exc}") from exc
    manifest_sha256 = sha256_file(manifest_path)
    try:
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ReferenceManifestError(f"reference manifest is not valid UTF-8 JSON ({display_path(manifest_path)}): {exc}") from exc
    if not isinstance(payload, dict):
        raise ReferenceManifestError("reference manifest must be a JSON object")

    schema_version = payload.get("schema_version")
    if isinstance(schema_version, bool) or schema_version != 1:
        raise ReferenceManifestError(f"reference manifest schema_version must be 1, got {schema_version!r}")
    path_base = payload.get("path_base", PATH_BASE)
    if path_base != PATH_BASE:
        raise ReferenceManifestError(f"reference manifest path_base must be {PATH_BASE!r}, got {path_base!r}")

    set_id = _require_text(payload.get("id"), "reference manifest id")
    status = payload.get("status")
    if status not in ALLOWED_STATUSES:
        raise ReferenceManifestError(f"reference manifest status must be one of {list(ALLOWED_STATUSES)}, got {status!r}")
    is_official = payload.get("is_official")
    if not isinstance(is_official, bool):
        raise ReferenceManifestError(f"reference manifest is_official must be a boolean, got {is_official!r}")
    if is_official != (status == "official"):
        raise ReferenceManifestError(f"reference manifest is_official={is_official} contradicts status={status!r}")

    embedding_definition = payload.get("embedding_definition", REFERENCE_EMBEDDING_DEFINITION)
    if embedding_definition != REFERENCE_EMBEDDING_DEFINITION:
        raise ReferenceManifestError(
            f"unsupported reference embedding_definition: {embedding_definition!r}; segment only supports {REFERENCE_EMBEDDING_DEFINITION!r}"
        )
    preprocessing_contract = payload.get("preprocessing_contract", PREPROCESSING_CONTRACT)
    if preprocessing_contract != PREPROCESSING_CONTRACT:
        raise ReferenceManifestError(
            f"reference manifest preprocessing_contract must be {PREPROCESSING_CONTRACT!r}, got {preprocessing_contract!r}"
        )

    label_value = payload.get("label")
    if label_value is None:
        label = "official reference set" if is_official else "temporary reference set (NOT the official 10-clip reference set)"
    else:
        label = _require_text(label_value, "reference manifest label")
    warning_value = payload.get("warning")
    if warning_value is None:
        warning = None if is_official else TEMPORARY_REFERENCE_WARNING
    else:
        warning = _require_text(warning_value, "reference manifest warning")
    purpose_value = payload.get("purpose")
    purpose = None if purpose_value is None else _require_text(purpose_value, "reference manifest purpose")
    created_value = payload.get("created_at")
    created_at = None if created_value is None else _require_text(created_value, "reference manifest created_at")

    entries = payload.get("references")
    if not isinstance(entries, list) or not entries:
        raise ReferenceManifestError("reference manifest references must be a non-empty list")
    references: list[ReferenceFile] = []
    seen_ids: set[str] = set()
    seen_paths: set[str] = set()
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ReferenceManifestError(f"references[{index}] must be an object")
        ref_id = _require_text(entry.get("id"), f"references[{index}].id")
        if ref_id in seen_ids:
            raise ReferenceManifestError(f"duplicate reference id {ref_id!r}")
        seen_ids.add(ref_id)
        file_value = _require_text(entry.get("file"), f"references[{index}].file")
        resolved = _resolve_manifest_path(manifest_path, file_value)
        resolved_key = str(resolved).lower()
        if resolved_key in seen_paths:
            raise ReferenceManifestError(f"reference file {file_value!r} is listed more than once")
        seen_paths.add(resolved_key)
        if not resolved.is_file():
            raise ReferenceManifestError(f"reference file for {ref_id!r} is missing: {file_value!r} (resolved to {display_path(resolved)})")
        declared_sha = entry.get("sha256")
        if not isinstance(declared_sha, str) or not SHA256_PATTERN.fullmatch(declared_sha):
            raise ReferenceManifestError(f"references[{index}].sha256 must be a 64-hex SHA-256, got {declared_sha!r}")
        actual_sha = sha256_file(resolved)
        if actual_sha.lower() != declared_sha.lower():
            raise ReferenceManifestError(
                f"reference {ref_id!r} SHA-256 mismatch for {display_path(resolved)}: "
                f"declared {declared_sha.lower()}, actual {actual_sha}"
            )
        actual_bytes = resolved.stat().st_size
        if "bytes" in entry:
            declared_bytes = _require_nonnegative_int(entry.get("bytes"), f"references[{index}].bytes")
            if declared_bytes != actual_bytes:
                raise ReferenceManifestError(
                    f"reference {ref_id!r} size mismatch for {display_path(resolved)}: declared {declared_bytes}, actual {actual_bytes}"
                )
        duration_seconds = _require_positive_number(entry.get("duration_seconds"), f"references[{index}].duration_seconds")
        metadata = {key: entry[key] for key in OPTIONAL_REFERENCE_FIELDS if key in entry and entry[key] is not None}
        references.append(
            ReferenceFile(
                id=ref_id,
                file=file_value,
                path=resolved,
                display_path=display_path(resolved),
                sha256=actual_sha,
                bytes=actual_bytes,
                duration_seconds=duration_seconds,
                metadata=metadata,
            )
        )

    return ReferenceSet(
        id=set_id,
        status=status,
        is_official=is_official,
        label=label,
        manifest_path=manifest_path,
        manifest_display_path=display_path(manifest_path),
        manifest_sha256=manifest_sha256,
        references=tuple(references),
        warning=warning,
        purpose=purpose,
        embedding_definition=embedding_definition,
        preprocessing_contract=preprocessing_contract,
        created_at=created_at,
    )


__all__ = [
    "PATH_BASE",
    "REFERENCE_EMBEDDING_DEFINITION",
    "ReferenceFile",
    "ReferenceManifestError",
    "ReferenceSet",
    "TEMPORARY_REFERENCE_WARNING",
    "load_reference_manifest",
]

