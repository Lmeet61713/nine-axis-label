"""逐窗分数缓存单元测试（音频候选切分）。

模块名：audio_dog.tests.test_score_cache
职责：验证缓存 key 稳定性（阈值/切分参数不进入 key）、缓存文件内容字段、窗口规划与分数映射校验、
      source 路径/大小/mtime、模型/参考集指纹、运行时、schema/评分契约变化时的失效原因、
      损坏缓存回退与原子覆盖写入。
边界：只在临时目录写合成文件/缓存；不加载模型、不读真实音频、不写仓库缓存目录、不访问数据库。
关联：audio_dog.score_cache；audio_dog.segment
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

from audio_dog import contracts
from audio_dog.score_cache import (
    CACHE_INVALIDATION_CONDITIONS,
    CACHE_SCHEMA_VERSION,
    build_cache_key,
    build_cache_payload,
    cache_file_path,
    load_score_cache,
    source_fingerprint,
    validate_cache_identity,
    write_score_cache,
)
from audio_dog.segmentation import samples_to_ms, window_times_from_plan


def _base_identity(source_path: Path, *, space: str = "base") -> dict:
    fingerprint = source_fingerprint(source_path)
    return {
        "cache_schema_version": CACHE_SCHEMA_VERSION,
        "source": fingerprint.identity(),
        "space": space,
        "embedding_id": "beats-as2m-frozen-12l-mean-768-v1" if space == "base" else "dog-v2-beats6-tuned-12l-mean-768-v1",
        "model_fingerprint": {
            "active_dog_version": "dog-v2-test",
            "shared_beats_sha256": "1" * 64,
            "dog_checkpoint_sha256": "2" * 64,
            "pipeline_version": "test-pipeline-v1",
        },
        "reference_fingerprint": {
            "id": "ref-test-v1",
            "status": "temporary",
            "manifest_sha256": "3" * 64,
            "references": [{"id": "R1", "sha256": "4" * 64, "bytes": 123, "duration_seconds": 1.5}],
        },
        "runtime": {"device": "cpu", "batch_size": 8, "threads": None, "torch_version": "2.7.1+cpu"},
        "preprocessing_contract": contracts.PREPROCESSING_CONTRACT,
        "window_contract": {"window_seconds": 3.0, "hop_seconds": 1.5, "sample_rate_hz": 16000},
        "scoring": {"reference_aggregation": "mean", "mapped_window_score": "score = (S + 1) / 2"},
        "pipeline_version": "test-pipeline-v1",
    }


class CacheRoundTripTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.source = self.root / "query.wav"
        self.source.write_bytes(b"fake-audio-content-0123456789")
        self.cache_dir = self.root / "cache"
        self.identity = _base_identity(self.source)

    def tearDown(self):
        self._tmp.cleanup()

    def _write(self, *, sample_count: int = 48_000, raw=(0.2,), scores=(0.6,), cache_dir: Path | None = None, identity: dict | None = None) -> Path:
        return write_score_cache(
            cache_dir or self.cache_dir,
            identity=identity or self.identity,
            sample_count_16k=sample_count,
            raw_cosines=list(raw),
            scores=list(scores),
            display_path_value="query.wav",
            resolved_path_value=str(self.source.resolve()),
        )

    def test_write_and_load_roundtrip_and_payload_fields(self):
        target = self._write()
        self.assertTrue(target.is_file())
        self.assertEqual(target.name, f"scores-v1-base-{build_cache_key(self.identity)[:32]}.json")
        self.assertEqual(target.parent, self.cache_dir)
        payload = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(payload["cache_schema_version"], CACHE_SCHEMA_VERSION)
        self.assertEqual(payload["cache_key"], build_cache_key(self.identity))
        self.assertEqual(payload["source"]["path"], os.path.normcase(str(self.source.resolve())))
        self.assertEqual(payload["source"]["size_bytes"], self.source.stat().st_size)
        self.assertEqual(payload["source"]["mtime_ns"], self.source.stat().st_mtime_ns)
        self.assertEqual(payload["source_display_path"], "query.wav")
        self.assertEqual(payload["space"], "base")
        self.assertEqual(payload["embedding_id"], "beats-as2m-frozen-12l-mean-768-v1")
        self.assertEqual(payload["model_fingerprint"], self.identity["model_fingerprint"])
        self.assertEqual(payload["reference_fingerprint"], self.identity["reference_fingerprint"])
        self.assertEqual(payload["runtime"], self.identity["runtime"])
        self.assertEqual(payload["sample_count_16k"], 48_000)
        self.assertEqual(payload["duration_ms"], 3000)
        self.assertEqual(payload["window_count"], 1)
        self.assertEqual(payload["windows"], [{"index": 0, "start_ms": 0, "end_ms": 3000, "raw_cosine": 0.2, "score": 0.6}])
        self.assertGreaterEqual(len(CACHE_INVALIDATION_CONDITIONS), 6)
        self.assertTrue(any("阈值" in item and "不参与" in item for item in CACHE_INVALIDATION_CONDITIONS))
        # 缓存不保存阈值、候选或切分策略字段
        for forbidden in ("low_threshold", "high_threshold", "min_interval_ms", "max_interval_ms", "max_gap_ms", "candidates", "band"):
            self.assertNotIn(forbidden, payload)

        lookup = load_score_cache(self.cache_dir, self.identity)
        self.assertTrue(lookup.hit)
        self.assertEqual(lookup.reason, "ok")
        self.assertEqual(lookup.path, target)
        self.assertEqual(lookup.sample_count_16k, 48_000)
        self.assertEqual(lookup.duration_ms, 3000)
        self.assertEqual([(w.index, w.start_ms, w.end_ms, w.score) for w in lookup.windows], [(0, 0, 3000, 0.6)])
        self.assertEqual(lookup.raw_cosines, (0.2,))

    def test_multiple_windows_geometry_matches_plan(self):
        source = self.root / "long.wav"
        source.write_bytes(b"longer-fake-audio")
        identity = _base_identity(source)
        sample_count = 90_514  # 3 windows: 0–3000, 1500–4500, 4157–5657 (tail aligned)
        times = window_times_from_plan(contracts.plan_windows(sample_count))
        raw = [0.1, 0.2, 0.3]
        scores = [(value + 1.0) / 2.0 for value in raw]
        target = self._write(sample_count=sample_count, raw=raw, scores=scores, identity=identity)
        payload = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(payload["window_count"], len(times))
        self.assertEqual(payload["duration_ms"], times[-1].end_ms)
        self.assertEqual([(w["index"], w["start_ms"], w["end_ms"]) for w in payload["windows"]], [(t.index, t.start_ms, t.end_ms) for t in times])
        lookup = load_score_cache(self.cache_dir, identity)
        self.assertTrue(lookup.hit)
        self.assertEqual([w.score for w in lookup.windows], scores)

    def test_tuned_space_uses_separate_file_and_identity(self):
        tuned_identity = _base_identity(self.source, space="tuned")
        base_target = self._write()
        tuned_target = self._write(identity=tuned_identity)
        self.assertNotEqual(base_target, tuned_target)
        self.assertIn("-tuned-", tuned_target.name)
        self.assertTrue(load_score_cache(self.cache_dir, self.identity).hit)
        self.assertTrue(load_score_cache(self.cache_dir, tuned_identity).hit)
        # 用 base 的 identity 绝不能命中 tuned 缓存
        self.assertFalse(load_score_cache(self.cache_dir, {**self.identity, "embedding_id": tuned_identity["embedding_id"]}).hit)

    def test_atomic_overwrite_leaves_only_target_file(self):
        first = self._write(raw=(0.2,), scores=(0.6,))
        first_payload = first.read_text(encoding="utf-8")
        second = self._write(raw=(-0.4,), scores=(0.3,))
        self.assertEqual(first, second)
        files = sorted(path.name for path in self.cache_dir.iterdir())
        self.assertEqual(files, [first.name])
        self.assertNotEqual(first.read_text(encoding="utf-8"), first_payload)
        self.assertEqual(json.loads(first.read_text(encoding="utf-8"))["windows"][0]["raw_cosine"], -0.4)

    def test_load_missing_cache_dir_does_not_create_it(self):
        missing_dir = self.root / "never-created"
        lookup = load_score_cache(missing_dir, self.identity)
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "missing")
        self.assertFalse(missing_dir.exists())

    def test_load_corrupt_json_and_non_object(self):
        target = self._write()
        target.write_text("{broken", encoding="utf-8")
        lookup = load_score_cache(self.cache_dir, self.identity)
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "invalid_json")
        target.write_text("[1, 2, 3]", encoding="utf-8")
        self.assertEqual(load_score_cache(self.cache_dir, self.identity).reason, "invalid_json")


class CacheInvalidationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.source = self.root / "query.wav"
        self.source.write_bytes(b"fake-audio-content-0123456789")
        self.cache_dir = self.root / "cache"
        self.identity = _base_identity(self.source)
        self.target = write_score_cache(
            self.cache_dir,
            identity=self.identity,
            sample_count_16k=48_000,
            raw_cosines=[0.2],
            scores=[0.6],
        )
        self.payload = json.loads(self.target.read_text(encoding="utf-8"))

    def tearDown(self):
        self._tmp.cleanup()

    def _rewrite(self, payload: dict) -> None:
        self.target.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    def test_key_is_deterministic_and_ignores_source_size_mtime(self):
        first = build_cache_key(self.identity)
        self.assertEqual(first, build_cache_key(_base_identity(self.source)))
        self.assertEqual(len(first), 64)
        stat = self.source.stat()
        os.utime(self.source, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000))
        self.assertEqual(first, build_cache_key(_base_identity(self.source)))
        self.source.write_bytes(b"changed-size-and-content")
        self.assertEqual(first, build_cache_key(_base_identity(self.source)))
        # 但内容变化后的 source 身份会让缓存失效
        lookup = load_score_cache(self.cache_dir, _base_identity(self.source))
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "source_changed")

    def test_key_changes_for_space_embedding_model_reference_runtime_and_contracts(self):
        base_key = build_cache_key(self.identity)
        variants = {
            "space": {**self.identity, "space": "tuned", "embedding_id": "dog-v2-beats6-tuned-12l-mean-768-v1"},
            "embedding_id": {**self.identity, "embedding_id": "other-embedding-id"},
            "model": {**self.identity, "model_fingerprint": {**self.identity["model_fingerprint"], "shared_beats_sha256": "9" * 64}},
            "reference": {**self.identity, "reference_fingerprint": {**self.identity["reference_fingerprint"], "manifest_sha256": "9" * 64}},
            "runtime_device": {**self.identity, "runtime": {**self.identity["runtime"], "device": "cuda"}},
            "runtime_batch": {**self.identity, "runtime": {**self.identity["runtime"], "batch_size": 4}},
            "runtime_threads": {**self.identity, "runtime": {**self.identity["runtime"], "threads": 4}},
            "runtime_torch": {**self.identity, "runtime": {**self.identity["runtime"], "torch_version": "9.9.9"}},
            "pipeline": {**self.identity, "pipeline_version": "other-pipeline"},
            "preprocessing": {**self.identity, "preprocessing_contract": "other-contract"},
            "window": {**self.identity, "window_contract": {**self.identity["window_contract"], "hop_seconds": 1.0}},
            "scoring": {**self.identity, "scoring": {**self.identity["scoring"], "reference_aggregation": "max"}},
        }
        for name, variant in variants.items():
            with self.subTest(name=name):
                self.assertNotEqual(base_key, build_cache_key(variant))

    def test_thresholds_cannot_enter_cache_identity(self):
        for key in ("low_threshold", "high_threshold", "min_interval_ms", "max_interval_ms", "max_gap_ms"):
            with self.subTest(key=key):
                with self.assertRaises(ValueError):
                    validate_cache_identity({**self.identity, key: 0.4})
                with self.assertRaises(ValueError):
                    build_cache_key({**self.identity, key: 0.4})
        with self.assertRaises(ValueError):
            validate_cache_identity({key: value for key, value in self.identity.items() if key != "space"})

    def test_source_size_or_mtime_change_invalidates(self):
        with self.source.open("ab") as stream:
            stream.write(b"x")
        lookup = load_score_cache(self.cache_dir, _base_identity(self.source))
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "source_changed")

        self.source.write_bytes(b"fake-audio-content-0123456789")
        stat = self.source.stat()
        os.utime(self.source, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
        lookup = load_score_cache(self.cache_dir, _base_identity(self.source))
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "source_changed")

    def test_changed_source_path_misses_with_new_key(self):
        other = self.root / "other.wav"
        other.write_bytes(self.source.read_bytes())
        other_identity = _base_identity(other)
        self.assertNotEqual(build_cache_key(self.identity), build_cache_key(other_identity))
        lookup = load_score_cache(self.cache_dir, other_identity)
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "missing")

    def test_tampered_identity_fields_report_specific_reasons(self):
        cases = [
            ("source_path_changed", lambda p: p["source"].__setitem__("path", "d:\\elsewhere\\query.wav")),
            ("source_changed", lambda p: p["source"].__setitem__("size_bytes", p["source"]["size_bytes"] + 1)),
            ("source_changed", lambda p: p["source"].__setitem__("mtime_ns", p["source"]["mtime_ns"] + 1)),
            ("space_changed", lambda p: p.__setitem__("space", "tuned")),
            ("embedding_id_changed", lambda p: p.__setitem__("embedding_id", "other")),
            ("model_changed", lambda p: p["model_fingerprint"].__setitem__("active_dog_version", "other")),
            ("reference_changed", lambda p: p["reference_fingerprint"].__setitem__("id", "other")),
            ("runtime_changed", lambda p: p.__setitem__("runtime", {**p["runtime"], "batch_size": 1})),
            ("pipeline_changed", lambda p: p.__setitem__("pipeline_version", "other")),
            ("preprocessing_changed", lambda p: p.__setitem__("preprocessing_contract", "other")),
            ("window_contract_changed", lambda p: p["window_contract"].__setitem__("hop_seconds", 1.0)),
            ("scoring_changed", lambda p: p["scoring"].__setitem__("reference_aggregation", "max")),
        ]
        for expected_reason, mutate in cases:
            with self.subTest(reason=expected_reason):
                payload = json.loads(json.dumps(self.payload))
                mutate(payload)
                self._rewrite(payload)
                lookup = load_score_cache(self.cache_dir, self.identity)
                self.assertFalse(lookup.hit)
                self.assertEqual(lookup.reason, expected_reason)

    def test_schema_version_and_cache_key_tamper(self):
        payload = json.loads(json.dumps(self.payload))
        payload["cache_schema_version"] = 99
        self._rewrite(payload)
        self.assertEqual(load_score_cache(self.cache_dir, self.identity).reason, "schema_version_changed")

        payload = json.loads(json.dumps(self.payload))
        payload["cache_key"] = "0" * 64
        self._rewrite(payload)
        self.assertEqual(load_score_cache(self.cache_dir, self.identity).reason, "cache_key_mismatch")

    def test_missing_cache_returns_missing(self):
        self.target.unlink()
        lookup = load_score_cache(self.cache_dir, self.identity)
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "missing")

    def test_window_or_mapping_tamper_invalidates(self):
        mutations = [
            ("windows_invalid:sample_count_16k", lambda p: p.__setitem__("sample_count_16k", 0)),
            ("windows_invalid:duration_ms", lambda p: p.__setitem__("duration_ms", 1)),
            ("windows_invalid:count", lambda p: p.__setitem__("windows", [])),
            ("windows_invalid:geometry", lambda p: p["windows"][0].__setitem__("start_ms", 1)),
            ("windows_invalid:raw_cosine", lambda p: p["windows"][0].__setitem__("raw_cosine", 2.0)),
            ("windows_invalid:score", lambda p: p["windows"][0].__setitem__("score", 2.0)),
            ("windows_invalid:mapping", lambda p: p["windows"][0].__setitem__("score", 0.1)),
        ]
        for expected_reason, mutate in mutations:
            with self.subTest(reason=expected_reason):
                payload = json.loads(json.dumps(self.payload))
                mutate(payload)
                self._rewrite(payload)
                lookup = load_score_cache(self.cache_dir, self.identity)
                self.assertFalse(lookup.hit)
                self.assertEqual(lookup.reason, expected_reason)

    def test_unreadable_cache_is_a_miss(self):
        self.cache_dir.mkdir(exist_ok=True)
        # 让目标路径成为目录，read_text 抛出 OSError -> unreadable_cache
        if self.target.exists():
            self.target.unlink()
        self.target.mkdir()
        lookup = load_score_cache(self.cache_dir, self.identity)
        self.assertFalse(lookup.hit)
        self.assertEqual(lookup.reason, "unreadable_cache")


class CacheBuildValidationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.source = self.root / "query.wav"
        self.source.write_bytes(b"fake-audio-content")
        self.identity = _base_identity(self.source)
        self.cache_dir = self.root / "cache"

    def tearDown(self):
        self._tmp.cleanup()

    def test_write_rejects_bad_sample_count_lengths_raw_and_mapping(self):
        cases = [
            ("sample_count", dict(sample_count_16k=0, raw_cosines=(0.0,), scores=(0.5,))),
            ("sample_count_bool", dict(sample_count_16k=True, raw_cosines=(0.0,), scores=(0.5,))),
            ("length", dict(sample_count_16k=48_000, raw_cosines=(0.0, 0.1), scores=(0.5, 0.55))),
            ("raw_high", dict(sample_count_16k=48_000, raw_cosines=(1.1,), scores=(1.0,))),
            ("raw_nan", dict(sample_count_16k=48_000, raw_cosines=(float("nan"),), scores=(0.5,))),
            ("score_high", dict(sample_count_16k=48_000, raw_cosines=(0.0,), scores=(1.1,))),
            ("mapping", dict(sample_count_16k=48_000, raw_cosines=(0.0,), scores=(0.6,))),
        ]
        for name, kwargs in cases:
            with self.subTest(case=name):
                with self.assertRaises(ValueError):
                    build_cache_payload(identity=self.identity, **kwargs)

    def test_source_fingerprint_fields_and_missing_file(self):
        fingerprint = source_fingerprint(self.source)
        self.assertEqual(fingerprint.size_bytes, self.source.stat().st_size)
        self.assertEqual(fingerprint.mtime_ns, self.source.stat().st_mtime_ns)
        self.assertEqual(fingerprint.canonical_path, os.path.normcase(str(self.source.resolve())))
        self.assertEqual(fingerprint.identity()["path"], fingerprint.canonical_path)
        self.assertNotIn("resolved_path", fingerprint.identity())
        with self.assertRaises(FileNotFoundError):
            source_fingerprint(self.root / "missing.wav")
        with self.assertRaises(FileNotFoundError):
            source_fingerprint(self.root)

    def test_cache_file_path_validation(self):
        key = build_cache_key(self.identity)
        with self.assertRaises(ValueError):
            cache_file_path(self.cache_dir, space="other", cache_key=key)
        with self.assertRaises(ValueError):
            cache_file_path(self.cache_dir, space="base", cache_key="not-a-key")
        path = cache_file_path(self.cache_dir, space="base", cache_key=key)
        self.assertEqual(path.name, f"scores-v1-base-{key[:32]}.json")

    def test_payload_source_fields_use_tamper_evidence_and_no_thresholds(self):
        payload = build_cache_payload(
            identity=self.identity,
            sample_count_16k=48_000,
            raw_cosines=[-0.25],
            scores=[0.375],
            display_path_value="model_data/query.wav",
            resolved_path_value="/abs/query.wav",
        )
        self.assertEqual(payload["source_display_path"], "model_data/query.wav")
        self.assertEqual(payload["source_resolved_path"], "/abs/query.wav")
        self.assertEqual(payload["windows"][0]["raw_cosine"], -0.25)
        self.assertEqual(payload["windows"][0]["score"], 0.375)
        self.assertEqual(payload["cache_key"], build_cache_key(self.identity))


if __name__ == "__main__":
    unittest.main()

