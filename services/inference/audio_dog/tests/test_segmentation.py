"""候选切分纯函数单元测试（音频候选切分）。

模块名：audio_dog.tests.test_segmentation
职责：验证窗口规划到整数毫秒换算、阈值分档、低于 low 丢弃、短间隙合并、最短/最长区间规则、
      过长区间在最低分窗口边界递归切开、候选分数=纳入窗口映射分均值、同 source+space 不重叠与参数校验。
边界：纯函数测试；不加载模型、不读真实音频、不写缓存/数据库；阈值只是测试参数，不是正式阈值。
关联：audio_dog.segmentation；docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.4
"""

from __future__ import annotations

import math
import random
import unittest

from audio_dog import contracts
from audio_dog.segmentation import (
    BAND_HIGH,
    BAND_LOW,
    BAND_MID,
    SegmentationPolicy,
    WindowScore,
    build_candidates,
    samples_to_ms,
    scored_windows_from_plan,
    total_duration_ms,
    validate_scoring_windows,
    window_times_from_plan,
)


def _windows(scores, *, start_ms: int = 0, window_ms: int = 3000, hop_ms: int = 1500, clamp_end: int | None = None):
    items = []
    for index, score in enumerate(scores):
        start = start_ms + index * hop_ms
        end = start + window_ms
        if clamp_end is not None:
            end = min(end, clamp_end)
        items.append(WindowScore(index=index, start_ms=start, end_ms=end, score=float(score)))
    return items


def _plan_windows_samples(samples: int):
    return contracts.plan_windows(samples)


class PolicyTests(unittest.TestCase):
    def test_defaults_are_initial_values_not_formal(self):
        policy = SegmentationPolicy().validate()
        self.assertEqual(policy.low_threshold, 0.40)
        self.assertEqual(policy.high_threshold, 0.70)
        self.assertEqual(policy.min_interval_ms, 3000)
        self.assertEqual(policy.max_interval_ms, 30000)
        self.assertEqual(policy.max_gap_ms, 0)
        described = policy.describe()
        self.assertFalse(described["auto_publish"])
        self.assertFalse(described["formal_thresholds"])
        self.assertEqual(described["window_seconds"], 3.0)
        self.assertEqual(described["hop_seconds"], 1.5)
        self.assertEqual(set(described["bands"]), {"low", "mid", "high"})
        self.assertIn("mean", described["candidate_score_rule"].lower())
        self.assertIn("lowest-scoring", described["split_rule"])

    def test_band_boundaries_are_low_exclusive_high_inclusive(self):
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70).validate()
        self.assertEqual(policy.band_for(0.0), BAND_LOW)
        self.assertEqual(policy.band_for(0.399999), BAND_LOW)
        self.assertEqual(policy.band_for(0.40), BAND_MID)
        self.assertEqual(policy.band_for(0.699999), BAND_MID)
        self.assertEqual(policy.band_for(0.70), BAND_HIGH)
        self.assertEqual(policy.band_for(1.0), BAND_HIGH)

    def test_invalid_policy_rejected(self):
        bad_policies = [
            SegmentationPolicy(low_threshold=0.70, high_threshold=0.70),
            SegmentationPolicy(low_threshold=0.80, high_threshold=0.70),
            SegmentationPolicy(low_threshold=-0.01, high_threshold=0.70),
            SegmentationPolicy(low_threshold=0.40, high_threshold=1.01),
            SegmentationPolicy(low_threshold=float("nan"), high_threshold=0.70),
            SegmentationPolicy(low_threshold=0.40, high_threshold=float("inf")),
            SegmentationPolicy(low_threshold=True, high_threshold=0.70),
            SegmentationPolicy(min_interval_ms=0),
            SegmentationPolicy(min_interval_ms=-1),
            SegmentationPolicy(min_interval_ms=3000, max_interval_ms=2999),
            SegmentationPolicy(min_interval_ms=4000, max_interval_ms=3000),
            SegmentationPolicy(max_gap_ms=-1),
            SegmentationPolicy(max_gap_ms=True),
        ]
        for policy in bad_policies:
            with self.subTest(policy=policy):
                with self.assertRaises(ValueError):
                    policy.validate()
        # max=3000 是允许的下界（等于一个 3 s 窗）
        self.assertEqual(SegmentationPolicy(min_interval_ms=3000, max_interval_ms=3000).validate().max_interval_ms, 3000)


