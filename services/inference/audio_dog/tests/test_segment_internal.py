"""segment 编排 / 缓存复用与失效 / 部分失败测试（音频候选切分）。

模块名：audio_dog.tests.test_segment_internal
职责：用可注入的假 embedding 模型与合成 WAV 验证 run_segment：embedding-only 调用（不含门控/四分类）、
      base/tuned 分开计算与分开缓存、阈值变化命中缓存且不加载模型、源/mtime/参考 manifest 变化失效、
      逐空间部分复用、文件/文件夹输入与 CSV 忽略、部分失败 errors、临时/重叠告警与配置校验。
边界：只在临时目录写合成 WAV/缓存；不读真实视频/真实参考音频；不写仓库缓存目录、不写数据库；
      假模型只返回确定性 768 维向量，不代表真实模型相似度；真实模型路径由 test_segment_cli / test_model_embedding_only 覆盖。
关联：audio_dog.segment、audio_dog.score_cache、audio_dog.references；docs/PRD/...v0.2 §4.2-§4.4
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import numpy as np
import soundfile as sf

from audio_dog import contracts
from audio_dog.assets import load_and_verify_assets
from audio_dog.references import ReferenceManifestError
from audio_dog.segment import (
    SEGMENT_MEDIA_SUFFIXES,
    SegmentRequest,
    collect_segment_inputs,
    ensure_device_available,
    normalize_device,
    parse_spaces,
    run_segment,
)
from audio_dog.assets import DEFAULT_MODEL_DIR, MANIFEST_FILENAME


ASSETS_PRESENT = (DEFAULT_MODEL_DIR / MANIFEST_FILENAME).is_file()
FORBIDDEN_MODEL_KEYS = ("animal_gate", "species_gate", "dog_4class", "animal_probs", "species_probs", "dog_probs", "gates_seconds", "dog_head_seconds")


def _write_wav(path: Path, seconds: float, frequency: float = 440.0, amplitude: float = 0.25) -> None:
    t = np.arange(int(round(seconds * 16_000)), dtype=np.float32) / 16_000
    data = (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)
    sf.write(str(path), data, 16_000, subtype="FLOAT")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class _FakeResult:
    def __init__(self, plan, spaces, base, tuned, timings):
        self.plan = plan
        self.spaces = tuple(spaces)
        self.base = base
        self.tuned = tuned
        self.timings = timings

    def embeddings(self, space: str) -> np.ndarray:
        if space == "base" and self.base is not None:
            return self.base
        if space == "tuned" and self.tuned is not None:
            return self.tuned
        raise ValueError(f"space {space!r} was not computed; requested spaces: {list(self.spaces)}")


class _FakeModel:
    """确定性假模型：只实现 extract_embeddings_only，不产生任何概率/门控字段。"""

    def __init__(self, calls: list[dict]):
        self.calls = calls

    def extract_embeddings_only(self, waveform, *, batch_size: int = 8, spaces=("base", "tuned")):
        data = np.asarray(waveform, dtype=np.float32)
        plan = contracts.plan_windows(len(data))
        requested = tuple(spaces)
        self.calls.append({"sample_count": int(data.shape[0]), "batch_size": int(batch_size), "spaces": requested})
        rows: dict[str, list[np.ndarray]] = {"base": [], "tuned": []}
        for spec in plan:
            chunk = data[spec.start_sample : spec.end_sample].astype(np.float64)
            mean_abs = float(np.mean(np.abs(chunk))) if chunk.size else 0.0
            rms = float(np.sqrt(np.mean(chunk ** 2))) if chunk.size else 0.0
            seconds = len(chunk) / 16_000.0
            for space in ("base", "tuned"):
                if space not in requested:
                    continue
                sign = 1.0 if space == "base" else -0.7
                vector = np.zeros(768, dtype=np.float64)
                vector[0] = 1.0
                vector[1] = sign * (10.0 * mean_abs + 0.05)
                vector[2] = 10.0 * rms
                vector[3] = math.sin(spec.index * 0.9 + seconds)
                vector[4] = math.cos(spec.index * 0.4 + 5.0 * mean_abs)
                vector[5] = 0.25 * sign + 0.01 * spec.index
                rows[space].append(vector.astype(np.float32))
        base = np.stack(rows["base"], axis=0) if "base" in requested else None
        tuned = np.stack(rows["tuned"], axis=0) if "tuned" in requested else None
        timings = {"preprocess_seconds": 0.001, "encoder_setup_seconds": 0.001, "shared_layers_seconds": 0.001}
        if "base" in requested:
            timings["base_tail_seconds"] = 0.001
        if "tuned" in requested:
            timings["tuned_tail_seconds"] = 0.001
        timings["total_forward_seconds"] = 0.004
        timings["windows_per_second"] = round(len(plan) / 0.004, 3)
        return _FakeResult(plan, requested, base, tuned, timings)


class InputAndOptionTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_collect_segment_inputs_media_suffixes_recursive_dedup_and_csv_ignored(self):
        media_suffixes = [".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"]
        self.assertEqual(SEGMENT_MEDIA_SUFFIXES, frozenset(media_suffixes))
        inbox = self.root / "inbox"
        (inbox / "nested").mkdir(parents=True)
        for index, suffix in enumerate(media_suffixes):
            target = (inbox / "nested" if index % 2 else inbox) / f"file_{index}{suffix}"
            target.write_bytes(b"stub")
        (inbox / "notes.csv").write_text("a,b\n1,2\n", encoding="utf-8")
        (inbox / "readme.txt").write_text("ignore", encoding="utf-8")
        (inbox / "UPPER.WAV").write_bytes(b"stub")
        (inbox / "song.mp3").write_bytes(b"stub")

        collected, errors = collect_segment_inputs([str(inbox), str(inbox / "song.mp3")])
        self.assertEqual(errors, [])
        names = [path.name for path in collected]
        self.assertEqual(len(collected), len(media_suffixes) + 2)  # UPPER.WAV + song.mp3
        self.assertIn("UPPER.WAV", names)
        self.assertIn("song.mp3", names)
        self.assertTrue(all(path.suffix.lower() in SEGMENT_MEDIA_SUFFIXES for path in collected))
        self.assertNotIn("notes.csv", names)
        self.assertNotIn("readme.txt", names)
        self.assertEqual(names.count("song.mp3"), 1)  # 去重
        self.assertEqual(len({os.path.normcase(str(path.resolve())) for path in collected}), len(collected))

    def test_collect_segment_inputs_errors_for_missing_unsupported_and_empty_dir(self):
        csv_file = self.root / "labels.csv"
        csv_file.write_text("x\n", encoding="utf-8")
        empty_dir = self.root / "empty"
        empty_dir.mkdir()
        (empty_dir / "only.csv").write_text("x\n", encoding="utf-8")
        missing = self.root / "missing.mp4"
        collected, errors = collect_segment_inputs([str(csv_file), str(empty_dir), str(missing)])
        self.assertEqual(collected, [])
        codes = [error["code"] for error in errors]
        self.assertEqual(codes, ["UNSUPPORTED_INPUT", "NO_MEDIA_FILES", "INPUT_NOT_FOUND"])
        self.assertTrue(all(error["space"] is None for error in errors))
        self.assertIn("CSV", errors[0]["message"])
        self.assertIn("CSV", errors[1]["message"])

    def test_parse_spaces(self):
        self.assertEqual(parse_spaces("base"), ("base",))
        self.assertEqual(parse_spaces("tuned"), ("tuned",))
        self.assertEqual(parse_spaces("base,tuned"), ("base", "tuned"))
        self.assertEqual(parse_spaces(" tuned , base "), ("tuned", "base"))
        self.assertEqual(parse_spaces(("base", "tuned")), ("base", "tuned"))
        for bad in ("", "base,", ",tuned", "base,bogus", "base,base", "base,,tuned", None, 123):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_spaces(bad)

    def test_normalize_device_and_cuda_error(self):
        self.assertEqual(normalize_device("cpu"), "cpu")
        self.assertEqual(normalize_device(" CUDA "), "cuda")
        for bad in ("gpu", "cuda:0", "", None):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    normalize_device(bad)
        ensure_device_available("cpu")
        with mock.patch("torch.cuda.is_available", return_value=False):
            with self.assertRaises(ValueError) as ctx:
                ensure_device_available("cuda")
            self.assertIn("CUDA was requested", str(ctx.exception))
            self.assertIn("not available", str(ctx.exception))

    def test_cli_parser_accepts_required_shape_and_device_fallback(self):
        from audio_dog.cli import build_parser

        parser = build_parser()
        parsed = parser.parse_args([
            "segment", "a.wav", "b.wav",
            "--spaces", "base,tuned",
            "--low-threshold", "0.40", "--high-threshold", "0.70",
            "--min-interval-ms", "3000", "--max-interval-ms", "30000",
            "--references-manifest", "refs.json",
            "--scores-cache-dir", "cache",
            "--device", "cuda",
            "--batch-size", "8",
            "--out", "out.json",
        ])
        self.assertEqual(parsed.command, "segment")
        self.assertEqual(parsed.inputs, ["a.wav", "b.wav"])
        self.assertEqual(parsed.segment_device, "cuda")
        self.assertEqual(parsed.references_manifest, "refs.json")
        self.assertEqual(parsed.scores_cache_dir, "cache")
        self.assertEqual((parsed.min_interval_ms, parsed.max_interval_ms, parsed.max_gap_ms), (3000, 30000, 0))
        self.assertEqual(parsed.batch_size, 8)

        # 旧位置 --device 仍兼容：子命令未给 --device 时回退到全局值；都不给时默认 cpu
        parsed_before = parser.parse_args(["--device", "cuda", "segment", "a.wav", "--references-manifest", "refs.json"])
        self.assertIsNone(parsed_before.segment_device)
        self.assertEqual(parsed_before.device, "cuda")
        parsed_default = parser.parse_args(["segment", "a.wav", "--references-manifest", "refs.json"])
        self.assertIsNone(parsed_default.segment_device)
        self.assertEqual(parsed_default.device, "cpu")

        parsed_extras = parser.parse_args([
            "segment", "a.wav", "--references-manifest", "refs.json",
            "--max-gap-ms", "1500", "--model-dir", "models", "--threads", "3",
        ])
        self.assertEqual(parsed_extras.max_gap_ms, 1500)
        self.assertEqual(parsed_extras.segment_model_dir, "models")
        self.assertEqual(parsed_extras.segment_threads, 3)

    def test_run_segment_rejects_bad_config_before_model_or_manifest(self):
        def forbidden_loader(*args, **kwargs):
            raise AssertionError("model loader must not be called for invalid configuration")

        bad_requests = [
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", low_threshold=0.7, high_threshold=0.7),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", low_threshold=-0.1),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", spaces="base,bogus"),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", device="gpu"),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", batch_size=0),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", threads=0),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", min_interval_ms=4000, max_interval_ms=3000),
            SegmentRequest(inputs=("x.wav",), references_manifest="missing.json", max_interval_ms=2000),
        ]
        for request in bad_requests:
            with self.subTest(request=request):
                with self.assertRaises(ValueError):
                    run_segment(request, model_loader=forbidden_loader)

    def test_tampered_reference_manifest_is_fatal_before_model(self):
        ref = self.root / "ref.wav"
        _write_wav(ref, 1.0)
        query = self.root / "query.wav"
        _write_wav(query, 4.0)
        manifest = self.root / "manifest.json"
        manifest.write_text(
            json.dumps({
                "schema_version": 1,
                "id": "tampered-v1",
                "status": "temporary",
                "is_official": False,
                "references": [{"id": "R1", "file": "ref.wav", "sha256": "0" * 64, "duration_seconds": 1.0}],
            }),
            encoding="utf-8",
        )

        def forbidden_loader(*args, **kwargs):
            raise AssertionError("model loader must not be called when the reference manifest fails validation")

        request = SegmentRequest(inputs=(str(query),), references_manifest=str(manifest), scores_cache_dir=str(self.root / "cache"))
        with self.assertRaises(ReferenceManifestError):
            run_segment(request, model_loader=forbidden_loader)
        self.assertFalse((self.root / "cache").exists())


@unittest.skipUnless(ASSETS_PRESENT, "model assets are not present in model_data/audio_model")
class SegmentInternalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assets = load_and_verify_assets()

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.ref_a = self.root / "ref_a.wav"
        self.ref_b = self.root / "ref_b.wav"
        self.query = self.root / "query.wav"
        _write_wav(self.ref_a, 3.0, 440.0)
        _write_wav(self.ref_b, 4.0, 660.0)
        _write_wav(self.query, 9.0, 330.0)
        self.manifest = self._write_manifest()
        self.cache = self.root / "cache"
        self.loader_calls: list[dict] = []

    def tearDown(self):
        self._tmp.cleanup()

    def _write_manifest(self, *, name: str = "manifest.json", warning: str = "测试用临时参考集：不得用于阈值校准或验收。", duration_offset: float = 0.0) -> Path:
        entries = []
        for ref_id, path in (("R1", self.ref_a), ("R2", self.ref_b)):
            info = sf.info(str(path))
            entries.append({
                "id": ref_id,
                "file": path.name,
                "sha256": _sha(path),
                "bytes": path.stat().st_size,
                "duration_seconds": round(info.frames / info.samplerate + duration_offset, 6),
            })
        payload = {
            "schema_version": 1,
            "id": "fake-refs-v1",
            "status": "temporary",
            "is_official": False,
            "label": "fake temporary reference set (NOT official)",
            "warning": warning,
            "embedding_definition": "clip_embedding = L2_normalize(mean_i(L2_normalize(window_embedding_i)))",
            "preprocessing_contract": "beats-16khz-mono-3s-hop1.5-v1",
            "references": entries,
        }
        path = self.root / name
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return path

    def _counting_loader(self, extract_calls: list[dict]):
        def loader(assets, *, device, threads):
            self.loader_calls.append({"device": device, "threads": threads})
            return _FakeModel(extract_calls)
        return loader

    def _forbidden_loader(self, *args, **kwargs):
        self.loader_calls.append({"forbidden": True})
        raise AssertionError("model must not be loaded when all requested source+space entries hit a valid cache")

    def _run(self, *, loader, **overrides):
        values = {
            "inputs": (str(self.query),),
            "references_manifest": str(self.manifest),
            "spaces": ("base", "tuned"),
            "low_threshold": 0.0,
            "high_threshold": 1.0,
            "min_interval_ms": 3000,
            "max_interval_ms": 30000,
            "max_gap_ms": 0,
            "scores_cache_dir": str(self.cache),
            "device": "cpu",
            "batch_size": 8,
            "threads": None,
            "model_dir": None,
        }
        values.update(overrides)
        request = SegmentRequest(**values)
        with mock.patch("audio_dog.segment.load_and_verify_assets", return_value=self.assets):
            return run_segment(request, model_loader=loader)

    def _cache_payloads(self, cache_dir: Path | None = None):
        cache_dir = cache_dir or self.cache
        payloads = {}
        for path in sorted(cache_dir.glob("scores-v1-*.json")):
            payload = json.loads(path.read_text(encoding="utf-8"))
            payloads[payload["space"]] = payload
        return payloads

    def _entry(self, result: dict, space: str, source: str | None = None) -> dict:
        source = source or str(self.query)
        matches = [entry for entry in result["sources"] if entry["embedding_space"] == space and entry["source"] == source]
        self.assertEqual(len(matches), 1, f"expected exactly one entry for {space} / {source}")
        return matches[0]

    def _assert_no_gate_fields(self, result: dict) -> None:
        text = json.dumps(result, ensure_ascii=False)
        for key in FORBIDDEN_MODEL_KEYS:
            self.assertNotIn(key, text)
        self.assertTrue(result["model"]["embedding_only"])
        self.assertTrue(result["scoring"]["gates_or_4class_used"] is False)
        self.assertFalse(result["scoring"]["auto_publish"])
        self.assertFalse(result["segmentation"]["auto_publish"])

    def test_cold_run_then_threshold_change_reuses_cache_without_loading_model(self):
        extract_calls: list[dict] = []
        result = self._run(loader=self._counting_loader(extract_calls))
        self.assertTrue(result["ok"])
        self.assertEqual(result["errors"], [])
        self.assertTrue(result["model_loaded"])
        self.assertEqual(len(self.loader_calls), 1)
        self.assertEqual(result["summary"]["source_count"], 1)
        self.assertEqual(result["summary"]["entry_count"], 2)
        self.assertEqual(result["summary"]["cache_hits"], 0)
        self.assertEqual(result["summary"]["cache_misses"], 2)
        self.assertEqual(result["summary"]["cache_writes"], 2)
        self.assertEqual(result["cache"]["miss_reasons"], {"missing": 2})
        self.assertEqual(result["reference_embeddings"]["computed_spaces"], ["base", "tuned"])
        self.assertEqual(result["warnings"], ["测试用临时参考集：不得用于阈值校准或验收。"])
        self.assertEqual(result["reference_set"]["status"], "temporary")
        self.assertFalse(result["reference_set"]["is_official_reference_set"])
        self._assert_no_gate_fields(result)

        # 参考嵌入与查询前向均只调用 embedding-only；3 条参考 + 1 条查询各一次（两空间一次算完）
        self.assertEqual(len(extract_calls), 3)  # 2 refs + 1 query; both spaces in one forward each
        self.assertTrue(all(call["spaces"] == ("base", "tuned") for call in extract_calls))
        ref_calls = [call for call in extract_calls if call["sample_count"] in (48_000, 64_000)]
        query_calls = [call for call in extract_calls if call["sample_count"] == 144_000]
        self.assertEqual(len(ref_calls), 2)
        self.assertEqual(len(query_calls), 1)

        cache_payloads = self._cache_payloads()
        self.assertEqual(set(cache_payloads), {"base", "tuned"})
        for space, payload in cache_payloads.items():
            self.assertEqual(payload["space"], space)
            self.assertEqual(payload["sample_count_16k"], 144_000)
            self.assertEqual(payload["duration_ms"], 9000)
            self.assertEqual(payload["window_count"], 5)
            self.assertEqual(len(payload["windows"]), 5)
            self.assertEqual(payload["reference_fingerprint"]["id"], "fake-refs-v1")
            self.assertIn("model_fingerprint", payload)
            self.assertIn("source", payload)
            self.assertIn("mtime_ns", payload["source"])
            self.assertIn("size_bytes", payload["source"])
            self.assertIn("raw_cosine", payload["windows"][0])
            self.assertIn("score", payload["windows"][0])
            self.assertEqual(payload["embedding_id"], result["model"]["embedding_spaces"][space]["id"])
        self.assertNotEqual(cache_payloads["base"]["cache_key"], cache_payloads["tuned"]["cache_key"])

        for space in ("base", "tuned"):
            entry = self._entry(result, space)
            self.assertFalse(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "missing")
            self.assertEqual(entry["space"], space)
            self.assertEqual(entry["window_count"], 5)
            self.assertEqual(entry["duration_ms"], 9000)
            self.assertEqual(entry["candidate_count"], 1)
            candidate = entry["candidates"][0]
            self.assertEqual(candidate["source"], str(self.query))
            self.assertEqual(candidate["embedding_space"], space)
            self.assertEqual((candidate["start_ms"], candidate["end_ms"]), (0, 9000))
            self.assertEqual(candidate["window_count"], 5)
            windows = cache_payloads[space]["windows"]
            expected_score = sum(window["score"] for window in windows) / len(windows)
            self.assertAlmostEqual(candidate["score"], round(expected_score, 8), places=8)
            self.assertIn(candidate["band"], {"mid", "high"})
            self.assertIn("raw_cosine", cache_payloads[space]["windows"][0])
            self.assertNotIn("raw_cosine", candidate)
            self.assertNotIn("raw_score", candidate)
            self.assertIn("decode_seconds", entry["timings"])
            self.assertIn("total_forward_seconds", entry["timings"])
            self.assertIn("reference_scoring_seconds", entry["timings"])
            self.assertIn("cache_write_seconds", entry["timings"])
            self.assertTrue(entry["cache_file"].endswith(".json"))
        base_entry = self._entry(result, "base")
        tuned_entry = self._entry(result, "tuned")
        self.assertNotEqual(
            [w["raw_cosine"] for w in cache_payloads["base"]["windows"]],
            [w["raw_cosine"] for w in cache_payloads["tuned"]["windows"]],
        )
        self.assertNotEqual(base_entry["embedding_id"], tuned_entry["embedding_id"])

        cache_files_before = {path.name: path.read_bytes() for path in self.cache.glob("scores-v1-*.json")}
        self.assertEqual(len(cache_files_before), 2)

        # 只改阈值/切分参数：应完全复用缓存、不加载模型、不产生 decode/forward 耗时；候选按新 max 切开
        self.loader_calls.clear()
        warm_extract_calls: list[dict] = []
        warm = self._run(
            loader=self._forbidden_loader,
            low_threshold=0.0,
            high_threshold=0.2,
            min_interval_ms=3000,
            max_interval_ms=6000,
            max_gap_ms=0,
        )
        self.assertEqual(self.loader_calls, [])
        self.assertTrue(warm["ok"])
        self.assertFalse(warm["model_loaded"])
        self.assertFalse(warm["model"]["loaded"])
        self.assertEqual(warm["model_load_seconds"], 0.0)
        self.assertEqual(warm["summary"]["cache_hits"], 2)
        self.assertEqual(warm["summary"]["cache_misses"], 0)
        self.assertEqual(warm["summary"]["cache_writes"], 0)
        self.assertEqual(warm["cache"]["miss_reasons"], {})
        self.assertEqual(warm["reference_embeddings"]["computed_spaces"], [])
        self.assertEqual(warm["reference_embeddings"]["total_seconds"], 0.0)
        self.assertEqual(warm["warnings"], ["测试用临时参考集：不得用于阈值校准或验收。"])
        self._assert_no_gate_fields(warm)
        for space in ("base", "tuned"):
            entry = self._entry(warm, space)
            self.assertTrue(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "ok")
            self.assertEqual(set(entry["timings"]), {"cache_lookup_seconds", "segmentation_seconds", "total_source_seconds"})
            self.assertEqual(entry["window_count"], 5)
            self.assertEqual(entry["candidate_count"], 2)
            windows = cache_payloads[space]["windows"]
            previous_end = 0
            for candidate in entry["candidates"]:
                self.assertGreaterEqual(candidate["end_ms"] - candidate["start_ms"], 3000)
                self.assertLessEqual(candidate["end_ms"] - candidate["start_ms"], 6000)
                self.assertGreaterEqual(candidate["start_ms"], previous_end)
                previous_end = candidate["end_ms"]
                selected = windows[candidate["window_index_start"] : candidate["window_index_end"] + 1]
                self.assertEqual(len(selected), candidate["window_count"])
                expected_score = sum(window["score"] for window in selected) / len(selected)
                self.assertAlmostEqual(candidate["score"], round(expected_score, 8), places=8)
            candidates = entry["candidates"]
            self.assertEqual(len(candidates), 2)
            self.assertEqual(candidates[0]["start_ms"], 0)
            self.assertEqual(candidates[-1]["end_ms"], 9000)
            self.assertEqual(candidates[0]["end_ms"], candidates[1]["start_ms"])
            self.assertIn(candidates[0]["band"], {"mid", "high"})
        self.assertEqual(warm_extract_calls, [])
        cache_files_after = {path.name: path.read_bytes() for path in self.cache.glob("scores-v1-*.json")}
        self.assertEqual(cache_files_before, cache_files_after)

    def test_source_change_invalidates_and_overwrites_cache(self):
        first = self._run(loader=self._counting_loader([]))
        self.assertTrue(first["ok"])
        self.assertTrue(first["model_loaded"])
        cache_files = sorted(path.name for path in self.cache.glob("scores-v1-*.json"))
        self.assertEqual(len(cache_files), 2)

        # 同路径文件内容/大小/mtime 变化 -> source_changed；同一缓存路径被重算覆盖
        _write_wav(self.query, 10.5, 330.0)
        extract_calls: list[dict] = []
        second = self._run(loader=self._counting_loader(extract_calls))
        self.assertTrue(second["ok"])
        self.assertTrue(second["model_loaded"])
        self.assertEqual(second["summary"]["cache_hits"], 0)
        self.assertEqual(second["summary"]["cache_misses"], 2)
        self.assertEqual(second["summary"]["cache_writes"], 2)
        self.assertEqual(second["cache"]["miss_reasons"], {"source_changed": 2})
        self.assertEqual(len(extract_calls), 3)
        for space in ("base", "tuned"):
            entry = self._entry(second, space)
            self.assertFalse(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "source_changed")
            self.assertEqual(entry["window_count"], 6)
            self.assertEqual(entry["duration_ms"], 10500)
            self.assertEqual(entry["candidate_count"], 1)
            self.assertEqual((entry["candidates"][0]["start_ms"], entry["candidates"][0]["end_ms"]), (0, 10500))
        self.assertEqual(sorted(path.name for path in self.cache.glob("scores-v1-*.json")), cache_files)
        payloads = self._cache_payloads()
        self.assertEqual({payload["window_count"] for payload in payloads.values()}, {6})
        self.assertEqual({payload["sample_count_16k"] for payload in payloads.values()}, {168_000})

    def test_reference_manifest_change_invalidates_cache(self):
        first = self._run(loader=self._counting_loader([]))
        self.assertTrue(first["ok"])
        self.assertEqual(first["cache"]["miss_reasons"], {"missing": 2})
        first_manifest_sha = first["reference_set"]["manifest_sha256"]
        first_cache_files = sorted(path.name for path in self.cache.glob("scores-v1-*.json"))

        changed_warning = "参考集已改版（测试）：不得用于阈值校准或验收。"
        self.manifest = self._write_manifest(name="manifest_v2.json", warning=changed_warning, duration_offset=0.001)
        extract_calls: list[dict] = []
        second = self._run(loader=self._counting_loader(extract_calls))
        self.assertTrue(second["ok"])
        self.assertTrue(second["model_loaded"])
        self.assertEqual(second["summary"]["cache_hits"], 0)
        self.assertEqual(second["summary"]["cache_misses"], 2)
        self.assertEqual(second["cache"]["miss_reasons"], {"missing": 2})
        self.assertEqual(second["cache"]["writes"], 2)
        self.assertNotEqual(second["reference_set"]["manifest_sha256"], first_manifest_sha)
        self.assertEqual(second["warnings"], [changed_warning])
        self.assertEqual(len(extract_calls), 3)
        new_cache_files = sorted(path.name for path in self.cache.glob("scores-v1-*.json"))
        self.assertEqual(len(new_cache_files), 4)  # 新旧 manifest 各一套缓存（key 不同）
        self.assertTrue(set(first_cache_files).issubset(set(new_cache_files)))
        self.assertEqual(second["reference_set"]["count"], 2)

    def test_per_space_partial_cache_reuse_and_no_cross_space_mixing(self):
        extract_calls: list[dict] = []
        base_only = self._run(loader=self._counting_loader(extract_calls), spaces="base")
        self.assertTrue(base_only["ok"])
        self.assertTrue(base_only["model_loaded"])
        self.assertEqual(base_only["summary"]["entry_count"], 1)
        self.assertEqual([entry["embedding_space"] for entry in base_only["sources"]], ["base"])
        self.assertEqual(base_only["summary"]["cache_writes"], 1)
        self.assertEqual(base_only["cache"]["miss_reasons"], {"missing": 1})
        self.assertEqual(base_only["reference_embeddings"]["computed_spaces"], ["base"])
        self.assertTrue(all(call["spaces"] == ("base",) for call in extract_calls))
        self.assertEqual(len(extract_calls), 3)  # 2 refs + 1 query; base only
        self.assertEqual(sorted(path.name for path in self.cache.glob("scores-v1-*.json")), [path.name for path in self.cache.glob("scores-v1-base-*.json")])
        base_payload = self._cache_payloads()["base"]
        base_scores = [window["score"] for window in base_payload["windows"]]

        # 再次请求 base,tuned：base 命中缓存；只对 tuned 加载模型并只算 tuned 参考/查询嵌入
        self.loader_calls.clear()
        extract_calls = []
        both = self._run(loader=self._counting_loader(extract_calls), spaces=("base", "tuned"))
        self.assertTrue(both["ok"])
        self.assertTrue(both["model_loaded"])
        self.assertEqual(len(self.loader_calls), 1)
        self.assertEqual(both["summary"]["cache_hits"], 1)
        self.assertEqual(both["summary"]["cache_misses"], 1)
        self.assertEqual(both["summary"]["cache_writes"], 1)
        self.assertEqual(both["cache"]["miss_reasons"], {"missing": 1})
        self.assertEqual(both["reference_embeddings"]["computed_spaces"], ["tuned"])
        self.assertEqual([entry["embedding_space"] for entry in both["sources"]], ["base", "tuned"])
        self.assertTrue(all(call["spaces"] == ("tuned",) for call in extract_calls))
        base_entry, tuned_entry = both["sources"]
        self.assertTrue(base_entry["cache_hit"])
        self.assertEqual(base_entry["cache_lookup_reason"], "ok")
        self.assertEqual(base_entry["timings"].keys(), {"cache_lookup_seconds", "segmentation_seconds", "total_source_seconds"})
        self.assertEqual([w["score"] for w in base_payload["windows"]], base_scores)
        self.assertFalse(tuned_entry["cache_hit"])
        self.assertEqual(tuned_entry["cache_lookup_reason"], "missing")
        self.assertIn("decode_seconds", tuned_entry["timings"])
        self.assertEqual(tuned_entry["window_count"], 5)
        payloads = self._cache_payloads()
        self.assertEqual(set(payloads), {"base", "tuned"})
        self.assertNotEqual(payloads["base"]["cache_key"], payloads["tuned"]["cache_key"])
        self.assertNotEqual(payloads["base"]["embedding_id"], payloads["tuned"]["embedding_id"])
        self.assertNotEqual(
            [w["raw_cosine"] for w in payloads["base"]["windows"]],
            [w["raw_cosine"] for w in payloads["tuned"]["windows"]],
        )

    def test_partial_failures_errors_and_csv_not_read(self):
        inbox = self.root / "inbox"
        inbox.mkdir()
        good2 = inbox / "good2.wav"
        _write_wav(good2, 6.0, 550.0)
        (inbox / "notes.csv").write_text("x,y\n1,2\n", encoding="utf-8")
        bad = self.root / "bad.wav"
        bad.write_bytes(b"this is not an audio file")
        explicit_csv = self.root / "explicit.csv"
        explicit_csv.write_text("a,b\n", encoding="utf-8")
        missing = self.root / "missing.mp4"

        result = self._run(
            loader=self._counting_loader([]),
            inputs=(str(self.query), str(bad), str(missing), str(explicit_csv), str(inbox)),
            scores_cache_dir=None,
        )
        self.assertFalse(result["ok"])
        codes = [error["code"] for error in result["errors"]]
        self.assertEqual(codes, ["INPUT_NOT_FOUND", "UNSUPPORTED_INPUT", "DECODE_FAILED"])
        self.assertEqual(result["errors"][0]["source"], str(missing))
        self.assertEqual(result["errors"][1]["source"], str(explicit_csv))
        self.assertEqual(result["errors"][2]["source"], str(bad))
        self.assertTrue(all("space" in error and error["space"] is None for error in result["errors"]))
        self.assertEqual(result["summary"]["input_count"], 5)
        self.assertEqual(result["summary"]["source_count"], 3)  # query / bad / good2；bad 解码失败故无条目
        self.assertEqual(result["summary"]["entry_count"], 4)
        self.assertEqual(result["summary"]["error_count"], 3)
        self.assertTrue(result["model_loaded"])
        self.assertEqual(result["cache"]["enabled"], False)
        self.assertEqual(result["cache"]["hits"], 0)
        self.assertEqual(result["cache"]["misses"], 0)
        self.assertEqual(result["cache"]["writes"], 0)
        self.assertEqual(result["cache"]["miss_reasons"], {})
        self.assertFalse(self.cache.exists())
        sources = {entry["source"] for entry in result["sources"]}
        self.assertEqual(sources, {str(self.query), str(good2)})
        self.assertNotIn(str(explicit_csv), sources)
        self.assertNotIn(str(inbox / "notes.csv"), sources)
        for entry in result["sources"]:
            self.assertFalse(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "cache_disabled")
            self.assertIsNone(entry["cache_file"])
            self.assertEqual(entry["embedding_space"], entry["space"])
            self.assertIn(entry["embedding_space"], {"base", "tuned"})
            self.assertEqual(entry["candidate_count"], len(entry["candidates"]))
            self.assertTrue(all(candidate["source"] == entry["source"] for candidate in entry["candidates"]))
            self.assertIn("decode_seconds", entry["timings"])
        good2_entries = [entry for entry in result["sources"] if entry["source"] == str(good2)]
        self.assertEqual(len(good2_entries), 2)
        self.assertEqual({entry["window_count"] for entry in good2_entries}, {3})
        self._assert_no_gate_fields(result)

    def test_overlap_and_temporary_warnings(self):
        result = self._run(loader=self._counting_loader([]), inputs=(str(self.query), str(self.ref_a)), scores_cache_dir=None)
        self.assertTrue(result["ok"])
        self.assertEqual(len(result["warnings"]), 2)
        self.assertEqual(result["warnings"][0], "测试用临时参考集：不得用于阈值校准或验收。")
        self.assertIn("reference file(s) also appear in segment inputs", result["warnings"][1])
        self.assertEqual(result["summary"]["source_count"], 2)

    def test_model_load_and_reference_embedding_failures_are_fatal_value_errors(self):
        def broken_loader(assets, *, device, threads):
            raise RuntimeError("simulated model load failure")

        with self.assertRaises(ValueError) as ctx:
            self._run(loader=broken_loader, scores_cache_dir=None)
        self.assertIn("failed to load embedding model", str(ctx.exception))
        self.assertIn("simulated model load failure", str(ctx.exception))

        class _FailingReferenceModel:
            def extract_embeddings_only(self, waveform, *, batch_size=8, spaces=("base", "tuned")):
                if len(waveform) in (48_000, 64_000):
                    raise RuntimeError("simulated reference forward failure")
                return _FakeModel([]).extract_embeddings_only(waveform, batch_size=batch_size, spaces=spaces)

        def failing_reference_loader(assets, *, device, threads):
            return _FailingReferenceModel()

        with self.assertRaises(ValueError) as ctx:
            self._run(loader=failing_reference_loader, scores_cache_dir=None)
        self.assertIn("failed to compute reference embeddings", str(ctx.exception))
        self.assertIn("simulated reference forward failure", str(ctx.exception))

    def test_all_inputs_missing_returns_error_list_without_model(self):
        result = self._run(loader=self._forbidden_loader, inputs=(str(self.root / "nope.wav"), str(self.root / "nope.mp4")), scores_cache_dir=None)
        self.assertFalse(result["ok"])
        self.assertEqual(result["sources"], [])
        self.assertEqual([error["code"] for error in result["errors"]], ["INPUT_NOT_FOUND", "INPUT_NOT_FOUND"])
        self.assertFalse(result["model_loaded"])
        self.assertFalse(result["model"]["loaded"])
        self.assertEqual(result["summary"]["source_count"], 0)
        self.assertEqual(result["summary"]["entry_count"], 0)
        self.assertEqual(result["reference_set"]["count"], 2)
        self.assertEqual(self.loader_calls, [])


if __name__ == "__main__":
    unittest.main()

