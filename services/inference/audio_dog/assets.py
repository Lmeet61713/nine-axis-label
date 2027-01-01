"""模型资产清单校验与跨文件一致性检查（音频 Phase 0）。

模块名：audio_dog.assets
职责：按 ``model_data/audio_model/model_asset_manifest.json`` 校验 10 个运行时资产的字节数/SHA-256，
     并交叉核对 deployment、model_registry、活跃狗头 manifest、标签配置与门控配置的一致性。
边界：只读本地文件；不加载 torch 权重、不构造模型、不访问数据库/网络。加载权重由 audio_dog.model 负责，
     且必须使用本模块返回的已校验路径；权重 SHA 校验必须先于任何 torch.load。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.7；model_data/audio_model/README.md
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
from typing import Any

from .contracts import (
    ACTIVE_DOG_FOLD_COUNT,
    ACTIVE_DOG_HEAD_TYPE,
    ACTIVE_DOG_VERSION,
    ANIMAL_LABELS,
    DOG_LABELS,
    FEATURE_DIM,
    HOP_SECONDS,
    PACKAGE_NAME,
    PREPROCESSING_CONTRACT,
    SAMPLE_RATE_HZ,
    SPECIES_LABELS,
    WINDOW_SECONDS,
)


REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MODEL_DIR = REPO_ROOT / "model_data" / "audio_model"
MANIFEST_FILENAME = "model_asset_manifest.json"
SHA256_PATTERN = re.compile(r"^[0-9a-fA-F]{64}$")

REQUIRED_ROLES = (
    "deployment_config",
    "model_registry",
    "species_gate_config",
    "animal_gate_config",
    "dog_label_config",
    "shared_beats_checkpoint",
    "species_gate_checkpoint",
    "animal_gate_checkpoint",
    "dog_head_manifest",
    "dog_head_checkpoint",
)


class AssetValidationError(ValueError):
    """资产缺失、哈希不符或配置/清单互相矛盾。"""


@dataclass(frozen=True)
class VerifiedFile:
    role: str
    path: Path
    relative_path: str
    bytes: int
    sha256: str

    def to_dict(self) -> dict:
        return {
            "role": self.role,
            "path": self.relative_path,
            "bytes": self.bytes,
            "sha256": self.sha256,
        }


@dataclass(frozen=True)
class VerifiedAssets:
    """已通过 SHA-256 与一致性检查的资产集合；供 model 层加载权重。"""

    model_dir: Path
    manifest_path: Path
    manifest: dict[str, Any]
    files: dict[str, VerifiedFile]
    deployment: dict[str, Any]
    registry: dict[str, Any]
    dog_manifest: dict[str, Any]
    species_gate_config: dict[str, Any]
    animal_gate_config: dict[str, Any]
    dog_label_config: dict[str, Any]
    dog_version: str
    dog_manifest_sha256: str
    beats_sha256: str
    dog_checkpoint_sha256: str
    species_gate_sha256: str
    animal_gate_sha256: str
    dog_labels: tuple[str, ...]
    checks_passed: tuple[str, ...]
    total_bytes: int

    @property
    def embedding_ids(self) -> dict[str, str]:
        from .contracts import BASE_EMBEDDING_ID, TUNED_EMBEDDING_ID

        return {"base": BASE_EMBEDDING_ID, "tuned": TUNED_EMBEDDING_ID}

    def summary(self) -> dict[str, Any]:
        return {
            "ok": True,
            "model_dir": display_path(self.model_dir),
            "manifest_file": display_path(self.manifest_path),
            "package_name": self.deployment.get("package_name"),
            "active_dog_head": {
                "species": "dog",
                "version": self.dog_version,
                "head_type": self.dog_manifest.get("head_type"),
                "fold_count": self.dog_manifest.get("fold_count"),
            },
            "preprocessing_contract": self.deployment.get("preprocessing_contract"),
            "window": {
                "sample_rate_hz": self.deployment.get("sample_rate_hz"),
                "window_seconds": self.deployment.get("window_seconds"),
                "hop_seconds": self.deployment.get("hop_seconds"),
            },
            "embedding_dim": self.deployment.get("feature_dim"),
            "embedding_ids": self.embedding_ids,
            "asset_count": len(self.files),
            "total_bytes": self.total_bytes,
            "asset_hashes": {role: verified.to_dict() for role, verified in self.files.items()},
            "checks_passed": list(self.checks_passed),
            "upstream_registry": {
                "active": dict(self.registry.get("active", {})),
                "available_versions": {
                    species: sorted(models.keys())
                    for species, models in self.registry.get("models", {}).items()
                    if isinstance(models, dict)
                },
                "note": "registry 为上游原样文件；仅活跃狗头被 vendored，cat/dog-v1 文件不在本目录，加载器不会读取它们。",
            },
            "config_asset_versions": {
                "species_gate_config_asset_version": self.species_gate_config.get("asset_version"),
                "animal_gate_config_asset_version": self.animal_gate_config.get("asset_version"),
            },
            "not_vendored": self.manifest.get("not_vendored", []),
        }


def display_path(path: str | Path) -> str:
    """仓库内路径显示为 POSIX 相对路径，仓库外保留原路径（不写入仓库文档）。"""
    resolved = Path(path).resolve()
    try:
        return resolved.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return str(path)


def sha256_file(path: str | Path) -> str:
    """流式计算文件 SHA-256。"""
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _read_json(path: Path, name: str) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise AssetValidationError(f"cannot read {name} ({display_path(path)}): {exc}") from exc
    if not isinstance(payload, dict):
        raise AssetValidationError(f"{name} must be a JSON object: {display_path(path)}")
    return payload


def _expect(condition: bool, message: str) -> None:
    if not condition:
        raise AssetValidationError(message)


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _safe_relative_parts(relative_path: object, role: str) -> tuple[str, ...]:
    _expect(isinstance(relative_path, str) and bool(relative_path), f"asset {role!r} must declare a non-empty relative path")
    text = str(relative_path)
    _expect("\\" not in text, f"asset {role!r} path must use POSIX separators: {text!r}")
    pure = PurePosixPath(text)
    _expect(not pure.is_absolute(), f"asset {role!r} path must be relative: {text!r}")
    _expect(bool(pure.parts), f"asset {role!r} path must not be empty")
    _expect(all(part not in ("", ".", "..") for part in pure.parts), f"asset {role!r} path must not contain traversal segments: {text!r}")
    _expect(not re.match(r"^[A-Za-z]:", text), f"asset {role!r} path must not contain a drive prefix: {text!r}")
    return pure.parts


def verify_manifest_entries(model_dir: str | Path, manifest: dict[str, Any]) -> dict[str, VerifiedFile]:
    """按清单逐项校验文件大小与 SHA-256；任何缺失、越界或哈希不符都抛 AssetValidationError。"""
    root = Path(model_dir).resolve()
    _expect(manifest.get("schema_version") == 1 and not isinstance(manifest.get("schema_version"), bool), "manifest schema_version must be 1")
    entries = manifest.get("files")
    _expect(isinstance(entries, list) and len(entries) > 0, "manifest files must be a non-empty list")
    verified: dict[str, VerifiedFile] = {}
    for index, entry in enumerate(entries):
        _expect(isinstance(entry, dict), f"manifest files[{index}] must be an object")
        role = entry.get("role")
        _expect(isinstance(role, str) and bool(role), f"manifest files[{index}].role must be a non-empty string")
        _expect(role not in verified, f"manifest role {role!r} is duplicated")
        parts = _safe_relative_parts(entry.get("path"), str(role))
        candidate = root.joinpath(*parts).resolve()
        try:
            candidate.relative_to(root)
        except ValueError as exc:
            raise AssetValidationError(f"asset {role!r} escapes model directory: {entry.get('path')!r}") from exc
        _expect(candidate != root, f"asset {role!r} path must point to a file")
        _expect(candidate.is_file(), f"asset {role!r} is missing: {display_path(candidate)}")
        declared_bytes = entry.get("bytes")
        _expect(isinstance(declared_bytes, int) and not isinstance(declared_bytes, bool) and declared_bytes >= 0, f"asset {role!r} must declare non-negative integer bytes")
        actual_bytes = candidate.stat().st_size
        _expect(actual_bytes == declared_bytes, f"asset {role!r} size mismatch for {display_path(candidate)}: expected {declared_bytes}, got {actual_bytes}")
        declared_sha = entry.get("sha256")
        _expect(isinstance(declared_sha, str) and bool(SHA256_PATTERN.fullmatch(declared_sha)), f"asset {role!r} must declare a 64-hex SHA-256")
        actual_sha = sha256_file(candidate)
        _expect(actual_sha.lower() == declared_sha.lower(), f"asset {role!r} SHA-256 mismatch for {display_path(candidate)}: expected {declared_sha.lower()}, got {actual_sha}")
        verified[str(role)] = VerifiedFile(
            role=str(role),
            path=candidate,
            relative_path=PurePosixPath(*parts).as_posix(),
            bytes=actual_bytes,
            sha256=actual_sha,
        )
    return verified


def _require_role(files: dict[str, VerifiedFile], role: str) -> VerifiedFile:
    _expect(role in files, f"required asset role {role!r} is missing from manifest")
    return files[role]


def load_and_verify_assets(model_dir: str | Path = DEFAULT_MODEL_DIR) -> VerifiedAssets:
    """校验运行时资产与上游配置/清单的一致性；不加载任何 torch checkpoint。"""
    root = Path(model_dir).resolve()
    _expect(root.is_dir(), f"model directory does not exist: {display_path(root)}")
    manifest_path = root / MANIFEST_FILENAME
    _expect(manifest_path.is_file(), f"model asset manifest is missing: {display_path(manifest_path)}")
    manifest = _read_json(manifest_path, "model asset manifest")
    files = verify_manifest_entries(root, manifest)
    for role in REQUIRED_ROLES:
        _require_role(files, role)
    checks: list[str] = [f"manifest: {len(files)} files match declared bytes and SHA-256", f"required roles: {len(REQUIRED_ROLES)} present"]

    deployment = _read_json(files["deployment_config"].path, "deployment config")
    registry = _read_json(files["model_registry"].path, "model registry")
    dog_manifest = _read_json(files["dog_head_manifest"].path, "dog head manifest")
    species_gate_config = _read_json(files["species_gate_config"].path, "species gate config")
    animal_gate_config = _read_json(files["animal_gate_config"].path, "animal gate config")
    dog_label_config = _read_json(files["dog_label_config"].path, "dog label config")
    checks.append("configs: deployment/model_registry/dog manifest/gates/labels parsed")

    # --- deployment.json ---
    _expect(deployment.get("package_name") == PACKAGE_NAME, f"deployment package_name must be {PACKAGE_NAME!r}")
    _expect(deployment.get("sample_rate_hz") == SAMPLE_RATE_HZ and not isinstance(deployment.get("sample_rate_hz"), bool), "deployment sample_rate_hz must be 16000")
    _expect(_is_number(deployment.get("window_seconds")) and float(deployment["window_seconds"]) == WINDOW_SECONDS, "deployment window_seconds must be 3.0")
    _expect(_is_number(deployment.get("hop_seconds")) and float(deployment["hop_seconds"]) == HOP_SECONDS, "deployment hop_seconds must be 1.5")
    _expect(deployment.get("feature_dim") == FEATURE_DIM and not isinstance(deployment.get("feature_dim"), bool), "deployment feature_dim must be 768")
    _expect(deployment.get("preprocessing_contract") == PREPROCESSING_CONTRACT, f"deployment preprocessing_contract must be {PREPROCESSING_CONTRACT!r}")
    beats_cfg = deployment.get("beats")
    _expect(isinstance(beats_cfg, dict), "deployment beats must be an object")
    _expect(beats_cfg.get("checkpoint") == files["shared_beats_checkpoint"].relative_path, "deployment beats.checkpoint must match the vendored shared BEATs path")
    _expect(isinstance(beats_cfg.get("sha256"), str) and beats_cfg["sha256"].lower() == files["shared_beats_checkpoint"].sha256, "deployment beats.sha256 must match the vendored shared BEATs SHA-256")
    checks.append("deployment: 16 kHz / 3 s / hop 1.5 s / 768-d / preprocessing contract / BEATs SHA-256")

    species_gate_cfg = deployment.get("species_gate")
    _expect(isinstance(species_gate_cfg, dict), "deployment species_gate must be an object")
    _expect(species_gate_cfg.get("checkpoint") == files["species_gate_checkpoint"].relative_path, "deployment species_gate.checkpoint must match the vendored species gate path")
    _expect(species_gate_cfg.get("labels") == list(SPECIES_LABELS), f"deployment species_gate.labels must be {list(SPECIES_LABELS)}")
    thresholds = species_gate_cfg.get("thresholds")
    _expect(isinstance(thresholds, dict) and set(thresholds) == {"cat", "dog"}, "deployment species_gate.thresholds must contain cat and dog")
    for name, value in thresholds.items():
        _expect(_is_number(value) and 0.0 <= float(value) <= 1.0, f"deployment species gate threshold for {name} must be in [0, 1]")
    animal_cfg = deployment.get("animal_gate")
    _expect(isinstance(animal_cfg, dict) and animal_cfg.get("enabled") is True, "deployment animal_gate must be enabled")
    _expect(animal_cfg.get("checkpoint") == files["animal_gate_checkpoint"].relative_path, "deployment animal_gate.checkpoint must match the vendored animal gate path")
    _expect(animal_cfg.get("labels") == list(ANIMAL_LABELS), f"deployment animal_gate.labels must be {list(ANIMAL_LABELS)}")
    _expect(_is_number(animal_cfg.get("threshold")) and 0.0 <= float(animal_cfg["threshold"]) <= 1.0, "deployment animal_gate.threshold must be in [0, 1]")
    _expect(animal_cfg.get("apply_to_species") == ["cat", "dog"], "deployment animal_gate.apply_to_species must be [cat, dog]")
    checks.append("deployment: species/animal gate paths, labels and thresholds")

    emotion_heads = deployment.get("emotion_heads")
    _expect(isinstance(emotion_heads, dict), "deployment emotion_heads must be an object")
    dog_cfg = emotion_heads.get("dog")
    _expect(isinstance(dog_cfg, dict), "deployment emotion_heads.dog must be an object")
    _expect(dog_cfg.get("labels") == list(DOG_LABELS), f"deployment dog labels must be {list(DOG_LABELS)}")
    _expect(dog_cfg.get("labels_config") == files["dog_label_config"].relative_path, "deployment dog labels_config must match vendored dog label config")
    _expect(dog_label_config.get("species") == "dog", "dog label config species must be dog")
    _expect(dog_label_config.get("labels") == list(DOG_LABELS), f"dog label config labels must be {list(DOG_LABELS)}")
    label_map = dog_label_config.get("label_map")
    _expect(isinstance(label_map, dict) and bool(label_map), "dog label config must contain a non-empty label_map")
    _expect(all(isinstance(value, str) and value in DOG_LABELS for value in label_map.values()), "dog label_map values must all be in the dog 4-class label set")
    checks.append("labels: dog 4-class order bark/growl/whine/acute and label_map")

    # --- model_registry.json ---
    _expect(registry.get("schema_version") == 1 and not isinstance(registry.get("schema_version"), bool), "model registry schema_version must be 1")
    active = registry.get("active")
    models = registry.get("models")
    _expect(isinstance(active, dict), "model registry active must be an object")
    _expect(isinstance(models, dict), "model registry models must be an object")
    _expect(active.get("dog") == ACTIVE_DOG_VERSION, f"active dog head must be {ACTIVE_DOG_VERSION!r}, got {active.get('dog')!r}")
    dog_models = models.get("dog")
    _expect(isinstance(dog_models, dict), "model registry models.dog must be an object")
    dog_entry = dog_models.get(ACTIVE_DOG_VERSION)
    _expect(isinstance(dog_entry, dict), f"model registry is missing active dog version {ACTIVE_DOG_VERSION!r}")
    expected_version_dir = f"models/heads/dog/{ACTIVE_DOG_VERSION}"
    expected_manifest_path = f"{expected_version_dir}/manifest.json"
    _expect(dog_entry.get("manifest") == expected_manifest_path, f"registry dog manifest path must be {expected_manifest_path}")
    _expect(dog_entry.get("manifest") == files["dog_head_manifest"].relative_path, "registry dog manifest path must match vendored manifest")
    _expect(isinstance(dog_entry.get("manifest_sha256"), str) and dog_entry["manifest_sha256"].lower() == files["dog_head_manifest"].sha256, "registry dog manifest_sha256 must match vendored manifest SHA-256")
    if "cat" in models and isinstance(models["cat"], dict):
        checks.append(f"registry: active.cat={active.get('cat')!r} recorded but not vendored; active.dog={ACTIVE_DOG_VERSION}")
    else:
        checks.append(f"registry: active.dog={ACTIVE_DOG_VERSION}")

    # --- dog head manifest ---
    _expect(dog_manifest.get("schema_version") == 1 and not isinstance(dog_manifest.get("schema_version"), bool), "dog manifest schema_version must be 1")
    _expect(dog_manifest.get("species") == "dog", "dog manifest species must be dog")
    _expect(dog_manifest.get("version") == ACTIVE_DOG_VERSION, f"dog manifest version must be {ACTIVE_DOG_VERSION!r}")
    _expect(dog_manifest.get("labels") == list(DOG_LABELS), f"dog manifest labels must be {list(DOG_LABELS)}")
    _expect(dog_manifest.get("feature_dim") == FEATURE_DIM and not isinstance(dog_manifest.get("feature_dim"), bool), "dog manifest feature_dim must be 768")
    _expect(dog_manifest.get("head_type") == ACTIVE_DOG_HEAD_TYPE, f"dog manifest head_type must be {ACTIVE_DOG_HEAD_TYPE!r}")
    _expect(dog_manifest.get("fold_count") == ACTIVE_DOG_FOLD_COUNT and not isinstance(dog_manifest.get("fold_count"), bool), "dog manifest fold_count must be 1 for tuned_linear")
    _expect(isinstance(dog_manifest.get("beats_sha256"), str) and dog_manifest["beats_sha256"].lower() == files["shared_beats_checkpoint"].sha256, "dog manifest beats_sha256 must match vendored shared BEATs SHA-256")
    _expect(dog_manifest.get("preprocessing_contract") == PREPROCESSING_CONTRACT, f"dog manifest preprocessing_contract must be {PREPROCESSING_CONTRACT!r}")
    checkpoints = dog_manifest.get("checkpoints")
    _expect(isinstance(checkpoints, list) and len(checkpoints) == 1, "dog manifest must list exactly one checkpoint")
    checkpoint = checkpoints[0]
    _expect(isinstance(checkpoint, dict), "dog manifest checkpoint entry must be an object")
    _expect(checkpoint.get("path") == "classifier.pt", "dog manifest checkpoint path must be classifier.pt")
    _expect(files["dog_head_checkpoint"].relative_path == f"{expected_version_dir}/classifier.pt", "vendored dog checkpoint path must be the active version directory classifier.pt")
    _expect(isinstance(checkpoint.get("sha256"), str) and checkpoint["sha256"].lower() == files["dog_head_checkpoint"].sha256, "dog manifest checkpoint sha256 must match vendored classifier.pt")
    checks.append("dog head: tuned_linear / single fold / classifier.pt SHA-256 / BEATs SHA-256 / 768-d / labels")

    # --- gate configs ---
    _expect(species_gate_config.get("labels") == list(SPECIES_LABELS), f"species_gate.json labels must be {list(SPECIES_LABELS)}")
    _expect(isinstance(species_gate_config.get("asset_version"), str) and bool(species_gate_config["asset_version"]), "species_gate.json must declare asset_version")
    _expect(animal_gate_config.get("labels") == list(ANIMAL_LABELS), f"animal_gate.json labels must be {list(ANIMAL_LABELS)}")
    _expect(isinstance(animal_gate_config.get("asset_version"), str) and bool(animal_gate_config["asset_version"]), "animal_gate.json must declare asset_version")
    checks.append("gate configs: labels/asset_version present (checkpoint-embedded versions compared at load time)")

    total_bytes = sum(item.bytes for item in files.values())
    return VerifiedAssets(
        model_dir=root,
        manifest_path=manifest_path,
        manifest=manifest,
        files=files,
        deployment=deployment,
        registry=registry,
        dog_manifest=dog_manifest,
        species_gate_config=species_gate_config,
        animal_gate_config=animal_gate_config,
        dog_label_config=dog_label_config,
        dog_version=ACTIVE_DOG_VERSION,
        dog_manifest_sha256=files["dog_head_manifest"].sha256,
        beats_sha256=files["shared_beats_checkpoint"].sha256,
        dog_checkpoint_sha256=files["dog_head_checkpoint"].sha256,
        species_gate_sha256=files["species_gate_checkpoint"].sha256,
        animal_gate_sha256=files["animal_gate_checkpoint"].sha256,
        dog_labels=DOG_LABELS,
        checks_passed=tuple(checks),
        total_bytes=total_bytes,
    )


__all__ = [
    "AssetValidationError",
    "DEFAULT_MODEL_DIR",
    "MANIFEST_FILENAME",
    "REQUIRED_ROLES",
    "REPO_ROOT",
    "VerifiedAssets",
    "VerifiedFile",
    "display_path",
    "load_and_verify_assets",
    "sha256_file",
    "verify_manifest_entries",
]