class WindowTimeTests(unittest.TestCase):
    def test_samples_to_ms_rounds_half_up(self):
        self.assertEqual(samples_to_ms(0), 0)
        self.assertEqual(samples_to_ms(8), 1)  # 0.5 ms -> 1
        self.assertEqual(samples_to_ms(7), 0)
        self.assertEqual(samples_to_ms(24_000), 1500)
        self.assertEqual(samples_to_ms(48_000), 3000)
        self.assertEqual(total_duration_ms(221_819), 13864)
        self.assertEqual(total_duration_ms(1), 1)  # 极短音频仍保证 [start,end) 非空

    def test_regular_and_tail_windows_integer_ms(self):
        plan = _plan_windows_samples(155_200)  # 9.7 s
        times = window_times_from_plan(plan)
        self.assertEqual([(t.start_ms, t.end_ms) for t in times], [(0, 3000), (1500, 4500), (3000, 6000), (4500, 7500), (6000, 9000), (6700, 9700)])
        self.assertEqual([t.index for t in times], list(range(6)))

    def test_short_audio_window_uses_source_end(self):
        times = window_times_from_plan(_plan_windows_samples(16_000))
        self.assertEqual([(t.start_ms, t.end_ms) for t in times], [(0, 1000)])

    def test_tail_aligned_window_keeps_3000ms_with_rounding(self):
        plan = _plan_windows_samples(221_819)  # D02 解码样本数；尾部起点 10863.6875 ms
        times = window_times_from_plan(plan)
        self.assertEqual(times[-1].start_ms, 10864)
        self.assertEqual(times[-1].end_ms, 13864)
        self.assertEqual(times[-1].end_ms - times[-1].start_ms, 3000)
        self.assertEqual([t.start_ms for t in times], [0, 1500, 3000, 4500, 6000, 7500, 9000, 10500, 10864])
        self.assertTrue(all(t.end_ms - t.start_ms == 3000 for t in times))
        self.assertTrue(all(left.start_ms < right.start_ms for left, right in zip(times, times[1:])))

    def test_tiny_audio_still_has_non_empty_window(self):
        times = window_times_from_plan(_plan_windows_samples(1))
        self.assertEqual([(t.start_ms, t.end_ms) for t in times], [(0, 1)])

    def test_scored_windows_from_plan_and_length_mismatch(self):
        plan = _plan_windows_samples(96_000)
        windows = scored_windows_from_plan(plan, [0.5, 0.7, 0.9])
        self.assertEqual([(w.index, w.start_ms, w.end_ms) for w in windows], [(0, 0, 3000), (1, 1500, 4500), (2, 3000, 6000)])
        with self.assertRaises(ValueError):
            scored_windows_from_plan(plan, [0.5, 0.7])
        with self.assertRaises(ValueError):
            scored_windows_from_plan(plan, [0.5, 0.7, 1.2])
        with self.assertRaises(ValueError):
            window_times_from_plan(())


