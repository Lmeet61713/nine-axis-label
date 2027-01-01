"""窗口切分与标签契约单元测试（音频 Phase 0）。

模块名：audio_dog.tests.test_contracts
职责：验证 16 kHz、3 s 窗/1.5 s 步长、短音频补零、尾部对齐窗与标签/版本常量。
边界：纯函数测试，不加载模型、不读音频文件；不对应任何业务阈值。
关联：audio_dog.contracts；docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3
"""

from __future__ import annotations

import unittest

from audio_dog import contracts


class ContractTests(unittest.TestCase):
    def test_constants_match_model_package_contract(self) -> None:
        self.assertEqual(contracts.SAMPLE_RATE_HZ, 16_000)
        self.assertEqual(contracts.WINDOW_SECONDS, 3.0)
        self.assertEqual(contracts.HOP_SECONDS, 1.5)
        self.assertEqual(contracts.WINDOW_SAMPLES, 48_000)
        self.assertEqual(contracts.HOP_SAMPLES, 24_000)
        self.assertEqual(contracts.FEATURE_DIM, 768)
        self.assertEqual(contracts.PREPROCESSING_CONTRACT, "beats-16khz-mono-3s-hop1.5-v1")
        self.assertEqual(contracts.DOG_LABELS, ("bark", "growl", "whine", "acute"))
        self.assertEqual(contracts.SPECIES_LABELS, ("cat", "dog", "neg"))
        self.assertEqual(contracts.ANIMAL_LABELS, ("animal", "non_animal"))
        self.assertEqual(contracts.ACTIVE_DOG_VERSION, "dog-v2-beats6-20261209")
        self.assertNotEqual(contracts.BASE_EMBEDDING_ID, contracts.TUNED_EMBEDDING_ID)

    def test_short_audio_produces_single_zero_padded_window(self) -> None:
        samples = 20_699  # ≈1.294 s (D07 OGG decoded length)
        plan = contracts.plan_windows(samples)
        self.assertEqual(len(plan), 1)
        spec = plan[0]
        self.assertEqual((spec.index, spec.start_sample, spec.end_sample), (0, 0, samples))
        self.assertFalse(spec.tail_aligned)
        self.assertFalse(spec.appended_tail)
        self.assertEqual(spec.zero_padded_samples, 48_000 - samples)
        self.assertAlmostEqual(spec.zero_padded_seconds, (48_000 - samples) / 16_000, places=9)
        self.assertAlmostEqual(spec.window_end_seconds, 3.0, places=9)
        self.assertAlmostEqual(spec.source_end_seconds, samples / 16_000, places=9)

    def test_exact_three_seconds_is_single_tail_aligned_window(self) -> None:
        plan = contracts.plan_windows(48_000)
        self.assertEqual(len(plan), 1)
        self.assertTrue(plan[0].tail_aligned)
        self.assertFalse(plan[0].appended_tail)
        self.assertEqual(plan[0].zero_padded_samples, 0)

    def test_exact_multiple_does_not_duplicate_tail(self) -> None:
        plan = contracts.plan_windows(96_000)  # 6 s: starts 0, 1.5, 3.0 (tail already regular)
        self.assertEqual([spec.start_sample for spec in plan], [0, 24_000, 48_000])
        self.assertTrue(plan[-1].tail_aligned)
        self.assertFalse(plan[-1].appended_tail)
        self.assertTrue(all(spec.zero_padded_samples == 0 for spec in plan))

    def test_tail_aligned_window_is_appended(self) -> None:
        samples = 155_200  # 9.7 s
        plan = contracts.plan_windows(samples)
        self.assertEqual([round(spec.start_seconds, 6) for spec in plan], [0.0, 1.5, 3.0, 4.5, 6.0, 6.7])
        self.assertEqual(len(plan), 6)
        self.assertTrue(plan[-1].tail_aligned)
        self.assertTrue(plan[-1].appended_tail)
        self.assertFalse(any(spec.appended_tail for spec in plan[:-1]))
        self.assertTrue(all(spec.zero_padded_samples == 0 for spec in plan))

    def test_long_video_window_count(self) -> None:
        samples = contracts.duration_to_samples(170.24)
        self.assertEqual(samples, 2_723_840)
        plan = contracts.plan_windows(samples)
        self.assertEqual(len(plan), 113)
        self.assertEqual([spec.start_sample for spec in plan[:3]], [0, 24_000, 48_000])
        self.assertEqual(plan[-1].start_sample, samples - 48_000)
        self.assertAlmostEqual(plan[-1].start_seconds, 167.24, places=6)
        self.assertTrue(plan[-1].tail_aligned)
        self.assertTrue(plan[-1].appended_tail)
        self.assertEqual(contracts.window_count(samples), 113)
        self.assertTrue(all(0 <= spec.start_sample < spec.end_sample <= samples for spec in plan))
        self.assertTrue(all(spec.end_sample - spec.start_sample == 48_000 for spec in plan))

    def test_window_spec_to_dict_contains_expected_fields(self) -> None:
        spec = contracts.plan_windows(20_699)[0]
        payload = spec.to_dict()
        self.assertEqual(
            set(payload),
            {"index", "start_seconds", "source_end_seconds", "window_end_seconds", "start_sample", "end_sample", "zero_padded_seconds", "tail_aligned", "appended_tail"},
        )
        self.assertAlmostEqual(payload["zero_padded_seconds"], round((48_000 - 20_699) / 16_000, 6), places=9)

    def test_invalid_inputs_rejected(self) -> None:
        for bad in (0, -1, True, 1.5):
            with self.assertRaises(ValueError):
                contracts.plan_windows(bad)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            contracts.plan_windows(48_000, window_samples=0)
        with self.assertRaises(ValueError):
            contracts.plan_windows(48_000, hop_samples=0)
        with self.assertRaises(ValueError):
            contracts.duration_to_samples(-0.1)


if __name__ == "__main__":
    unittest.main()
