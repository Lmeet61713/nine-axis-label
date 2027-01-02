"""embedding-only 前向路径测试（音频候选切分）。

模块名：audio_dog.tests.test_model_embedding_only
职责：验证 AudioDogModel.extract_embeddings_only 只计算请求空间的 base/tuned 768 维嵌入，
      与现有 extract_embeddings 的嵌入输出逐窗一致、不调用门控/四分类头、不产生概率字段，
      支持 base-only / tuned-only / 两者与请求顺序，且 segment 的模型元数据不含门控/四分类信息。
边界：仅使用合成正弦波；模型资产缺失时自动跳过；不读真实视频、不访问数据库/网络。
关联：audio_dog.model、audio_dog.segment；docs/PRD/...v0.2 §4.2/§4.3
"""

from __future__ import annotations

import json
import math
import unittest
from unittest import mock

import numpy as np

from audio_dog.assets import DEFAULT_MODEL_DIR, MANIFEST_FILENAME, load_and_verify_assets
from audio_dog.heads import ProbabilityGate, TunedDogHead
from audio_dog.model import AudioDogModel


ASSETS_PRESENT = (DEFAULT_MODEL_DIR / MANIFEST_FILENAME).is_file()


def _sine(seconds: float, frequency: float = 440.0, amplitude: float = 0.25) -> np.ndarray:
    t = np.arange(int(round(seconds * 16_000)), dtype=np.float32) / 16_000
    return (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


@unittest.skipUnless(ASSETS_PRESENT, "model assets are not present in model_data/audio_model")
class EmbeddingOnlyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assets = load_and_verify_assets()
        cls.model = AudioDogModel.load(verified_assets=cls.assets)
        cls.waveform = _sine(4.0)
        cls.full = cls.model.extract_embeddings(cls.waveform, batch_size=8)

    def test_verified_assets_loader_path(self):
        self.assertEqual(self.model.metadata["active_dog_head"]["version"], "dog-v2-beats6-20261209")
        with self.assertRaises(TypeError):
            AudioDogModel.load(verified_assets=object())

    def test_both_spaces_match_full_forward(self):
        only = self.model.extract_embeddings_only(self.waveform, batch_size=8, spaces=("base", "tuned"))
        self.assertEqual(only.spaces, ("base", "tuned"))
        self.assertEqual(only.window_count, self.full.window_count)
        self.assertEqual(only.plan, self.full.plan)
        self.assertAlmostEqual(only.duration_seconds, 4.0, places=9)
        self.assertIsNotNone(only.base)
        self.assertIsNotNone(only.tuned)
        self.assertEqual(only.base.shape, (2, 768))
        self.assertEqual(only.tuned.shape, (2, 768))
        self.assertEqual(only.base.dtype, np.float32)
        self.assertEqual(only.tuned.dtype, np.float32)
        self.assertLessEqual(float(np.max(np.abs(only.base - self.full.base))), 1e-6)
        self.assertLessEqual(float(np.max(np.abs(only.tuned - self.full.tuned))), 1e-6)
        # base 与 tuned 仍是不同空间，不允许混用
        self.assertGreater(float(np.max(np.abs(only.base - only.tuned))), 0.1)
        self.assertIs(only.embeddings("base"), only.base)
        self.assertIs(only.embeddings("tuned"), only.tuned)
        with self.assertRaises(ValueError):
            only.embeddings("other")
        # embedding-only 结果不携带任何概率字段；timings 不含门控/四分类阶段
        for attribute in ("animal_probs", "species_probs", "dog_probs"):
            self.assertFalse(hasattr(only, attribute))
        for key in ("preprocess_seconds", "encoder_setup_seconds", "shared_layers_seconds", "base_tail_seconds", "tuned_tail_seconds", "total_forward_seconds", "windows_per_second"):
            self.assertIn(key, only.timings)
        self.assertNotIn("gates_seconds", only.timings)
        self.assertNotIn("dog_head_seconds", only.timings)
        self.assertTrue(all(math.isfinite(value) for value in only.timings.values()))

    def test_base_only_skips_tuned_tail(self):
        with mock.patch.object(ProbabilityGate, "predict_proba", side_effect=AssertionError("gate predict_proba must not be called")), \
             mock.patch.object(TunedDogHead, "predict_proba", side_effect=AssertionError("dog classifier must not be called")), \
             mock.patch.object(TunedDogHead, "run_tail", side_effect=AssertionError("tuned tail must not run for base-only")):
            only = self.model.extract_embeddings_only(self.waveform, batch_size=8, spaces=("base",))
        self.assertEqual(only.spaces, ("base",))
        self.assertIsNotNone(only.base)
        self.assertIsNone(only.tuned)
        self.assertLessEqual(float(np.max(np.abs(only.base - self.full.base))), 1e-6)
        self.assertIn("base_tail_seconds", only.timings)
        self.assertNotIn("tuned_tail_seconds", only.timings)
        with self.assertRaises(ValueError):
            only.embeddings("tuned")

    def test_tuned_only_skips_base_tail(self):
        with mock.patch.object(ProbabilityGate, "predict_proba", side_effect=AssertionError("gate predict_proba must not be called")), \
             mock.patch.object(TunedDogHead, "predict_proba", side_effect=AssertionError("dog classifier must not be called")):
            only = self.model.extract_embeddings_only(self.waveform, batch_size=8, spaces=("tuned",))
        self.assertEqual(only.spaces, ("tuned",))
        self.assertIsNone(only.base)
        self.assertIsNotNone(only.tuned)
        self.assertLessEqual(float(np.max(np.abs(only.tuned - self.full.tuned))), 1e-6)
        self.assertIn("tuned_tail_seconds", only.timings)
        self.assertNotIn("base_tail_seconds", only.timings)
        with self.assertRaises(ValueError):
            only.embeddings("base")

    def test_spaces_string_and_request_order(self):
        base_only = self.model.extract_embeddings_only(self.waveform, spaces="base")
        self.assertEqual(base_only.spaces, ("base",))
        reversed_both = self.model.extract_embeddings_only(self.waveform, spaces=("tuned", "base"))
        self.assertEqual(reversed_both.spaces, ("tuned", "base"))
        self.assertIsNotNone(reversed_both.base)
        self.assertIsNotNone(reversed_both.tuned)
        self.assertLessEqual(float(np.max(np.abs(reversed_both.base - self.full.base))), 1e-6)
        self.assertLessEqual(float(np.max(np.abs(reversed_both.tuned - self.full.tuned))), 1e-6)
        combined = self.model.extract_embeddings_only(self.waveform, spaces="base,tuned")
        self.assertEqual(combined.spaces, ("base", "tuned"))

    def test_embedding_only_never_calls_gates_or_classifier(self):
        with mock.patch.object(ProbabilityGate, "predict_proba", side_effect=AssertionError("gate predict_proba must not be called")), \
             mock.patch.object(TunedDogHead, "predict_proba", side_effect=AssertionError("dog classifier must not be called")):
            both = self.model.extract_embeddings_only(self.waveform, batch_size=4, spaces=("base", "tuned"))
        self.assertEqual(both.base.shape, (2, 768))
        self.assertEqual(both.tuned.shape, (2, 768))

    def test_invalid_spaces_and_inputs_rejected(self):
        for bad_spaces in ((), "base,", ("base", "base"), "base,bogus", ("tuned", "other")):
            with self.subTest(spaces=bad_spaces):
                with self.assertRaises(ValueError):
                    self.model.extract_embeddings_only(self.waveform, spaces=bad_spaces)
        with self.assertRaises(ValueError):
            self.model.extract_embeddings_only(self.waveform, batch_size=0)
        with self.assertRaises(ValueError):
            self.model.extract_embeddings_only(self.waveform, batch_size=True)
        with self.assertRaises(ValueError):
            self.model.extract_embeddings_only(np.zeros(0, dtype=np.float32))
        with self.assertRaises(ValueError):
            self.model.extract_embeddings_only(np.array([float("nan")], dtype=np.float32))

    def test_segment_model_metadata_omits_gates_thresholds_and_labels(self):
        from audio_dog.segment import build_model_metadata

        metadata = build_model_metadata(
            self.assets,
            device="cpu",
            loaded=False,
            batch_size=8,
            threads=None,
            torch_version="2.7.1+cpu",
            torch_num_threads=None,
        )
        text = json.dumps(metadata, ensure_ascii=False)
        self.assertTrue(metadata["embedding_only"])
        self.assertFalse(metadata["loaded"])
        self.assertEqual(metadata["embedding_spaces"]["base"]["dimension"], 768)
        self.assertNotEqual(metadata["embedding_spaces"]["base"]["id"], metadata["embedding_spaces"]["tuned"]["id"])
        for forbidden in ("gates", "animal_gate", "species_gate", "dog_4class", "animal_probs", "species_probs", "dog_probs", "deployment_thresholds", "bark", "growl", "whine", "acute"):
            self.assertNotIn(forbidden, text)


if __name__ == "__main__":
    unittest.main()

