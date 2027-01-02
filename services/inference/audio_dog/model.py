"""共享 BEATs + 门控 + 狗 tuned 头的组合推理（音频 Phase 0）。

模块名：audio_dog.model
职责：在通过 audio_dog.assets 校验后加载仓库内模型；对 16 kHz 单声道波形按契约切窗，
     一次前向同时产出 base 768 维嵌入（冻结 12 层 BEATs 均值池化）、tuned 768 维嵌入
     （冻结前 6 层 + 微调后 6 层均值池化）、动物/物种门控概率与狗四分类概率，并记录分阶段耗时。
      另提供 embedding-only 方法 extract_embeddings_only：只算被请求空间的 base/tuned 嵌入，
      不计算/不输出动物门控、物种门控与四分类概率（segment 候选切分使用）。
边界：仅本地 CPU/可选 CUDA 推理；不访问数据库、不起 HTTP 服务、不修改 services/inference/main.py；
     唯一允许的 torch.load(weights_only=False) 是已由 assets 校验 SHA-256 的本地 BEATs 文件，其余 checkpoint 全部 weights_only=True。
     不把模型输出当人工真值，不做业务阈值判定（0.40/0.70 仅为待校准初值）。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

from dataclasses import dataclass
import importlib
import platform
import sys
from pathlib import Path
import time
from typing import Any, Sequence

import numpy as np
import torch

from .assets import (
    DEFAULT_MODEL_DIR,
    VerifiedAssets,
    display_path,
    load_and_verify_assets,
    sha256_file,
)
from .audio_io import slice_windows
from .contracts import (
    ACTIVE_DOG_VERSION,
    ANIMAL_LABELS,
    BASE_EMBEDDING_ID,
    DOG_LABELS,
    FEATURE_DIM,
    HOP_SECONDS,
    PREPROCESSING_CONTRACT,
    SAMPLE_RATE_HZ,
    SPECIES_LABELS,
    SPECIES_LABELS_ZH,
    ANIMAL_LABELS_ZH,
    TUNED_EMBEDDING_ID,
    WINDOW_SECONDS,
    WindowSpec,
    plan_windows,
)
from .heads import (
    ProbabilityGate,
    TunedDogHead,
    load_probability_gate,
    load_tuned_dog_head,
)


VENDOR_BEATS_DIR = Path(__file__).resolve().parent / "vendor" / "beats"
BEATS_SOURCE_FILES = ("BEATs.py", "backbone.py", "modules.py", "quantizer.py", "Tokenizers.py", "__init__.py")


@dataclass(frozen=True)
class EmbeddingResult:
    """逐窗提取结果；概率按标签顺序存储，嵌入为未归一化的 float32 原始输出。"""

    plan: tuple[WindowSpec, ...]
    base: np.ndarray
    tuned: np.ndarray
    animal_probs: np.ndarray
    species_probs: np.ndarray
    dog_probs: np.ndarray
    batch_size: int
    duration_seconds: float
    timings: dict[str, float]

    @property
    def window_count(self) -> int:
        return len(self.plan)


@dataclass(frozen=True)
class EmbeddingOnlyResult:
    """embedding-only 逐窗结果：仅含被请求空间的未归一化 float32 嵌入，不计算门控/四分类概率。"""

    plan: tuple[WindowSpec, ...]
    spaces: tuple[str, ...]
    base: np.ndarray | None
    tuned: np.ndarray | None
    batch_size: int
    duration_seconds: float
    timings: dict[str, float]

    @property
    def window_count(self) -> int:
        return len(self.plan)

    def embeddings(self, space: str) -> np.ndarray:
        """返回指定空间的逐窗未归一化嵌入；未请求该空间时报错，避免误用另一空间。"""
        if space == "base" and self.base is not None:
            return self.base
        if space == "tuned" and self.tuned is not None:
            return self.tuned
        raise ValueError(f"space {space!r} was not computed; requested spaces: {list(self.spaces)}")


def _sync(device: torch.device) -> None:
    if device.type == "cuda":
        torch.cuda.synchronize(device)


def _vendor_source_info() -> dict[str, Any]:
    files: dict[str, dict[str, Any]] = {}
    for name in BEATS_SOURCE_FILES:
        path = VENDOR_BEATS_DIR / name
        if not path.is_file():
            raise FileNotFoundError(f"vendored BEATs source is missing: {display_path(path)}")
        files[name] = {"bytes": path.stat().st_size, "sha256": sha256_file(path)}
    license_path = VENDOR_BEATS_DIR / "LICENSE"
    if not license_path.is_file():
        raise FileNotFoundError(f"vendored BEATs LICENSE is missing: {display_path(license_path)}")
    return {
        "source": "Microsoft BEATs (MIT), copied verbatim from upstream package pet_voice/beats",
        "directory": display_path(VENDOR_BEATS_DIR),
        "files": files,
        "license": display_path(license_path),
    }


def _load_beats_backbone(assets: VerifiedAssets, device: torch.device) -> tuple[torch.nn.Module, dict[str, Any]]:
    """导入 vendored BEATs 源码并加载已校验的共享 checkpoint。

    注意：这是本模块唯一一次 ``torch.load(weights_only=False)``。BEATs checkpoint 的 cfg 是
    Python 内建字典，需要非 weights_only 加载；调用前 assets 已对文件做 SHA-256 校验，
    且路径只能来自仓库内 model_asset_manifest.json 声明的本地文件。
    """
    source_dir = VENDOR_BEATS_DIR.resolve()
    source_info = _vendor_source_info()
    if str(source_dir) not in sys.path:
        sys.path.insert(0, str(source_dir))
    for name in ("BEATs", "backbone", "modules"):
        existing = sys.modules.get(name)
        if existing is not None:
            existing_file = Path(getattr(existing, "__file__", "")).resolve()
            if existing_file.parent != source_dir:
                raise ImportError(f"module {name!r} was already imported from {existing_file}; expected {source_dir}")
    beats_module = importlib.import_module("BEATs")
    backbone_module = importlib.import_module("backbone")
    modules_module = importlib.import_module("modules")
    for name, module in (("BEATs", beats_module), ("backbone", backbone_module), ("modules", modules_module)):
        loaded_file = Path(getattr(module, "__file__", "")).resolve()
        if loaded_file.parent != source_dir:
            raise ImportError(f"loaded {name} from {loaded_file}, expected {source_dir / (name + '.py')}")
    checkpoint_path = assets.files["shared_beats_checkpoint"].path
    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=False)
    if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get("cfg"), dict):
        raise ValueError("BEATs checkpoint must contain cfg and model mappings")
    if not isinstance(checkpoint.get("model"), dict):
        raise ValueError("BEATs checkpoint is missing model state")
    config = beats_module.BEATsConfig(checkpoint["cfg"])
    if int(getattr(config, "encoder_embed_dim", -1)) != FEATURE_DIM:
        raise ValueError("BEATs checkpoint must declare 768-dimensional encoder embeddings")
    if int(getattr(config, "encoder_layers", -1)) != 12 or bool(getattr(config, "layer_norm_first", True)):
        raise ValueError("BEATs checkpoint must declare 12 encoder layers with layer_norm_first=False")
    import warnings

    with warnings.catch_warnings():
        # 上游 BEATs 使用已弃用的 torch.nn.utils.weight_norm；仅抑制该构造告警，不隐藏其他警告。
        warnings.filterwarnings("ignore", message=".*weight_norm.*", category=FutureWarning)
        model = beats_module.BEATs(config)
    try:
        incompatible = model.load_state_dict(checkpoint["model"], strict=False)
    except RuntimeError as exc:
        raise ValueError(f"BEATs checkpoint does not match its bundled implementation: {exc}") from exc
    model = model.to(device).eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    if len(model.encoder.layers) != 12 or model.encoder.layer_norm_first:
        raise ValueError("unexpected BEATs encoder layout after loading")
    return model, {
        **source_info,
        "checkpoint": assets.files["shared_beats_checkpoint"].relative_path,
        "checkpoint_sha256": assets.beats_sha256,
        "load_state_dict_missing_keys": len(incompatible.missing_keys),
        "load_state_dict_unexpected_keys": len(incompatible.unexpected_keys),
        "model_cfg": {
            "encoder_layers": int(getattr(config, "encoder_layers", 0)),
            "encoder_embed_dim": int(getattr(config, "encoder_embed_dim", 0)),
            "encoder_attention_heads": int(getattr(config, "encoder_attention_heads", 0)),
            "input_patch_size": int(getattr(config, "input_patch_size", 0)),
            "relative_position_embedding": bool(getattr(config, "relative_position_embedding", False)),
            "layer_norm_first": bool(getattr(config, "layer_norm_first", False)),
        },
    }


class AudioDogModel:
    """已校验的狗声嵌入/门控/四分类推理模型；一次前向同时计算 base 与 tuned。"""

    def __init__(
        self,
        *,
        assets: VerifiedAssets,
        device: torch.device,
        base_model: torch.nn.Module,
        beats_info: dict[str, Any],
        species_gate: ProbabilityGate,
        animal_gate: ProbabilityGate,
        dog_head: TunedDogHead,
    ) -> None:
        self.assets = assets
        self.device = device
        self.base_model = base_model
        self.encoder = base_model.encoder
        self.layers = self.encoder.layers
        self.dog_head = dog_head
        self.depth = dog_head.depth
        self.shared_layers = len(self.layers) - self.depth
        if self.shared_layers <= 0:
            raise ValueError("invalid tuned tail depth")
        self.species_gate = species_gate
        self.animal_gate = animal_gate
        self.beats_info = beats_info
        self._metadata = self._build_metadata()

    @classmethod
    def load(cls, model_dir: str | Path = DEFAULT_MODEL_DIR, *, device: str = "cpu", verified_assets: VerifiedAssets | None = None) -> "AudioDogModel":
        """校验资产 SHA-256 后加载共享 BEATs、门控与活跃狗头。

        verified_assets 可由调用方先用 assets.load_and_verify_assets 校验后传入，避免同一进程重复哈希校验
        （segment 先校验资产算缓存 key，再在需要时加载模型）；仍只接受已校验的受管资产，不接受任意权重路径。
        """
        if verified_assets is not None:
            if not isinstance(verified_assets, VerifiedAssets):
                raise TypeError("verified_assets must be a VerifiedAssets instance")
            assets = verified_assets
        else:
            assets = load_and_verify_assets(model_dir)
        device_value = torch.device(device)
        if device_value.type == "cuda" and not torch.cuda.is_available():
            raise ValueError("CUDA was requested but is not available in this Python environment")
        base_model, beats_info = _load_beats_backbone(assets, device_value)
        deployment = assets.deployment
        species_thresholds = deployment["species_gate"]["thresholds"]
        animal_threshold = float(deployment["animal_gate"]["threshold"])
        species_gate = load_probability_gate(
            assets.files["species_gate_checkpoint"].path,
            SPECIES_LABELS,
            kind="species gate",
            expected_zh=SPECIES_LABELS_ZH,
        ).to(device_value)
        animal_gate = load_probability_gate(
            assets.files["animal_gate_checkpoint"].path,
            ANIMAL_LABELS,
            kind="animal gate",
            expected_zh=ANIMAL_LABELS_ZH,
        ).to(device_value)
        if list(species_gate.labels) != list(deployment["species_gate"]["labels"]):
            raise ValueError("species gate checkpoint labels do not match deployment config")
        if list(animal_gate.labels) != list(deployment["animal_gate"]["labels"]):
            raise ValueError("animal gate checkpoint labels do not match deployment config")
        dog_head = load_tuned_dog_head(
            assets.files["dog_head_checkpoint"].path,
            encoder_layers=base_model.encoder.layers,
            layer_norm_first=base_model.encoder.layer_norm_first,
            beats_sha256=assets.beats_sha256,
            expected_labels=DOG_LABELS,
        )
        dog_head.move_to(device_value)
        instance = cls(
            assets=assets,
            device=device_value,
            base_model=base_model,
            beats_info=beats_info,
            species_gate=species_gate,
            animal_gate=animal_gate,
            dog_head=dog_head,
        )
        instance._metadata = instance._build_metadata(
            species_thresholds={key: float(value) for key, value in species_thresholds.items()},
            animal_threshold=animal_threshold,
        )
        return instance

    def _build_metadata(self, *, species_thresholds: dict[str, float] | None = None, animal_threshold: float | None = None) -> dict[str, Any]:
        assets = self.assets
        deployment = assets.deployment
        if species_thresholds is None:
            species_thresholds = {key: float(value) for key, value in deployment["species_gate"]["thresholds"].items()}
        if animal_threshold is None:
            animal_threshold = float(deployment["animal_gate"]["threshold"])
        species_cfg_version = assets.species_gate_config.get("asset_version")
        animal_cfg_version = assets.animal_gate_config.get("asset_version")
        species_checkpoint_version = self.species_gate.checkpoint_version
        animal_checkpoint_version = self.animal_gate.checkpoint_version
        version_notes = []
        if self.animal_gate.checkpoint_version and animal_cfg_version and self.animal_gate.checkpoint_version != animal_cfg_version:
            version_notes.append(
                f"animal gate checkpoint version {self.animal_gate.checkpoint_version!r} differs from config animal_gate.json asset_version {animal_cfg_version!r}; loader pins both files by SHA-256, not by version string"
            )
        if species_cfg_version and species_checkpoint_version and species_cfg_version != species_checkpoint_version:
            version_notes.append(
                f"species gate checkpoint version {species_checkpoint_version!r} differs from config species_gate.json asset_version {species_cfg_version!r}"
            )
        if species_cfg_version and species_checkpoint_version is None:
            version_notes.append(
                "species gate checkpoint does not embed a version string; config asset_version is recorded for provenance only"
            )
        return {
            "model_dir": display_path(assets.model_dir),
            "package_name": deployment.get("package_name"),
            "active_dog_head": {
                "species": "dog",
                "version": assets.dog_version,
                "head_type": assets.dog_manifest.get("head_type"),
                "fold_count": assets.dog_manifest.get("fold_count"),
                "manifest_sha256": assets.dog_manifest_sha256,
                "checkpoint_path": assets.files["dog_head_checkpoint"].relative_path,
                "checkpoint_sha256": assets.dog_checkpoint_sha256,
                "head_metadata": self.dog_head.metadata(),
            },
            "preprocessing": {
                "sample_rate_hz": SAMPLE_RATE_HZ,
                "window_seconds": WINDOW_SECONDS,
                "hop_seconds": HOP_SECONDS,
                "feature_dim": FEATURE_DIM,
                "preprocessing_contract": PREPROCESSING_CONTRACT,
                "short_audio": "zero-pad right to 3 s",
                "tail_window": "append tail-aligned window when last regular start != n - window",
            },
            "embedding_spaces": {
                "base": {
                    "id": BASE_EMBEDDING_ID,
                    "dimension": FEATURE_DIM,
                    "extractor": "frozen shared BEATs: 12 transformer layers + mean pooling (BeatsEncoder.encode)",
                    "used_by": ["species gate", "animal gate"],
                },
                "tuned": {
                    "id": TUNED_EMBEDDING_ID,
                    "dimension": FEATURE_DIM,
                    "extractor": "dog-v2-beats6: frozen first 6 layers + fine-tuned last 6 layers (half->float) + mean pooling (TunedLinear.encode); classifier uses center/scale + linear head",
                    "used_by": ["dog 4-class head"],
                },
                "warning": "base 与 tuned 是不同 768 维空间；不得混用或直接比较，亦不得当作个体声纹。",
            },
            "labels": {
                "dog_4class": list(DOG_LABELS),
                "dog_4class_zh": {"bark": "犬吠", "growl": "低吼", "whine": "呜咽", "acute": "尖细叫声"},
                "species_gate": list(SPECIES_LABELS),
                "species_gate_zh": dict(SPECIES_LABELS_ZH),
                "animal_gate": list(ANIMAL_LABELS),
                "animal_gate_zh": dict(ANIMAL_LABELS_ZH),
            },
            "gates": {
                "species": self.species_gate.metadata(),
                "animal": self.animal_gate.metadata(),
                "config_versions": {
                    "species_gate_config_asset_version": species_cfg_version,
                    "animal_gate_config_asset_version": animal_cfg_version,
                    "species_gate_checkpoint_version": species_checkpoint_version,
                    "animal_gate_checkpoint_version": animal_checkpoint_version,
                },
                "version_notes": version_notes,
            },
            "deployment_thresholds": {
                "animal": animal_threshold,
                "species": {"cat": species_thresholds.get("cat"), "dog": species_thresholds.get("dog")},
                "note": "模型包 deployment.json 的参考阈值（policy_owner=caller_backend）；本实验未校准，未据此做自动发布/丢弃，也未采用 0.40/0.70 业务初值。",
            },
            "hashes": {
                "shared_beats_sha256": assets.beats_sha256,
                "dog_manifest_sha256": assets.dog_manifest_sha256,
                "dog_checkpoint_sha256": assets.dog_checkpoint_sha256,
                "species_gate_checkpoint_sha256": assets.species_gate_sha256,
                "animal_gate_checkpoint_sha256": assets.animal_gate_sha256,
                "model_registry_sha256": assets.files["model_registry"].sha256,
                "deployment_config_sha256": assets.files["deployment_config"].sha256,
                "species_gate_config_sha256": assets.files["species_gate_config"].sha256,
                "animal_gate_config_sha256": assets.files["animal_gate_config"].sha256,
                "dog_label_config_sha256": assets.files["dog_label_config"].sha256,
            },
            "beats_source": self.beats_info,
            "runtime": {
                "device": str(self.device),
                "torch_version": torch.__version__,
                "torch_num_threads": torch.get_num_threads(),
                "python_version": platform.python_version(),
            },
            "asset_verification": {
                "manifest_file": display_path(assets.manifest_path),
                "asset_count": len(assets.files),
                "total_bytes": assets.total_bytes,
                "checks_passed": list(assets.checks_passed),
            },
        }

    @property
    def metadata(self) -> dict[str, Any]:
        return self._metadata

    def reference_threshold_summary(self) -> dict[str, Any]:
        """仅返回模型包参考阈值与标签，不做业务阈值判断。"""
        return {
            "animal_threshold": self._metadata["deployment_thresholds"]["animal"],
            "species_thresholds": dict(self._metadata["deployment_thresholds"]["species"]),
            "note": self._metadata["deployment_thresholds"]["note"],
        }

    def extract_embeddings(self, waveform: np.ndarray, *, batch_size: int = 8) -> EmbeddingResult:
        """对 16 kHz 单声道波形逐窗推理，返回 base/tuned 嵌入、门控/四分类概率与分阶段耗时。"""
        if isinstance(batch_size, bool) or not isinstance(batch_size, int) or batch_size <= 0:
            raise ValueError("batch_size must be a positive integer")
        data = np.asarray(waveform, dtype=np.float32)
        if data.ndim != 1 or data.size == 0:
            raise ValueError(f"waveform must be a non-empty 1-D 16 kHz array, got shape {data.shape}")
        if not np.isfinite(data).all():
            raise ValueError("waveform must contain only finite samples")
        plan = plan_windows(len(data))
        window_matrix = slice_windows(data, plan)
        windows_tensor = torch.from_numpy(window_matrix)  # CPU; BEATs preprocess (Kaldi fbank) runs on CPU
        window_count = len(plan)
        base_chunks: list[np.ndarray] = []
        tuned_chunks: list[np.ndarray] = []
        animal_chunks: list[np.ndarray] = []
        species_chunks: list[np.ndarray] = []
        dog_chunks: list[np.ndarray] = []
        timings = {
            "preprocess_seconds": 0.0,
            "encoder_setup_seconds": 0.0,
            "shared_layers_seconds": 0.0,
            "base_tail_seconds": 0.0,
            "tuned_tail_seconds": 0.0,
            "gates_seconds": 0.0,
            "dog_head_seconds": 0.0,
        }
        device = self.device
        started = time.perf_counter()
        for offset in range(0, window_count, batch_size):
            chunk = windows_tensor[offset : offset + batch_size]
            stage = time.perf_counter()
            fbank = self.base_model.preprocess(chunk)  # (n, frames, 128), Kaldi fbank on CPU, deterministic (no grad)
            _sync(device)
            timings["preprocess_seconds"] += time.perf_counter() - stage
            with torch.inference_mode():
                stage = time.perf_counter()
                features = fbank.unsqueeze(1).to(device)
                features = self.base_model.patch_embedding(features)
                features = features.flatten(2).transpose(1, 2)
                features = self.base_model.layer_norm(features)
                if self.base_model.post_extract_proj is not None:
                    features = self.base_model.post_extract_proj(features)
                features = self.base_model.dropout_input(features)
                encoder = self.encoder
                transformed = features + encoder.pos_conv(features.transpose(1, 2)).transpose(1, 2)
                transformed = encoder.layer_norm(transformed)
                x = transformed.transpose(0, 1)  # (seq, batch, 768)
                _sync(device)
                timings["encoder_setup_seconds"] += time.perf_counter() - stage
                stage = time.perf_counter()
                pos_bias = None
                for layer in self.layers[: self.shared_layers]:
                    x, _, pos_bias = layer(x, self_attn_padding_mask=None, need_weights=False, pos_bias=pos_bias)
                shared_x = x
                shared_pos_bias = pos_bias
                _sync(device)
                timings["shared_layers_seconds"] += time.perf_counter() - stage
                stage = time.perf_counter()
                base_x = shared_x
                base_pos_bias = shared_pos_bias
                for layer in self.layers[self.shared_layers :]:
                    base_x, _, base_pos_bias = layer(base_x, self_attn_padding_mask=None, need_weights=False, pos_bias=base_pos_bias)
                base_embeddings = base_x.transpose(0, 1).mean(dim=1)  # (n, 768) == BeatsEncoder.encode
                _sync(device)
                timings["base_tail_seconds"] += time.perf_counter() - stage
                stage = time.perf_counter()
                tuned_x = self.dog_head.run_tail(shared_x, shared_pos_bias)
                tuned_embeddings = tuned_x.mean(dim=0)  # (n, 768) == TunedLinear.encode
                _sync(device)
                timings["tuned_tail_seconds"] += time.perf_counter() - stage
            base_np = base_embeddings.detach().to(torch.float32).cpu().numpy()
            tuned_np = tuned_embeddings.detach().to(torch.float32).cpu().numpy()
            stage = time.perf_counter()
            animal_probs = self.animal_gate.predict_proba(base_np)
            species_probs = self.species_gate.predict_proba(base_np)
            timings["gates_seconds"] += time.perf_counter() - stage
            stage = time.perf_counter()
            dog_probs = self.dog_head.predict_proba(tuned_np)
            timings["dog_head_seconds"] += time.perf_counter() - stage
            base_chunks.append(base_np)
            tuned_chunks.append(tuned_np)
            animal_chunks.append(animal_probs)
            species_chunks.append(species_probs)
            dog_chunks.append(dog_probs)
        timings["total_forward_seconds"] = time.perf_counter() - started
        base_matrix = np.concatenate(base_chunks, axis=0).astype(np.float32, copy=False)
        tuned_matrix = np.concatenate(tuned_chunks, axis=0).astype(np.float32, copy=False)
        animal_matrix = np.concatenate(animal_chunks, axis=0).astype(np.float64, copy=False)
        species_matrix = np.concatenate(species_chunks, axis=0).astype(np.float64, copy=False)
        dog_matrix = np.concatenate(dog_chunks, axis=0).astype(np.float64, copy=False)
        expected = {
            "base": (window_count, FEATURE_DIM),
            "tuned": (window_count, FEATURE_DIM),
            "animal": (window_count, len(ANIMAL_LABELS)),
            "species": (window_count, len(SPECIES_LABELS)),
            "dog": (window_count, len(DOG_LABELS)),
        }
        actual = {
            "base": base_matrix.shape,
            "tuned": tuned_matrix.shape,
            "animal": animal_matrix.shape,
            "species": species_matrix.shape,
            "dog": dog_matrix.shape,
        }
        if actual != expected:
            raise ValueError(f"unexpected inference shapes: expected {expected}, got {actual}")
        for name, matrix in (("base", base_matrix), ("tuned", tuned_matrix), ("animal", animal_matrix), ("species", species_matrix), ("dog", dog_matrix)):
            if not np.isfinite(matrix).all():
                raise ValueError(f"{name} outputs contain non-finite values")
        timings = {key: round(value, 6) for key, value in timings.items()}
        timings["windows_per_second"] = round(window_count / max(timings["total_forward_seconds"], 1e-9), 3)
        return EmbeddingResult(
            plan=plan,
            base=base_matrix,
            tuned=tuned_matrix,
            animal_probs=animal_matrix,
            species_probs=species_matrix,
            dog_probs=dog_matrix,
            batch_size=batch_size,
            duration_seconds=len(data) / SAMPLE_RATE_HZ,
            timings=timings,
        )

    def extract_embeddings_only(
        self,
        waveform: np.ndarray,
        *,
        batch_size: int = 8,
        spaces: Sequence[str] = ("base", "tuned"),
    ) -> EmbeddingOnlyResult:
        """embedding-only 逐窗前向：只计算请求空间（base/tuned）的 768 维嵌入，不跑门控/四分类头。

        - spaces 可为 "base"、"tuned"、"base,tuned" 或序列；结果按请求顺序记录，绝不把两空间混算。
        - 与 extract_embeddings 共用同一前向路径（共享前 6 层只算一次）；仅被请求的尾部/均值池化会执行。
        - 不调用 species_gate/animal_gate/dog_head.predict_proba，不产生概率字段；timings 不含 gates/dog_head。
        - 前向步骤与 extract_embeddings 保持逐行等价（测试对拍 base/tuned 输出一致），修改任一处需同步。
        """
        if isinstance(batch_size, bool) or not isinstance(batch_size, int) or batch_size <= 0:
            raise ValueError("batch_size must be a positive integer")
        if isinstance(spaces, str):
            raw_spaces: tuple[str, ...] = tuple(part.strip() for part in spaces.split(",")) if spaces.strip() else ()
        else:
            raw_spaces = tuple(spaces)
        if not raw_spaces:
            raise ValueError("spaces must not be empty")
        requested: list[str] = []
        for space in raw_spaces:
            if space not in ("base", "tuned"):
                raise ValueError(f"unknown embedding space {space!r}; expected 'base' and/or 'tuned'")
            if space in requested:
                raise ValueError(f"duplicate embedding space {space!r}")
            requested.append(space)
        data = np.asarray(waveform, dtype=np.float32)
        if data.ndim != 1 or data.size == 0:
            raise ValueError(f"waveform must be a non-empty 1-D 16 kHz array, got shape {data.shape}")
        if not np.isfinite(data).all():
            raise ValueError("waveform must contain only finite samples")
        plan = plan_windows(len(data))
        window_matrix = slice_windows(data, plan)
        windows_tensor = torch.from_numpy(window_matrix)  # CPU; BEATs preprocess (Kaldi fbank) runs on CPU
        window_count = len(plan)
        want_base = "base" in requested
        want_tuned = "tuned" in requested
        base_chunks: list[np.ndarray] = []
        tuned_chunks: list[np.ndarray] = []
        timings: dict[str, float] = {
            "preprocess_seconds": 0.0,
            "encoder_setup_seconds": 0.0,
            "shared_layers_seconds": 0.0,
        }
        if want_base:
            timings["base_tail_seconds"] = 0.0
        if want_tuned:
            timings["tuned_tail_seconds"] = 0.0
        device = self.device
        started = time.perf_counter()
        for offset in range(0, window_count, batch_size):
            chunk = windows_tensor[offset : offset + batch_size]
            stage = time.perf_counter()
            fbank = self.base_model.preprocess(chunk)  # (n, frames, 128), Kaldi fbank on CPU, deterministic (no grad)
            _sync(device)
            timings["preprocess_seconds"] += time.perf_counter() - stage
            with torch.inference_mode():
                stage = time.perf_counter()
                features = fbank.unsqueeze(1).to(device)
                features = self.base_model.patch_embedding(features)
                features = features.flatten(2).transpose(1, 2)
                features = self.base_model.layer_norm(features)
                if self.base_model.post_extract_proj is not None:
                    features = self.base_model.post_extract_proj(features)
                features = self.base_model.dropout_input(features)
                encoder = self.encoder
                transformed = features + encoder.pos_conv(features.transpose(1, 2)).transpose(1, 2)
                transformed = encoder.layer_norm(transformed)
                x = transformed.transpose(0, 1)  # (seq, batch, 768)
                _sync(device)
                timings["encoder_setup_seconds"] += time.perf_counter() - stage
                stage = time.perf_counter()
                pos_bias = None
                for layer in self.layers[: self.shared_layers]:
                    x, _, pos_bias = layer(x, self_attn_padding_mask=None, need_weights=False, pos_bias=pos_bias)
                shared_x = x
                shared_pos_bias = pos_bias
                _sync(device)
                timings["shared_layers_seconds"] += time.perf_counter() - stage
                if want_base:
                    stage = time.perf_counter()
                    base_x = shared_x
                    base_pos_bias = shared_pos_bias
                    for layer in self.layers[self.shared_layers :]:
                        base_x, _, base_pos_bias = layer(base_x, self_attn_padding_mask=None, need_weights=False, pos_bias=base_pos_bias)
                    base_embeddings = base_x.transpose(0, 1).mean(dim=1)  # (n, 768) == BeatsEncoder.encode
                    _sync(device)
                    timings["base_tail_seconds"] += time.perf_counter() - stage
                if want_tuned:
                    stage = time.perf_counter()
                    tuned_x = self.dog_head.run_tail(shared_x, shared_pos_bias)
                    tuned_embeddings = tuned_x.mean(dim=0)  # (n, 768) == TunedLinear.encode
                    _sync(device)
                    timings["tuned_tail_seconds"] += time.perf_counter() - stage
            if want_base:
                base_chunks.append(base_embeddings.detach().to(torch.float32).cpu().numpy())
            if want_tuned:
                tuned_chunks.append(tuned_embeddings.detach().to(torch.float32).cpu().numpy())
        timings["total_forward_seconds"] = time.perf_counter() - started
        base_matrix = np.concatenate(base_chunks, axis=0).astype(np.float32, copy=False) if want_base else None
        tuned_matrix = np.concatenate(tuned_chunks, axis=0).astype(np.float32, copy=False) if want_tuned else None
        expected_shape = (window_count, FEATURE_DIM)
        for name, matrix in (("base", base_matrix), ("tuned", tuned_matrix)):
            if matrix is None:
                continue
            if matrix.shape != expected_shape:
                raise ValueError(f"unexpected {name} embedding shape: expected {expected_shape}, got {matrix.shape}")
            if not np.isfinite(matrix).all():
                raise ValueError(f"{name} embeddings contain non-finite values")
        rounded_timings = {key: round(value, 6) for key, value in timings.items()}
        rounded_timings["windows_per_second"] = round(window_count / max(timings["total_forward_seconds"], 1e-9), 3)
        return EmbeddingOnlyResult(
            plan=plan,
            spaces=tuple(requested),
            base=base_matrix,
            tuned=tuned_matrix,
            batch_size=batch_size,
            duration_seconds=len(data) / SAMPLE_RATE_HZ,
            timings=rounded_timings,
        )

    @staticmethod
    def _prob_dict(labels: tuple[str, ...], values: np.ndarray) -> dict[str, float]:
        return {label: float(values[index]) for index, label in enumerate(labels)}

    def analyze_waveform(
        self,
        waveform: np.ndarray,
        *,
        batch_size: int = 8,
        include_embeddings: bool = True,
    ) -> dict[str, Any]:
        """返回逐窗嵌入/概率（可关嵌入以减小输出）与窗间均值聚合；不包含解码耗时。"""
        result = self.extract_embeddings(waveform, batch_size=batch_size)
        windows: list[dict[str, Any]] = []
        for index, spec in enumerate(result.plan):
            window = spec.to_dict()
            window["base_embedding_l2"] = round(float(np.linalg.norm(result.base[index])), 6)
            window["tuned_embedding_l2"] = round(float(np.linalg.norm(result.tuned[index])), 6)
            if include_embeddings:
                window["base_embedding"] = [float(value) for value in result.base[index]]
                window["tuned_embedding"] = [float(value) for value in result.tuned[index]]
            window["animal_gate"] = self._prob_dict(ANIMAL_LABELS, result.animal_probs[index])
            window["species_gate"] = self._prob_dict(SPECIES_LABELS, result.species_probs[index])
            window["dog_4class"] = self._prob_dict(DOG_LABELS, result.dog_probs[index])
            windows.append(window)
        animal_mean = result.animal_probs.mean(axis=0)
        species_mean = result.species_probs.mean(axis=0)
        dog_mean = result.dog_probs.mean(axis=0)
        aggregate = {
            "window_count": result.window_count,
            "animal_gate_mean": self._prob_dict(ANIMAL_LABELS, animal_mean),
            "animal_gate_argmax": ANIMAL_LABELS[int(np.argmax(animal_mean))],
            "species_gate_mean": self._prob_dict(SPECIES_LABELS, species_mean),
            "species_gate_argmax": SPECIES_LABELS[int(np.argmax(species_mean))],
            "dog_4class_mean": self._prob_dict(DOG_LABELS, dog_mean),
            "dog_4class_argmax": DOG_LABELS[int(np.argmax(dog_mean))],
            "base_embedding_l2_mean": round(float(np.linalg.norm(result.base, axis=1).mean()), 6),
            "tuned_embedding_l2_mean": round(float(np.linalg.norm(result.tuned, axis=1).mean()), 6),
            "probabilities_note": "概率为逐窗概率在窗间取均值后的结果；argmax 仅描述模型输出，不是业务判定；未应用 0.40/0.70 或模型包参考阈值。",
        }
        return {
            "window_count": result.window_count,
            "duration_seconds": round(result.duration_seconds, 6),
            "sample_count_16k": int(waveform.shape[0]),
            "embedding_ids": {"base": BASE_EMBEDDING_ID, "tuned": TUNED_EMBEDDING_ID},
            "batch_size": result.batch_size,
            "windows": windows,
            "aggregate": aggregate,
            "timings": result.timings,
        }


__all__ = [
    "AudioDogModel",
    "EmbeddingResult",
    "EmbeddingOnlyResult",
    "VENDOR_BEATS_DIR",
]
