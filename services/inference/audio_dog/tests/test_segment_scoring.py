"""参考评分单元测试（音频候选切分）。

模块名：audio_dog.tests.test_segment_scoring
职责：验证 mean_reference_window_scores 的逐窗归一化、对每条参考求余弦、均值 S 与映射分 (S+1)/2，
      以及与 Phase 0 aggregate_reference_scores(mean) 的一致性、片段级参考嵌入语义和非法输入。
边界：纯数值测试；不加载模型、不读真实音频、不涉及阈值/候选合并。
关联：audio_dog.scoring；docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.3
"""

from __future__ import annotations

import math
import unittest

import numpy as np

from audio_dog import scoring


class MeanReferenceWindowScoreTests(unittest.TestCase):
    def setUp(self):
        self.queries = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 1.0]], dtype=np.float64)
        self.references = np.array([[1.0, 0.0], [0.0, 1.0]], dtype=np.float64)

    def test_known_values_mean_cosine_and_mapping(self):
        result = scoring.mean_reference_window_scores(self.queries, self.references)
        self.assertEqual(result["reference_count"], 2)
        self.assertEqual(result["query_window_count"], 3)
        self.assertEqual(result["per_reference_raw"].shape, (3, 2))
        expected_raw = np.array([0.5, 0.5, 1.0 / math.sqrt(2.0)])
        expected_mapped = (expected_raw + 1.0) / 2.0
        np.testing.assert_allclose(result["per_reference_raw"], [[1.0, 0.0], [0.0, 1.0], [1.0 / math.sqrt(2.0), 1.0 / math.sqrt(2.0)]], atol=1e-12)
        np.testing.assert_allclose(result["raw_mean"], expected_raw, atol=1e-12)
        np.testing.assert_allclose(result["score"], expected_mapped, atol=1e-12)
        np.testing.assert_allclose(result["score"], scoring.raw_to_mapped(result["raw_mean"]), atol=1e-15)

    def test_matches_phase0_mean_aggregation(self):
        result = scoring.mean_reference_window_scores(self.queries, self.references)
        aggregated = scoring.aggregate_reference_scores(self.queries, self.references, top_k=1)
        np.testing.assert_allclose(result["per_reference_raw"], aggregated["per_reference_raw"], atol=1e-12)
        np.testing.assert_allclose(result["raw_mean"], aggregated["raw"]["mean"], atol=1e-12)
        np.testing.assert_allclose(result["score"], aggregated["mapped"]["mean"], atol=1e-12)

    def test_normalizes_both_queries_and_references(self):
        scaled_queries = self.queries * np.array([[10.0], [0.25], [3.0]])
        scaled_references = self.references * np.array([[7.0], [0.5]])
        base = scoring.mean_reference_window_scores(self.queries, self.references)
        scaled = scoring.mean_reference_window_scores(scaled_queries, scaled_references)
        np.testing.assert_allclose(scaled["raw_mean"], base["raw_mean"], atol=1e-12)
        np.testing.assert_allclose(scaled["score"], base["score"], atol=1e-12)

    def test_mapping_extremes(self):
        aligned = scoring.mean_reference_window_scores(np.array([[1.0, 0.0]]), np.array([[2.0, 0.0]]))
        opposite = scoring.mean_reference_window_scores(np.array([[-1.0, 0.0]]), np.array([[2.0, 0.0]]))
        self.assertAlmostEqual(aligned["raw_mean"][0], 1.0, places=12)
        self.assertAlmostEqual(aligned["score"][0], 1.0, places=12)
        self.assertAlmostEqual(opposite["raw_mean"][0], -1.0, places=12)
        self.assertAlmostEqual(opposite["score"][0], 0.0, places=12)

    def test_single_reference_equals_cosine(self):
        result = scoring.mean_reference_window_scores(np.array([[3.0, 4.0]]), np.array([[4.0, 3.0]]))
        expected = (3.0 * 4.0 + 4.0 * 3.0) / (5.0 * 5.0)
        self.assertAlmostEqual(result["raw_mean"][0], expected, places=12)
        self.assertAlmostEqual(result["score"][0], (expected + 1.0) / 2.0, places=12)

    def test_clip_embedding_reference_gives_expected_similarity(self):
        reference_windows = np.array([[1.0, 0.0], [0.0, 1.0]])
        clip = scoring.clip_embedding_from_windows(reference_windows)
        np.testing.assert_allclose(clip, [1.0 / math.sqrt(2.0), 1.0 / math.sqrt(2.0)], atol=1e-12)
        query_windows = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 0.0]])
        result = scoring.mean_reference_window_scores(query_windows, np.stack([clip], axis=0))
        expected_raw = np.array([1.0 / math.sqrt(2.0), 1.0 / math.sqrt(2.0), 1.0 / math.sqrt(2.0)])
        np.testing.assert_allclose(result["raw_mean"], expected_raw, atol=1e-12)
        np.testing.assert_allclose(result["score"], (expected_raw + 1.0) / 2.0, atol=1e-12)
        identical = scoring.mean_reference_window_scores(reference_windows, np.stack([clip], axis=0))
        self.assertTrue(all(0.0 <= value <= 1.0 for value in identical["score"]))

    def test_empty_reference_or_bad_dimensions_rejected(self):
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(self.queries, np.empty((0, 2)))
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(self.queries, np.ones((1, 3)))
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(np.empty((0, 2)), self.references)
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(np.array([[float("nan"), 1.0]]), self.references)
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(np.array([[0.0, 0.0]]), self.references)
        with self.assertRaises(ValueError):
            scoring.mean_reference_window_scores(self.queries, np.array([[0.0, 0.0]]))


if __name__ == "__main__":
    unittest.main()

