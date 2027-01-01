"""相似度评分单元测试（音频 Phase 0）。

模块名：audio_dog.tests.test_scoring
职责：验证 L2 归一化、片段嵌入、余弦矩阵、参考集 mean/max/top-k/centroid 聚合、
     ``(S + 1) / 2`` 映射、pairwise 片段/窗口余弦与 ROC-AUC 数值正确性。
边界：纯数值测试，不加载模型、不读真实音频；不涉及阈值策略。
关联：audio_dog.scoring；docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.3
"""

from __future__ import annotations

import math
import unittest

import numpy as np

from audio_dog import scoring


class NormalizationTests(unittest.TestCase):
    def test_l2_normalize_rows(self) -> None:
        matrix = np.array([[3.0, 4.0], [0.0, -2.0]], dtype=np.float32)
        normalized = scoring.l2_normalize(matrix)
        self.assertEqual(normalized.shape, (2, 2))
        np.testing.assert_allclose(np.linalg.norm(normalized, axis=1), [1.0, 1.0], atol=1e-12)
        np.testing.assert_allclose(normalized[0], [0.6, 0.8], atol=1e-12)
        np.testing.assert_allclose(normalized[1], [0.0, -1.0], atol=1e-12)

    def test_l2_normalize_rejects_zero_and_nonfinite(self) -> None:
        with self.assertRaises(ValueError):
            scoring.l2_normalize(np.array([0.0, 0.0]))
        with self.assertRaises(ValueError):
            scoring.l2_normalize(np.array([float("nan"), 1.0]))
        with self.assertRaises(ValueError):
            scoring.l2_normalize(np.array([[1.0, 2.0], [0.0, 0.0]]))

    def test_raw_to_mapped(self) -> None:
        self.assertAlmostEqual(scoring.raw_to_mapped(-1.0), 0.0)
        self.assertAlmostEqual(scoring.raw_to_mapped(0.0), 0.5)
        self.assertAlmostEqual(scoring.raw_to_mapped(1.0), 1.0)
        mapped = scoring.raw_to_mapped(np.array([-0.4, 0.0, 0.4]))
        np.testing.assert_allclose(mapped, [0.3, 0.5, 0.7], atol=1e-12)


class ClipAndCosineTests(unittest.TestCase):
    def test_clip_embedding_weights_windows_equally(self) -> None:
        windows = np.array([[10.0, 0.0], [0.0, 1.0]], dtype=np.float32)
        clip = scoring.clip_embedding_from_windows(windows)
        expected = np.array([1.0, 1.0]) / math.sqrt(2.0)
        np.testing.assert_allclose(clip, expected, atol=1e-12)
        np.testing.assert_allclose(np.linalg.norm(clip), 1.0, atol=1e-12)

    def test_cosine_similarity_known_values(self) -> None:
        left = np.array([[1.0, 0.0], [0.0, 1.0]])
        right = np.array([[1.0, 0.0], [1.0, 1.0]])
        cos = scoring.cosine_similarity(left, right)
        self.assertEqual(cos.shape, (2, 2))
        self.assertAlmostEqual(cos[0, 0], 1.0, places=12)
        self.assertAlmostEqual(cos[0, 1], 1.0 / math.sqrt(2.0), places=12)
        self.assertAlmostEqual(cos[1, 0], 0.0, places=12)
        self.assertAlmostEqual(cos[1, 1], 1.0 / math.sqrt(2.0), places=12)
        np.testing.assert_allclose(scoring.cosine_similarity(left), np.eye(2), atol=1e-12)
        with self.assertRaises(ValueError):
            scoring.cosine_similarity(np.ones((1, 2)), np.ones((1, 3)))


class ReferenceAggregationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.queries = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
        self.references = np.array(
            [[1.0, 0.0, 0.0], [0.8, 0.6, 0.0], [0.0, 1.0, 0.0]],
        )

    def test_mean_max_topk_centroid(self) -> None:
        result = scoring.aggregate_reference_scores(self.queries, self.references, top_k=2)
        self.assertEqual(result["reference_count"], 3)
        self.assertEqual(result["query_window_count"], 2)
        self.assertEqual(result["top_k_requested"], 2)
        self.assertEqual(result["top_k_effective"], 2)
        self.assertEqual(result["per_reference_raw"].shape, (2, 3))
        # q0 = [1,0,0]: s = [1.0, 0.8, 0.0]
        self.assertAlmostEqual(result["raw"]["mean"][0], 0.6, places=12)
        self.assertAlmostEqual(result["raw"]["max"][0], 1.0, places=12)
        self.assertAlmostEqual(result["raw"]["top_k"][0], 0.9, places=12)
        # q1 = [0,1,0]: s = [0.0, 0.6, 1.0]
        self.assertAlmostEqual(result["raw"]["mean"][1], 1.6 / 3.0, places=12)
        self.assertAlmostEqual(result["raw"]["max"][1], 1.0, places=12)
        self.assertAlmostEqual(result["raw"]["top_k"][1], 0.8, places=12)
        # centroid = normalize(mean(refs)) = normalize([1.8, 1.6, 0])
        centroid = np.array([1.8, 1.6, 0.0]) / math.hypot(1.8, 1.6)
        self.assertAlmostEqual(result["raw"]["centroid"][0], centroid[0], places=12)
        self.assertAlmostEqual(result["raw"]["centroid"][1], centroid[1], places=12)
        np.testing.assert_allclose(result["mapped"]["mean"], (result["raw"]["mean"] + 1.0) / 2.0, atol=1e-12)
        np.testing.assert_allclose(result["mapped"]["max"], (result["raw"]["max"] + 1.0) / 2.0, atol=1e-12)
        np.testing.assert_allclose(result["mapped"]["top_k"], (result["raw"]["top_k"] + 1.0) / 2.0, atol=1e-12)
        np.testing.assert_allclose(result["mapped"]["centroid"], (result["raw"]["centroid"] + 1.0) / 2.0, atol=1e-12)
        self.assertAlmostEqual(result["mapped"]["mean"][0], 0.8, places=12)

    def test_top_k_larger_than_reference_count_uses_all(self) -> None:
        result = scoring.aggregate_reference_scores(self.queries, self.references, top_k=5)
        self.assertEqual(result["top_k_requested"], 5)
        self.assertEqual(result["top_k_effective"], 3)
        np.testing.assert_allclose(result["raw"]["top_k"], result["raw"]["mean"], atol=1e-12)

    def test_top_k_one_equals_max(self) -> None:
        result = scoring.aggregate_reference_scores(self.queries, self.references, top_k=1)
        np.testing.assert_allclose(result["raw"]["top_k"], result["raw"]["max"], atol=1e-12)

    def test_summary_and_invalid_inputs(self) -> None:
        aggregated = scoring.aggregate_reference_scores(self.queries, self.references, top_k=2)
        summary = scoring.summarize_reference_scores(aggregated)
        self.assertEqual(set(summary), {"mean", "max", "top_k", "centroid"})
        self.assertAlmostEqual(summary["mean"]["raw_mean_over_windows"], (0.6 + 1.6 / 3.0) / 2.0, places=12)
        self.assertAlmostEqual(summary["mean"]["mapped_mean_over_windows"], (summary["mean"]["raw_mean_over_windows"] + 1.0) / 2.0, places=12)
        self.assertAlmostEqual(summary["max"]["raw_max"], 1.0, places=12)
        self.assertAlmostEqual(summary["mean"]["raw_min"], 1.6 / 3.0, places=12)
        with self.assertRaises(ValueError):
            scoring.aggregate_reference_scores(self.queries, self.references, top_k=0)
        with self.assertRaises(ValueError):
            scoring.aggregate_reference_scores(self.queries, np.ones((2, 4)), top_k=2)
        with self.assertRaises(ValueError):
            scoring.summarize_reference_scores({"raw": {}, "mapped": {}})
        self.assertEqual(scoring.summarize_values([1.0, 2.0, 3.0])["median"], 2.0)


class PairwiseTests(unittest.TestCase):
    def test_pairwise_clip_and_window_cosines(self) -> None:
        a = np.array([[1.0, 0.0], [1.0, 0.0]])
        b = np.array([[1.0, 0.0], [0.0, 1.0]])
        result = scoring.pairwise_analysis({"a": a, "b": b})
        self.assertEqual(result["files"], ["a", "b"])
        self.assertAlmostEqual(result["clip_cosine"][0, 1], 1.0 / math.sqrt(2.0), places=12)
        self.assertAlmostEqual(result["clip_cosine"][1, 0], result["clip_cosine"][0, 1], places=12)
        self.assertAlmostEqual(result["window_mean_cosine"][0, 1], 0.5, places=12)
        self.assertAlmostEqual(result["window_max_cosine"][0, 1], 1.0, places=12)
        self.assertAlmostEqual(result["clip_cosine"][0, 0], 1.0, places=12)
        self.assertAlmostEqual(result["window_mean_cosine"][1, 1], 1.0, places=12)
        self.assertEqual(result["clip_embeddings"]["a"].shape, (2,))
        with self.assertRaises(ValueError):
            scoring.pairwise_analysis({"only": a})
        with self.assertRaises(ValueError):
            scoring.pairwise_analysis({"a": a, "b": np.ones((2, 3))})


class RocAucTests(unittest.TestCase):
    def test_roc_auc_known_values(self) -> None:
        self.assertAlmostEqual(scoring.roc_auc([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8]), 0.75)
        self.assertAlmostEqual(scoring.roc_auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]), 1.0)
        self.assertAlmostEqual(scoring.roc_auc([0, 0, 1, 1], [0.9, 0.8, 0.2, 0.1]), 0.0)
        self.assertAlmostEqual(scoring.roc_auc([0, 0, 1, 1], [0.5, 0.5, 0.5, 0.5]), 0.5)

    def test_roc_auc_rejects_invalid_inputs(self) -> None:
        with self.assertRaises(ValueError):
            scoring.roc_auc([0, 0], [0.1, 0.2])
        with self.assertRaises(ValueError):
            scoring.roc_auc([0, 0, 1, 1], [0.1, 0.2, 0.3])
        with self.assertRaises(ValueError):
            scoring.roc_auc([0, 2, 1], [0.1, 0.2, 0.3])
        with self.assertRaises(ValueError):
            scoring.roc_auc([], [])


if __name__ == "__main__":
    unittest.main()
