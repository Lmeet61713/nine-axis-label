"""门控头与狗 tuned 头加载/推理（音频 Phase 0）。

模块名：audio_dog.heads
职责：以 weights_only=True 严格加载本地门控与狗头 checkpoint，重建 MLP/TunedLinear 结构并输出概率；
      TunedLinear 的后 6 层尾部在 ``run_tail`` 中复刻上游编码路径（含 half→float 精度转换）。
边界：绝不使用 torch.load(weights_only=False)；checkpoint 必须先由 audio_dog.assets 完成 SHA-256 校验。
      base 嵌入由 audio_dog.model 的共享 BEATs 路径产生；本模块只消费 base 特征（门控）或 tuned 特征（狗四分类）。
      TunedLinear 结构/校验/推理公式移植自上游 pet_voice/tuned_linear.py 与 pet_voice/heads.py（源文件未改）。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3；model_data/audio_model/README.md
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import math
from pathlib import Path
from typing import Any, Mapping, Sequence

import numpy as np
import torch
from torch import nn

from .contracts import (
    ACTIVE_DOG_TAIL_LAYERS,
    DOG_LABELS,
    DOG_LABELS_ZH,
    FEATURE_DIM,
    SPECIES_LABELS,
    SPECIES_LABELS_ZH,
)


def _feature_matrix(features: np.ndarray, name: str = "features") -> np.ndarray:
    matrix = np.asarray(features, dtype=np.float32)
    if matrix.ndim != 2 or matrix.shape[1] != FEATURE_DIM or matrix.shape[0] == 0:
        raise ValueError(f"{name} must have shape (n, {FEATURE_DIM}) with n > 0; got {matrix.shape}")
    if not np.isfinite(matrix).all():
        raise ValueError(f"{name} must contain only finite values")
    return matrix


def _vector(value: object, name: str) -> np.ndarray:
    if torch.is_tensor(value):
        array = value.detach().cpu().numpy()
    else:
        array = np.asarray(value)
    array = np.asarray(array, dtype=np.float32).reshape(-1)
    if array.shape != (FEATURE_DIM,) or not np.isfinite(array).all():
        raise ValueError(f"{name} must be a finite {FEATURE_DIM}-dimensional vector")
    return array


def _normalization(mu: object, sd: object, name: str) -> tuple[np.ndarray, np.ndarray]:
    mean = _vector(mu, f"{name} mean")
    std = _vector(sd, f"{name} std")
    if np.any(std < 0):
        raise ValueError(f"{name} std must be non-negative")
    return mean, np.maximum(std, 1e-5)


def _validate_probabilities(probabilities: np.ndarray, rows: int, columns: int, name: str) -> np.ndarray:
    matrix = np.asarray(probabilities, dtype=np.float64)
    if matrix.shape != (rows, columns):
        raise ValueError(f"{name} must have shape {(rows, columns)}, got {matrix.shape}")
    if not np.isfinite(matrix).all() or np.any(matrix < 0.0) or np.any(matrix > 1.0):
        raise ValueError(f"{name} must contain finite probabilities in [0, 1]")
    if not np.allclose(matrix.sum(axis=1), 1.0, atol=1e-4, rtol=0.0):
        raise ValueError(f"each row of {name} must sum to 1")
    return matrix


@dataclass
class ProbabilityGate:
    """猫/狗/neg 物种门控或 animal/non_animal 动物门控（MLP over base embeddings）。"""

    kind: str
    labels: tuple[str, ...]
    labels_zh: dict[str, str]
    model: nn.Module
    feature_mean: np.ndarray
    feature_std: np.ndarray
    confidence_threshold: float
    checkpoint_version: str | None
    checkpoint_name: str | None

    def predict_proba(self, features: np.ndarray) -> np.ndarray:
        """返回每个窗口的各类概率（float64，(n, n_labels)）。"""
        matrix = _feature_matrix(features, f"{self.kind} features")
        normalized = (matrix - self.feature_mean) / self.feature_std
        device = next(self.model.parameters()).device
        with torch.no_grad():
            logits = self.model(torch.from_numpy(np.ascontiguousarray(normalized)).to(device))
            probabilities = torch.softmax(logits, dim=1).cpu().numpy()
        return _validate_probabilities(probabilities, matrix.shape[0], len(self.labels), f"{self.kind} probabilities")

    def to(self, device: str | torch.device) -> "ProbabilityGate":
        self.model = self.model.to(device)
        return self

    def metadata(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "labels": list(self.labels),
            "labels_zh": dict(self.labels_zh),
            "confidence_threshold": self.confidence_threshold,
            "checkpoint_version": self.checkpoint_version,
            "checkpoint_name": self.checkpoint_name,
            "policy_owner": "caller_backend",
        }


def load_probability_gate(
    path: str | Path,
    expected_labels: Sequence[str],
    *,
    kind: str,
    expected_zh: Mapping[str, str] | None = None,
) -> ProbabilityGate:
    """严格加载门控 checkpoint；只允许 weights_only=True。"""
    checkpoint_path = Path(path)
    if not checkpoint_path.is_file():
        raise FileNotFoundError(checkpoint_path)
    payload = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    if not isinstance(payload, Mapping):
        raise ValueError(f"{kind} checkpoint must be a mapping")
    labels = tuple(payload.get("labels", ()))
    expected = tuple(expected_labels)
    if labels != expected:
        raise ValueError(f"{kind} labels must be {expected}, got {labels}")
    arch = payload.get("arch")
    if not isinstance(arch, Mapping) or arch.get("type") != "mlp":
        raise ValueError(f"{kind} architecture must declare type='mlp'")
    try:
        in_dim = int(arch["in_dim"])
        hidden = int(arch["hidden"])
        out_dim = int(arch["out_dim"])
        dropout = float(arch.get("dropout", 0.0))
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"{kind} architecture has invalid dimensions") from exc
    if in_dim != FEATURE_DIM or out_dim != len(expected):
        raise ValueError(f"{kind} architecture must be {FEATURE_DIM} -> hidden -> {len(expected)}, got {in_dim} -> {hidden} -> {out_dim}")
    if hidden <= 0 or not math.isfinite(dropout) or not 0.0 <= dropout < 1.0:
        raise ValueError(f"{kind} hidden dimension/dropout is invalid")
    if str(arch.get("activation", "gelu")).lower() != "gelu":
        raise ValueError(f"{kind} activation must be GELU")
    normalize = payload.get("normalize")
    if not isinstance(normalize, Mapping) or "mu" not in normalize or "sd" not in normalize:
        raise ValueError(f"{kind} checkpoint is missing normalize.mu/normalize.sd")
    mean, std = _normalization(normalize["mu"], normalize["sd"], kind)
    state = payload.get("state_dict")
    if not isinstance(state, Mapping):
        raise ValueError(f"{kind} checkpoint is missing state_dict")
    # 动物门控训练端用 ``layers.*`` 前缀；上游同样兼容两种等价命名。
    if state and all(str(key).startswith("layers.") for key in state):
        state = {str(key)[len("layers."):]: value for key, value in state.items()}
    model = nn.Sequential(
        nn.Linear(in_dim, hidden),
        nn.GELU(),
        nn.Dropout(dropout),
        nn.Linear(hidden, out_dim),
    )
    try:
        model.load_state_dict(state, strict=True)
    except (RuntimeError, TypeError) as exc:
        raise ValueError(f"{kind} state_dict does not match declared architecture: {exc}") from exc
    model.eval()
    threshold = payload.get("confidence_threshold", 0.5)
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)):
        raise ValueError(f"{kind} confidence_threshold must be numeric")
    threshold_value = float(threshold)
    if not math.isfinite(threshold_value) or not 0.0 <= threshold_value <= 1.0:
        raise ValueError(f"{kind} confidence_threshold must be finite and in [0, 1]")
    labels_zh_raw = payload.get("labels_zh", {})
    if not isinstance(labels_zh_raw, Mapping):
        raise ValueError(f"{kind} labels_zh must be a mapping")
    labels_zh = {str(key): str(value) for key, value in labels_zh_raw.items()}
    if expected_zh is not None:
        for key, value in expected_zh.items():
            if labels_zh.get(key) != value:
                raise ValueError(f"{kind} labels_zh[{key!r}] must be {value!r}, got {labels_zh.get(key)!r}")
    checkpoint_version = payload.get("version") if isinstance(payload.get("version"), str) else None
    checkpoint_name = payload.get("model_name") if isinstance(payload.get("model_name"), str) else None
    return ProbabilityGate(
        kind=kind,
        labels=labels,
        labels_zh=labels_zh,
        model=model,
        feature_mean=mean,
        feature_std=std,
        confidence_threshold=threshold_value,
        checkpoint_version=checkpoint_version,
        checkpoint_name=checkpoint_name,
    )


@dataclass
class TunedDogHead:
    """狗 ``tuned_linear`` 头：共享前 6 层 + 微调后 6 层尾部 + 归一化线性四分类。"""

    labels: tuple[str, ...]
    labels_zh: dict[str, str]
    depth: int
    tail: nn.ModuleList
    head: nn.Linear
    center: torch.Tensor
    scale: torch.Tensor
    base_sha256: str
    extra_metadata: dict[str, Any]
    device: torch.device = torch.device("cpu")

    @torch.inference_mode()
    def run_tail(self, x: torch.Tensor, pos_bias: Any = None) -> torch.Tensor:
        """对共享前 6 层输出 (seq, batch, 768) 运行微调尾部；half→float 转换与上游一致。"""
        if x.ndim != 3 or x.shape[-1] != FEATURE_DIM:
            raise ValueError(f"tuned tail expects (seq, batch, {FEATURE_DIM}), got {tuple(x.shape)}")
        x = x.half().float()
        for layer in self.tail:
            x, _, pos_bias = layer(x, self_attn_padding_mask=None, need_weights=False, pos_bias=pos_bias)
        return x

    @torch.inference_mode()
    def predict_proba(self, tuned_features: np.ndarray) -> np.ndarray:
        """对 tuned 768 维嵌入做 center/scale 归一化后过线性头并 softmax。"""
        matrix = _feature_matrix(tuned_features, "tuned dog features")
        tensor = torch.from_numpy(np.ascontiguousarray(matrix)).to(self.device)
        normalized = (tensor - self.center) / self.scale
        probabilities = self.head(normalized).softmax(dim=1).cpu().numpy()
        return _validate_probabilities(probabilities, matrix.shape[0], len(self.labels), "dog 4-class probabilities")

    def move_to(self, device: str | torch.device) -> "TunedDogHead":
        self.device = torch.device(device)
        self.tail = self.tail.to(self.device)
        self.head = self.head.to(self.device)
        self.center = self.center.to(self.device)
        self.scale = self.scale.to(self.device)
        return self

    def metadata(self) -> dict[str, Any]:
        return {
            "labels": list(self.labels),
            "labels_zh": dict(self.labels_zh),
            "tail_layers": self.depth,
            "base_sha256": self.base_sha256,
            **{key: value for key, value in self.extra_metadata.items()},
        }


def load_tuned_dog_head(
    path: str | Path,
    *,
    encoder_layers: nn.ModuleList,
    layer_norm_first: bool,
    beats_sha256: str,
    expected_labels: Sequence[str] = DOG_LABELS,
) -> TunedDogHead:
    """严格加载活跃狗头（只允许 weights_only=True），并核对其声明的 BEATs 基座 SHA 与尾部层数。"""
    checkpoint_path = Path(path)
    if not checkpoint_path.is_file():
        raise FileNotFoundError(checkpoint_path)
    payload = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    if not isinstance(payload, Mapping):
        raise ValueError("dog classifier checkpoint must be a mapping")
    labels = tuple(payload.get("labels", ()))
    expected = tuple(expected_labels)
    if labels != expected:
        raise ValueError(f"dog classifier labels must be {expected}, got {labels}")
    if payload.get("base_sha256") != beats_sha256:
        raise ValueError("dog classifier base_sha256 does not match the vendored shared BEATs SHA-256")
    signature = payload.get("signature")
    if not isinstance(signature, Mapping):
        raise ValueError("dog classifier checkpoint is missing signature")
    settings = signature.get("settings")
    if not isinstance(settings, Mapping):
        raise ValueError("dog classifier checkpoint is missing signature.settings")
    depth = settings.get("tail_layers")
    if type(depth) is not int or depth != ACTIVE_DOG_TAIL_LAYERS:
        raise ValueError(f"active {ACTIVE_DOG_TAIL_LAYERS}-layer tuned head expected signature.settings.tail_layers={ACTIVE_DOG_TAIL_LAYERS}, got {depth!r}")
    if len(encoder_layers) != 12 or layer_norm_first:
        raise ValueError("unexpected BEATs encoder layout: expected 12 layers and layer_norm_first=False")
    tail = deepcopy(encoder_layers[-depth:]).eval()
    tail.requires_grad_(False)
    missing, extra = tail.load_state_dict(payload["tail_params"], strict=False)
    expected_missing = {name for name in tail.state_dict() if "relative_attention_bias" in name}
    if extra or set(missing) != expected_missing:
        raise ValueError("dog BEATs tail checkpoint is incomplete")
    head = nn.Linear(FEATURE_DIM, len(expected))
    head.load_state_dict(payload["classifier"], strict=True)
    head.requires_grad_(False).eval()
    center = payload.get("center")
    scale = payload.get("scale")
    if not torch.is_tensor(center) or not torch.is_tensor(scale):
        raise ValueError("dog classifier center/scale must be tensors")
    center = center.to(torch.float32).clone()
    scale = scale.to(torch.float32).clone()
    if (center.shape != (FEATURE_DIM,) or scale.shape != (FEATURE_DIM,)
            or not torch.isfinite(center).all() or not torch.isfinite(scale).all()
            or not (scale >= 0.001).all()):
        raise ValueError("invalid dog classifier normalization")
    metadata: dict[str, Any] = {
        "signature_mode": signature.get("mode") if isinstance(signature.get("mode"), str) else None,
        "trainable_parameters": payload.get("trainable_parameters") if isinstance(payload.get("trainable_parameters"), int) else None,
        "lora": payload.get("lora"),
    }
    return TunedDogHead(
        labels=labels,
        labels_zh=dict(DOG_LABELS_ZH),
        depth=depth,
        tail=tail,
        head=head,
        center=center,
        scale=scale,
        base_sha256=str(beats_sha256),
        extra_metadata=metadata,
    )


__all__ = [
    "ProbabilityGate",
    "TunedDogHead",
    "load_probability_gate",
    "load_tuned_dog_head",
]
