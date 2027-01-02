"""嵌入归一化、余弦相似度、参考集聚合与成对比较（音频 Phase 0）。

模块名：audio_dog.scoring
职责：实现 base/tuned 两个嵌入空间的 L2 归一化、窗口/片段嵌入、pairwise 余弦、
     临时参考集 raw cosine 与 ``(S + 1) / 2`` 映射分（mean/max/top-k/质心）、
     segment 默认的逐窗均值参考评分（mean_reference_window_scores）以及简单统计/AUC。
边界：纯数值计算，不加载模型、不读文件、不写数据库；base 与 tuned 是不同空间，调用方必须分空间计算。
     参考集聚合默认均值，另给 max/top-k/质心对照；本模块不做阈值判定，0.40/0.70 仅为待校准初值。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.3/§4.5；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import numpy as np


def _as_matrix(values: np.ndarray, name: str) -> np.ndarray:
    matrix = np.asarray(values, dtype=np.float64)
    if matrix.ndim != 2 or matrix.shape[0] == 0 or matrix.shape[1] == 0:
        raise ValueError(f"{name} must be a non-empty 2-D matrix, got shape {matrix.shape}")
    if not np.isfinite(matrix).all():
        raise ValueError(f"{name} must contain only finite values")
    return matrix


def l2_normalize(values: np.ndarray, *, eps: float = 1e-12) -> np.ndarray:
    """按行（或向量）做 L2 归一化；遇到零向量/非有限值报错。"""
    array = np.asarray(values, dtype=np.float64)
    if array.ndim not in (1, 2) or array.size == 0:
        raise ValueError(f"values must be a non-empty 1-D or 2-D array, got shape {array.shape}")
    if not np.isfinite(array).all():
        raise ValueError("values must contain only finite values")
    norms = np.linalg.norm(array, axis=-1, keepdims=True)
    if np.any(norms <= eps):
        raise ValueError("cannot normalize a near-zero embedding vector")
    normalized = array / norms
    return np.clip(normalized, -1.0, 1.0) if array.ndim == 2 else np.clip(normalized, -1.0, 1.0)


def clip_embedding_from_windows(embeddings: np.ndarray) -> np.ndarray:
    """把一个片段的逐窗嵌入聚成片段嵌入：先逐窗 L2 归一化，再对窗求均值，最后再 L2 归一化。

    这样每个窗口权重相同，避免长窗/短窗或能量差异主导；与“参考音频 = 其各窗嵌入均值”一致。
    """
    matrix = _as_matrix(embeddings, "window embeddings")
    normalized = l2_normalize(matrix)
    mean = normalized.mean(axis=0)
    return l2_normalize(mean)


def cosine_similarity(left: np.ndarray, right: np.ndarray | None = None) -> np.ndarray:
    """计算余弦相似度矩阵；left (m, d)、right (n, d)，空 right 表示自相似。"""
    left_matrix = _as_matrix(left, "left embeddings")
    right_matrix = left_matrix if right is None else _as_matrix(right, "right embeddings")
    if left_matrix.shape[1] != right_matrix.shape[1]:
        raise ValueError(f"embedding dimensions differ: {left_matrix.shape[1]} vs {right_matrix.shape[1]}")
    normalized_left = l2_normalize(left_matrix)
    normalized_right = l2_normalize(right_matrix)
    return np.clip(normalized_left @ normalized_right.T, -1.0, 1.0)


def raw_to_mapped(raw: np.ndarray | float):
    """把 raw cosine S 线性映射为 ``(S + 1) / 2``（范围 [0, 1]）。"""
    array = np.asarray(raw, dtype=np.float64)
    if not np.isfinite(array).all():
        raise ValueError("raw cosine must be finite")
    mapped = (array + 1.0) / 2.0
    return float(np.clip(mapped, 0.0, 1.0)) if array.ndim == 0 else np.clip(mapped, 0.0, 1.0)


def aggregate_reference_scores(
    query_windows: np.ndarray,
    reference_embeddings: np.ndarray,
    *,
    top_k: int = 3,
) -> dict:
    """计算查询窗对参考集的相似度聚合。

    约定：查询窗嵌入逐窗 L2 归一化；每条参考音频的嵌入是它的片段嵌入（见
    ``clip_embedding_from_windows``）；``s_i = cos(q, r_i)``。
    聚合：mean=均值（默认基线）、max=最大值、top_k=最大的 k 条均值、centroid=与参考质心的余弦。
    每个聚合同时给出 raw cosine S 与映射分 ``(S + 1) / 2``；不做任何阈值判定。
    """
    if isinstance(top_k, bool) or not isinstance(top_k, int) or top_k <= 0:
        raise ValueError("top_k must be a positive integer")
    queries = l2_normalize(_as_matrix(query_windows, "query windows"))
    references = l2_normalize(_as_matrix(reference_embeddings, "reference embeddings"))
    if queries.shape[1] != references.shape[1]:
        raise ValueError(f"embedding dimensions differ: {queries.shape[1]} vs {references.shape[1]}")
    similarities = np.clip(queries @ references.T, -1.0, 1.0)
    centroid = l2_normalize(references.mean(axis=0))
    centroid_similarities = np.clip(queries @ centroid, -1.0, 1.0)
    effective_k = min(top_k, references.shape[0])
    sorted_rows = np.sort(similarities, axis=1)
    top_k_mean = sorted_rows[:, -effective_k:].mean(axis=1)
    raw = {
        "mean": similarities.mean(axis=1),
        "max": similarities.max(axis=1),
        "top_k": top_k_mean,
        "centroid": centroid_similarities,
    }
    mapped = {name: raw_to_mapped(values) for name, values in raw.items()}
    return {
        "reference_count": int(references.shape[0]),
        "query_window_count": int(queries.shape[0]),
        "top_k_requested": int(top_k),
        "top_k_effective": int(effective_k),
        "per_reference_raw": similarities,
        "raw": raw,
        "mapped": mapped,
    }


def mean_reference_window_scores(query_windows: np.ndarray, reference_embeddings: np.ndarray) -> dict:
    """逐窗计算对参考集的均值相似度（segment 候选切分默认聚合；纯数值）。

    约定：查询窗嵌入逐窗 L2 归一化；每条参考传入其片段嵌入（见 clip_embedding_from_windows），
    函数内再次 L2 归一化后求余弦 s_i = cos(q, r_i)；对参考取算术平均 S = mean_i(s_i)，
    映射分 score = (S + 1) / 2。raw S 仅作为内部/缓存证据返回，不写候选或数据库。
    不做阈值判定；阈值与候选合并由 audio_dog.segmentation 处理。
    """
    queries = l2_normalize(_as_matrix(query_windows, "query windows"))
    references = l2_normalize(_as_matrix(reference_embeddings, "reference embeddings"))
    if queries.shape[1] != references.shape[1]:
        raise ValueError(f"embedding dimensions differ: {queries.shape[1]} vs {references.shape[1]}")
    per_reference_raw = np.clip(queries @ references.T, -1.0, 1.0)
    raw_mean = per_reference_raw.mean(axis=1)
    mapped = raw_to_mapped(raw_mean)
    return {
        "reference_count": int(references.shape[0]),
        "query_window_count": int(queries.shape[0]),
        "per_reference_raw": per_reference_raw,
        "raw_mean": raw_mean,
        "score": mapped,
    }


def summarize_values(values: Sequence[float] | np.ndarray) -> dict:
    """返回 count/mean/median/min/max 的 JSON 友好摘要。"""
    array = np.asarray(values, dtype=np.float64)
    if array.ndim != 1 or array.size == 0:
        raise ValueError("values must be a non-empty 1-D sequence")
    if not np.isfinite(array).all():
        raise ValueError("values must contain only finite values")
    return {
        "count": int(array.size),
        "mean": float(array.mean()),
        "median": float(np.median(array)),
        "min": float(array.min()),
        "max": float(array.max()),
    }


def summarize_reference_scores(aggregated: Mapping[str, object]) -> dict:
    """把 ``aggregate_reference_scores`` 的逐窗结果汇总成片段级统计。

    对 mean/max/top_k/centroid 每个聚合，分别给出跨查询窗的 raw 与 mapped 的
    mean/median/min/max；不改变原始逐窗结果。
    """
    raw = aggregated.get("raw")
    mapped = aggregated.get("mapped")
    if not isinstance(raw, Mapping) or not isinstance(mapped, Mapping):
        raise ValueError("aggregated must contain raw and mapped mappings")
    summary: dict[str, dict] = {}
    for key in ("mean", "max", "top_k", "centroid"):
        if key not in raw or key not in mapped:
            raise ValueError(f"aggregated is missing aggregation {key!r}")
        raw_stats = summarize_values(raw[key])
        mapped_stats = summarize_values(mapped[key])
        summary[key] = {
            "raw_mean_over_windows": raw_stats["mean"],
            "raw_median_over_windows": raw_stats["median"],
            "raw_min": raw_stats["min"],
            "raw_max": raw_stats["max"],
            "mapped_mean_over_windows": mapped_stats["mean"],
            "mapped_median_over_windows": mapped_stats["median"],
            "mapped_min": mapped_stats["min"],
            "mapped_max": mapped_stats["max"],
        }
    return summary


def pairwise_analysis(embeddings_by_file: Mapping[str, np.ndarray]) -> dict:
    """对多个片段的逐窗嵌入做片段级及窗口级成对余弦分析（单个嵌入空间）。

    片段级：``cosine(clip_embedding_a, clip_embedding_b)``；
    窗口级：两片段所有窗对的余弦均值/最大值（对角自比较固定为 1.0）。
    """
    names = list(embeddings_by_file.keys())
    if len(names) < 2:
        raise ValueError("pairwise_analysis requires at least two files")
    matrices: dict[str, np.ndarray] = {}
    clip_embeddings: dict[str, np.ndarray] = {}
    normalized_windows: dict[str, np.ndarray] = {}
    for name in names:
        matrix = _as_matrix(embeddings_by_file[name], f"embeddings[{name!r}]")
        matrices[name] = matrix
        clip_embeddings[name] = clip_embedding_from_windows(matrix)
        normalized_windows[name] = l2_normalize(matrix)
    dimension = matrices[names[0]].shape[1]
    for name in names:
        if matrices[name].shape[1] != dimension:
            raise ValueError(f"embedding dimension mismatch for {name!r}")
    count = len(names)
    clip_cosine = np.eye(count, dtype=np.float64)
    window_mean_cosine = np.eye(count, dtype=np.float64)
    window_max_cosine = np.eye(count, dtype=np.float64)
    for i in range(count):
        for j in range(i + 1, count):
            left, right = names[i], names[j]
            clip_value = float(np.clip(clip_embeddings[left] @ clip_embeddings[right], -1.0, 1.0))
            window_sims = np.clip(normalized_windows[left] @ normalized_windows[right].T, -1.0, 1.0)
            clip_cosine[i, j] = clip_cosine[j, i] = clip_value
            window_mean_cosine[i, j] = window_mean_cosine[j, i] = float(window_sims.mean())
            window_max_cosine[i, j] = window_max_cosine[j, i] = float(window_sims.max())
    return {
        "files": names,
        "clip_embeddings": {name: clip_embeddings[name] for name in names},
        "clip_cosine": clip_cosine,
        "window_mean_cosine": window_mean_cosine,
        "window_max_cosine": window_max_cosine,
    }


def roc_auc(labels: Sequence[int] | Sequence[bool], scores: Sequence[float]) -> float:
    """二分类 ROC-AUC（Mann-Whitney 形式，含并列计 0.5）；样本量小时作为描述统计。"""
    label_array = np.asarray(labels)
    score_array = np.asarray(scores, dtype=np.float64)
    if label_array.ndim != 1 or score_array.ndim != 1 or label_array.size != score_array.size:
        raise ValueError("labels and scores must be 1-D sequences of the same length")
    if label_array.size == 0:
        raise ValueError("labels and scores must not be empty")
    if not np.isfinite(score_array).all():
        raise ValueError("scores must be finite")
    unique = set(label_array.tolist())
    if not unique.issubset({0, 1, True, False}):
        raise ValueError("labels must be binary 0/1 or boolean")
    positive = score_array[label_array.astype(bool)]
    negative = score_array[~label_array.astype(bool)]
    if positive.size == 0 or negative.size == 0:
        raise ValueError("roc_auc requires at least one positive and one negative sample")
    greater = (positive[:, None] > negative[None, :]).sum()
    equal = (positive[:, None] == negative[None, :]).sum()
    return float((greater + 0.5 * equal) / (positive.size * negative.size))


__all__ = [
    "aggregate_reference_scores",
    "clip_embedding_from_windows",
    "cosine_similarity",
    "l2_normalize",
    "mean_reference_window_scores",
    "pairwise_analysis",
    "raw_to_mapped",
    "roc_auc",
    "summarize_reference_scores",
    "summarize_values",
]