class CandidateRuleTests(unittest.TestCase):
    def setUp(self):
        self.policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=30000, max_gap_ms=0)

    def test_all_windows_below_low_produce_no_candidates(self):
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70)
        self.assertEqual(build_candidates(_windows([0.0, 0.1, 0.399999]), policy), [])
        self.assertEqual(build_candidates([], policy), [])

    def test_contiguous_windows_merge_and_score_is_window_mean(self):
        candidates = build_candidates(_windows([0.8, 0.9, 0.85]), self.policy)
        self.assertEqual(len(candidates), 1)
        candidate = candidates[0]
        self.assertEqual((candidate.start_ms, candidate.end_ms), (0, 6000))
        self.assertAlmostEqual(candidate.score, (0.8 + 0.9 + 0.85) / 3.0, places=12)
        self.assertEqual(candidate.band, BAND_HIGH)
        self.assertEqual(candidate.window_indices, (0, 1, 2))
        self.assertEqual(candidate.window_count, 3)
        self.assertEqual(dict(candidate.band_counts), {BAND_MID: 0, BAND_HIGH: 3})

    def test_threshold_equality_and_band_counts(self):
        # 0.40 与 0.70 边界：>= low 保留；>= high 为 high 带
        candidates = build_candidates(_windows([0.40, 0.70, 0.699999]), self.policy)
        self.assertEqual(len(candidates), 1)
        candidate = candidates[0]
        self.assertAlmostEqual(candidate.score, (0.40 + 0.70 + 0.699999) / 3.0, places=12)
        self.assertEqual(candidate.band, BAND_MID)
        self.assertEqual(dict(candidate.band_counts), {BAND_MID: 2, BAND_HIGH: 1})

    def test_window_below_low_drops_entire_run(self):
        candidates = build_candidates(_windows([0.39, 0.39, 0.39]), self.policy)
        self.assertEqual(candidates, [])

    def test_min_interval_drops_short_audio_window(self):
        short = scored_windows_from_plan(_plan_windows_samples(16_000), [0.9])
        self.assertEqual(build_candidates(short, SegmentationPolicy(min_interval_ms=3000)), [])
        relaxed = SegmentationPolicy(min_interval_ms=1000, max_interval_ms=30000)
        candidates = build_candidates(short, relaxed)
        self.assertEqual(len(candidates), 1)
        self.assertEqual((candidates[0].start_ms, candidates[0].end_ms), (0, 1000))
        self.assertEqual(candidates[0].band, BAND_HIGH)

    def test_short_tail_window_merges_when_overlapping_previous(self):
        # 9.7 s：最后一窗起点 6.7 s、末端 9.7 s；与前一窗重叠 => 合并为 0–9700
        plan = _plan_windows_samples(155_200)
        windows = scored_windows_from_plan(plan, [0.9, 0.9, 0.9, 0.9, 0.9, 0.9])
        candidates = build_candidates(windows, self.policy)
        self.assertEqual(len(candidates), 1)
        self.assertEqual((candidates[0].start_ms, candidates[0].end_ms), (0, 9700))
        self.assertEqual(candidates[0].window_count, 6)

    def test_gap_bridging_by_uncovered_milliseconds(self):
        # 保留窗 w0 [0,3000] 与 w4 [6000,9000]；中间 3 个低分窗不参与；覆盖间隙 = 3000 ms
        windows = [
            WindowScore(0, 0, 3000, 0.9),
            WindowScore(1, 1500, 4500, 0.1),
            WindowScore(2, 3000, 6000, 0.1),
            WindowScore(3, 4500, 7500, 0.1),
            WindowScore(4, 6000, 9000, 0.9),
        ]
        strict = build_candidates(windows, SegmentationPolicy(max_gap_ms=0))
        self.assertEqual([(c.start_ms, c.end_ms) for c in strict], [(0, 3000), (6000, 9000)])
        self.assertEqual([c.window_indices for c in strict], [(0,), (4,)])

        near = build_candidates(windows, SegmentationPolicy(max_gap_ms=2999))
        self.assertEqual([(c.start_ms, c.end_ms) for c in near], [(0, 3000), (6000, 9000)])

        merged = build_candidates(windows, SegmentationPolicy(max_gap_ms=3000))
        self.assertEqual(len(merged), 1)
        candidate = merged[0]
        self.assertEqual((candidate.start_ms, candidate.end_ms), (0, 9000))
        self.assertEqual(candidate.window_indices, (0, 4))
        self.assertEqual(candidate.window_count, 2)
        # 被桥接间隙内的低分窗不计入候选分数：均值只取两个 0.9
        self.assertAlmostEqual(candidate.score, 0.9, places=12)
        self.assertEqual(dict(candidate.band_counts), {BAND_MID: 0, BAND_HIGH: 2})

    def test_single_low_window_covered_by_adjacent_windows_is_implicitly_bridged(self):
        # 3s 窗/1.5s 步长下 w0=[0,3000]、w2=[3000,6000] 覆盖相邻（间隙 0），即使 max_gap=0 也合并
        windows = [
            WindowScore(0, 0, 3000, 0.9),
            WindowScore(1, 1500, 4500, 0.1),
            WindowScore(2, 3000, 6000, 0.9),
        ]
        candidates = build_candidates(windows, SegmentationPolicy(max_gap_ms=0))
        self.assertEqual(len(candidates), 1)
        candidate = candidates[0]
        self.assertEqual((candidate.start_ms, candidate.end_ms), (0, 6000))
        self.assertEqual(candidate.window_indices, (0, 2))
        self.assertAlmostEqual(candidate.score, 0.9, places=12)

    def test_overlong_splits_at_end_boundary_when_start_would_be_too_short(self):
        # 9 s / 5 窗；最低分 w1=0.5；其起点边界 t=1500 会留下 1500 ms < min，故用终点边界 t=4500
        windows = _windows([0.9, 0.5, 0.8, 0.9, 0.9])
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=6000)
        candidates = build_candidates(windows, policy)
        self.assertEqual([(c.start_ms, c.end_ms) for c in candidates], [(0, 4500), (4500, 9000)])
        self.assertEqual([c.window_indices for c in candidates], [(0, 1), (2, 3, 4)])
        self.assertAlmostEqual(candidates[0].score, (0.9 + 0.5) / 2.0, places=12)
        self.assertEqual(candidates[0].band, BAND_HIGH)  # 0.70 属于 high
        self.assertAlmostEqual(candidates[1].score, (0.8 + 0.9 + 0.9) / 3.0, places=12)
        self.assertEqual(candidates[1].band, BAND_HIGH)

    def test_overlong_picks_more_balanced_boundary_of_lowest_window(self):
        # 10.5 s / 6 窗；最低分 w2=0.5（起点 3000、终点 6000）。
        # 起点切：左 3000、右 7500（差 4500）；终点切：左 6000、右 4500（差 1500）=> 选终点切 t=6000。
        windows = _windows([0.9, 0.8, 0.5, 0.9, 0.8, 0.9])
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=9000)
        candidates = build_candidates(windows, policy)
        self.assertEqual([(c.start_ms, c.end_ms) for c in candidates], [(0, 6000), (6000, 10500)])
        self.assertEqual([c.window_indices for c in candidates], [(0, 1, 2), (3, 4, 5)])
        self.assertAlmostEqual(candidates[0].score, (0.9 + 0.8 + 0.5) / 3.0, places=12)
        self.assertAlmostEqual(candidates[1].score, (0.9 + 0.8 + 0.9) / 3.0, places=12)
        self.assertEqual(candidates[0].band, BAND_HIGH)
        self.assertEqual(candidates[1].band, BAND_HIGH)

    def test_lowest_first_window_is_cut_at_its_end_boundary(self):
        windows = _windows([0.5, 0.9, 0.9, 0.9, 0.9, 0.9])
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=9000)
        candidates = build_candidates(windows, policy)
        self.assertEqual([(c.start_ms, c.end_ms) for c in candidates], [(0, 3000), (3000, 10500)])
        self.assertEqual([c.window_indices for c in candidates], [(0,), (1, 2, 3, 4, 5)])
        self.assertAlmostEqual(candidates[0].score, 0.5, places=12)
        self.assertEqual(candidates[0].band, BAND_MID)
        self.assertAlmostEqual(candidates[1].score, 0.9, places=12)

    def test_lowest_last_window_is_cut_at_its_start_boundary(self):
        windows = _windows([0.9, 0.9, 0.9, 0.9, 0.9, 0.5])
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=9000)
        candidates = build_candidates(windows, policy)
        self.assertEqual([(c.start_ms, c.end_ms) for c in candidates], [(0, 7500), (7500, 10500)])
        self.assertEqual([c.window_indices for c in candidates], [(0, 1, 2, 3, 4), (5,)])
        self.assertAlmostEqual(candidates[0].score, 0.9, places=12)
        self.assertAlmostEqual(candidates[1].score, 0.5, places=12)
        self.assertEqual(candidates[1].band, BAND_MID)

    def test_split_does_not_fill_bridged_gap(self):
        # 保留 w0=[0,3000] 与 w5=[9000,12000]，间隙 6000 被 max_gap 桥接；max=9000 时切成两段，
        # 两段之间仍保留 6000 ms 未覆盖间隙，且各自 <= 9000。
        windows = [
            WindowScore(0, 0, 3000, 0.9),
            WindowScore(1, 1500, 4500, 0.1),
            WindowScore(2, 3000, 6000, 0.1),
            WindowScore(3, 4500, 7500, 0.1),
            WindowScore(4, 6000, 9000, 0.1),
            WindowScore(5, 9000, 12000, 0.9),
        ]
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=9000, max_gap_ms=6000)
        candidates = build_candidates(windows, policy)
        self.assertEqual([(c.start_ms, c.end_ms) for c in candidates], [(0, 3000), (9000, 12000)])
        self.assertEqual([c.window_indices for c in candidates], [(0,), (5,)])
        self.assertTrue(all(c.end_ms - c.start_ms <= policy.max_interval_ms for c in candidates))

    def test_recursive_split_respects_bounds_and_partitions_windows(self):
        scores = [0.9 - ((index * 7) % 5) * 0.1 for index in range(25)]  # 39 s；最低分多处出现
        windows = _windows(scores)
        policy = SegmentationPolicy(low_threshold=0.40, high_threshold=0.70, min_interval_ms=3000, max_interval_ms=15000)
        candidates = build_candidates(windows, policy)
        self.assertGreater(len(candidates), 1)
        self.assertEqual(sum(c.window_count for c in candidates), 25)
        assigned = [index for c in candidates for index in c.window_indices]
        self.assertEqual(len(assigned), len(set(assigned)))
        score_by_index = {w.index: w.score for w in windows}
        for candidate in candidates:
            with self.subTest(candidate=(candidate.start_ms, candidate.end_ms)):
                self.assertGreaterEqual(candidate.end_ms - candidate.start_ms, policy.min_interval_ms)
                self.assertLessEqual(candidate.end_ms - candidate.start_ms, policy.max_interval_ms)
                expected_score = sum(score_by_index[index] for index in candidate.window_indices) / candidate.window_count
                self.assertAlmostEqual(candidate.score, expected_score, places=12)
                self.assertEqual(candidate.band, policy.band_for(candidate.score))

    def test_random_policies_preserve_invariants(self):
        rng = random.Random(20270102)
        for case in range(25):
            seconds = rng.choice([9.0, 10.5, 12.0, 24.0, 39.0, 60.0])
            plan = contracts.plan_windows(int(round(seconds * 16_000)))
            scores = [rng.choice([0.1, 0.25, 0.39, 0.4, 0.55, 0.7, 0.85, 0.95]) for _ in plan]
            windows = scored_windows_from_plan(plan, scores)
            policy = SegmentationPolicy(
                low_threshold=0.40,
                high_threshold=0.70,
                min_interval_ms=rng.choice([3000, 4500]),
                max_interval_ms=rng.choice([6000, 9000, 15000, 30000]),
                max_gap_ms=rng.choice([0, 0, 1500, 3000]),
            )
            candidates = build_candidates(windows, policy)
            score_by_index = {w.index: w.score for w in windows}
            with self.subTest(case=case, policy=policy, seconds=seconds):
                for previous, following in zip(candidates, candidates[1:]):
                    self.assertLessEqual(previous.end_ms, following.start_ms)
                assigned: list[int] = []
                for candidate in candidates:
                    self.assertGreaterEqual(candidate.end_ms - candidate.start_ms, policy.min_interval_ms)
                    self.assertLessEqual(candidate.end_ms - candidate.start_ms, policy.max_interval_ms)
                    self.assertGreaterEqual(candidate.start_ms, 0)
                    self.assertLessEqual(candidate.end_ms, int(round(seconds * 1000)))
                    self.assertTrue(all(score_by_index[index] >= policy.low_threshold for index in candidate.window_indices))
                    expected = sum(score_by_index[index] for index in candidate.window_indices) / candidate.window_count
                    self.assertAlmostEqual(candidate.score, expected, places=12)
                    self.assertIn(candidate.band, {BAND_MID, BAND_HIGH})
                    assigned.extend(candidate.window_indices)
                self.assertEqual(len(assigned), len(set(assigned)))

    def test_input_validation(self):
        good = WindowScore(0, 0, 3000, 0.5)
        with self.assertRaises(ValueError):
            build_candidates([WindowScore(1, 0, 3000, 0.5), WindowScore(1, 1500, 4500, 0.5)])
        with self.assertRaises(ValueError):
            build_candidates([WindowScore(0, 1000, 1000, 0.5)])
        with self.assertRaises(ValueError):
            build_candidates([WindowScore(0, 0, 3000, 1.1)])
        with self.assertRaises(ValueError):
            build_candidates([WindowScore(0, 0, 3000, math.nan)])
        with self.assertRaises(ValueError):
            validate_scoring_windows([{"index": 0}])
        self.assertEqual(validate_scoring_windows([good]), (good,))

    def test_candidate_to_dict_shape_and_rounding(self):
        windows = _windows([0.8, 0.9, 0.85])
        candidate = build_candidates(windows, self.policy)[0]
        payload = candidate.to_dict(score_digits=8)
        self.assertEqual(set(payload), {"start_ms", "end_ms", "score", "band", "window_count", "window_index_start", "window_index_end", "band_counts"})
        self.assertEqual(payload["score"], round((0.8 + 0.9 + 0.85) / 3.0, 8))
        self.assertEqual(payload["band"], BAND_HIGH)
        self.assertEqual(payload["band_counts"], {"mid": 0, "high": 3})
        self.assertEqual(payload["window_index_start"], 0)
        self.assertEqual(payload["window_index_end"], 2)


if __name__ == "__main__":
    unittest.main()

