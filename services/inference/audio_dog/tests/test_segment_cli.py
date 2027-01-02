"""segment CLI 端到端测试（音频候选切分）。

模块名：audio_dog.tests.test_segment_cli
职责：通过 python -m audio_dog segment 子进程验证公开 CLI 契约：参数、输入（文件/缺失/CSV 错误）、
      JSON 顶层与 sources/candidates/errors 字段、embedding-only 模型元数据、临时参考告警、
      缓存文件写入、修改阈值后的缓存命中（不加载模型）与 base-only 选择、源文件变化后的缓存失效重算。
边界：只用临时目录合成 WAV 与临时 manifest；不使用真实视频/真实参考音频；不写仓库缓存目录/数据库；
      模型资产缺失时跳过模型相关用例。
关联：audio_dog.cli、audio_dog.segment；model_data/audio_references/temporary-cc0-3-v1.json
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
import soundfile as sf


REPO_ROOT = Path(__file__).resolve().parents[4]
ASSETS_PRESENT = (REPO_ROOT / "model_data" / "audio_model" / "model_asset_manifest.json").is_file()
REFERENCE_EMBEDDING_DEFINITION = "clip_embedding = L2_normalize(mean_i(L2_normalize(window_embedding_i)))"
FORBIDDEN_MODEL_KEYS = ("animal_gate", "species_gate", "dog_4class", "animal_probs", "species_probs", "dog_probs", "gates_seconds", "dog_head_seconds", "deployment_thresholds")
TEMPORARY_WARNING = "临时参考集（测试合成 WAV）：仅用于流水线验证，不得用于阈值校准或验收。"


def _sine(seconds: float, frequency: float = 440.0, amplitude: float = 0.25) -> np.ndarray:
    t = np.arange(int(round(seconds * 16_000)), dtype=np.float32) / 16_000
    return (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


def _write_wav(path: Path, seconds: float, frequency: float) -> None:
    sf.write(str(path), _sine(seconds, frequency), 16_000, subtype="FLOAT")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _run_cli(args: list[str], *, timeout: int = 300) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    pythonpath = str(REPO_ROOT / "services" / "inference")
    existing = env.get("PYTHONPATH")
    env["PYTHONPATH"] = pythonpath + (os.pathsep + existing if existing else "")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return subprocess.run(
        [sys.executable, "-m", "audio_dog", "segment", *args],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


@unittest.skipUnless(ASSETS_PRESENT, "model assets are not present in model_data/audio_model")
class SegmentCliEndToEndTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls._tmp.name)
        cls.ref_a = cls.root / "ref_a.wav"
        cls.ref_b = cls.root / "ref_b.wav"
        cls.query = cls.root / "query.wav"
        _write_wav(cls.ref_a, 3.0, 440.0)
        _write_wav(cls.ref_b, 4.0, 660.0)
        _write_wav(cls.query, 9.0, 330.0)
        entries = []
        for ref_id, path in (("R1", cls.ref_a), ("R2", cls.ref_b)):
            info = sf.info(str(path))
            entries.append({
                "id": ref_id,
                "file": path.name,
                "sha256": _sha(path),
                "bytes": path.stat().st_size,
                "duration_seconds": round(info.frames / info.samplerate, 6),
                "license": "CC0-1.0",
                "author": "synthetic test",
            })
        cls.manifest = cls.root / "manifest.json"
        cls.manifest.write_text(
            json.dumps({
                "schema_version": 1,
                "id": "synthetic-temp-2-v1",
                "status": "temporary",
                "is_official": False,
                "label": "synthetic temporary reference set (NOT official)",
                "warning": TEMPORARY_WARNING,
                "embedding_definition": REFERENCE_EMBEDDING_DEFINITION,
                "preprocessing_contract": "beats-16khz-mono-3s-hop1.5-v1",
                "references": entries,
            }, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        cls.cache = cls.root / "cache"

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def _assert_ok(self, result: subprocess.CompletedProcess, context: str) -> None:
        self.assertEqual(result.returncode, 0, f"{context} failed\nSTDOUT:\n{result.stdout[-2000:]}\nSTDERR:\n{result.stderr[-3000:]}")

    def _base_args(self, out: Path, *, spaces: str = "base,tuned", low: float = 0.0, high: float = 1.0, min_ms: int = 3000, max_ms: int = 30000, extra_inputs: tuple[str, ...] = ()) -> list[str]:
        return [
            str(self.query),
            *extra_inputs,
            "--spaces", spaces,
            "--low-threshold", str(low),
            "--high-threshold", str(high),
            "--min-interval-ms", str(min_ms),
            "--max-interval-ms", str(max_ms),
            "--max-gap-ms", "0",
            "--references-manifest", str(self.manifest),
            "--scores-cache-dir", str(self.cache),
            "--device", "cpu",
            "--batch-size", "8",
            "--out", str(out),
        ]

    def test_cold_warm_base_only_and_source_invalidation(self):
        # --- 1) 冷启动：真实模型加载 + embedding-only 前向；同时验证部分输入错误不中断 ---
        out1 = self.root / "out_cold.json"
        missing = self.root / "missing.mp4"
        explicit_csv = self.root / "explicit.csv"
        explicit_csv.write_text("a,b\n1,2\n", encoding="utf-8")
        result = _run_cli(self._base_args(out1, extra_inputs=(str(missing), str(explicit_csv))))
        self._assert_ok(result, "cold segment run")
        self.assertTrue(out1.is_file())
        payload = json.loads(out1.read_text(encoding="utf-8"))
        self.assertEqual(payload["schema"], "audio_dog.segment.v1")
        self.assertEqual(payload["schema_version"], 1)
        self.assertEqual(payload["command"], "segment")
        self.assertEqual(payload["tool"]["name"], "audio_dog")
        self.assertEqual(payload["tool"]["task"], "audio-segment-candidates")
        self.assertFalse(payload["ok"])
        self.assertEqual([error["code"] for error in payload["errors"]], ["INPUT_NOT_FOUND", "UNSUPPORTED_INPUT"])
        self.assertEqual(payload["errors"][0]["source"], str(missing))
        self.assertEqual(payload["errors"][1]["source"], str(explicit_csv))
        self.assertTrue(all(error["space"] is None for error in payload["errors"]))
        self.assertEqual(payload["summary"]["input_count"], 3)
        self.assertEqual(payload["summary"]["source_count"], 1)
        self.assertEqual(payload["summary"]["entry_count"], 2)
        self.assertEqual(payload["summary"]["error_count"], 2)
        self.assertTrue(payload["model_loaded"])
        self.assertTrue(payload["model"]["loaded"])
        self.assertTrue(payload["model"]["embedding_only"])
        self.assertFalse(payload["parameters"]["auto_publish"])
        self.assertFalse(payload["parameters"]["formal_thresholds"])
        self.assertEqual(payload["parameters"]["spaces"], ["base", "tuned"])
        self.assertEqual(Path(payload["parameters"]["references_manifest"]).resolve(), self.manifest.resolve())
        self.assertFalse(payload["reference_set"]["is_official_reference_set"])
        self.assertEqual(payload["reference_set"]["id"], "synthetic-temp-2-v1")
        self.assertEqual(payload["reference_set"]["status"], "temporary")
        self.assertEqual(payload["reference_set"]["count"], 2)
        self.assertEqual(payload["warnings"], [TEMPORARY_WARNING])
        self.assertEqual(payload["reference_embeddings"]["computed_spaces"], ["base", "tuned"])
        self.assertEqual(payload["cache"]["hits"], 0)
        self.assertEqual(payload["cache"]["misses"], 2)
        self.assertEqual(payload["cache"]["writes"], 2)
        self.assertEqual(payload["cache"]["miss_reasons"], {"missing": 2})
        self.assertEqual(Path(payload["cache"]["dir"]).resolve(), self.cache.resolve())
        text = json.dumps(payload, ensure_ascii=False)
        for key in FORBIDDEN_MODEL_KEYS:
            self.assertNotIn(key, text)
        self.assertIn("embedding_only", payload["model"])
        self.assertTrue(payload["model"]["embedding_only"])
        self.assertFalse(payload["scoring"]["gates_or_4class_used"])
        self.assertEqual(payload["scoring"]["reference_aggregation"], "mean")
        self.assertIn("candidate", payload["segmentation"]["candidate_score_rule"].lower())

        cache_files = sorted(self.cache.glob("scores-v1-*.json"))
        self.assertEqual(len(cache_files), 2)
        cache_payloads = {}
        cache_file_by_space = {}
        for cache_file in cache_files:
            cache_payload = json.loads(cache_file.read_text(encoding="utf-8"))
            cache_payloads[cache_payload["space"]] = cache_payload
            cache_file_by_space[cache_payload["space"]] = str(cache_file.resolve())
        self.assertEqual(set(cache_payloads), {"base", "tuned"})
        for space, cp in cache_payloads.items():
            self.assertEqual(cp["sample_count_16k"], 144_000)
            self.assertEqual(cp["window_count"], 5)
            self.assertEqual(cp["source"]["size_bytes"], self.query.stat().st_size)
            self.assertEqual(cp["source"]["mtime_ns"], self.query.stat().st_mtime_ns)
            self.assertEqual(cp["reference_fingerprint"]["id"], "synthetic-temp-2-v1")
            self.assertIn("model_fingerprint", cp)
            self.assertIn("windows", cp)
            self.assertEqual(len(cp["windows"]), 5)
            for window in cp["windows"]:
                self.assertIn("raw_cosine", window)
                self.assertIn("score", window)
                self.assertAlmostEqual(window["score"], (window["raw_cosine"] + 1.0) / 2.0, places=9)
            for forbidden in ("low_threshold", "high_threshold", "min_interval_ms", "max_interval_ms", "max_gap_ms", "candidates"):
                self.assertNotIn(forbidden, cp)

        self.assertEqual([entry["embedding_space"] for entry in payload["sources"]], ["base", "tuned"])
        for entry in payload["sources"]:
            self.assertEqual(entry["source"], str(self.query))
            self.assertEqual(entry["space"], entry["embedding_space"])
            self.assertFalse(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "missing")
            self.assertEqual(entry["window_count"], 5)
            self.assertEqual(entry["duration_ms"], 9000)
            self.assertEqual(entry["candidate_count"], 1)
            candidate = entry["candidates"][0]
            self.assertEqual(candidate["source"], str(self.query))
            self.assertEqual(candidate["embedding_space"], entry["embedding_space"])
            self.assertEqual((candidate["start_ms"], candidate["end_ms"]), (0, 9000))
            self.assertEqual(candidate["window_count"], 5)
            self.assertTrue(0.0 <= candidate["score"] <= 1.0)
            expected_score = sum(window["score"] for window in cache_payloads[entry["embedding_space"]]["windows"]) / 5.0
            self.assertAlmostEqual(candidate["score"], round(expected_score, 8), places=8)
            self.assertNotIn("raw_cosine", candidate)
            self.assertIn("decode_seconds", entry["timings"])
            self.assertIn("total_forward_seconds", entry["timings"])
            self.assertIn("reference_scoring_seconds", entry["timings"])
            self.assertIn("segmentation_seconds", entry["timings"])
            self.assertEqual(entry["cache_file"], cache_file_by_space[entry["embedding_space"]])

        cache_before = {path.name: path.read_bytes() for path in cache_files}

        # --- 2) 只改阈值与切分参数：命中缓存、不加载模型、不重新计算；候选按 max=6000 切开 ---
        out2 = self.root / "out_warm.json"
        result = _run_cli(self._base_args(out2, low=0.0, high=0.2, min_ms=3000, max_ms=6000))
        self._assert_ok(result, "warm segment run")
        warm = json.loads(out2.read_text(encoding="utf-8"))
        self.assertTrue(warm["ok"])
        self.assertFalse(warm["model_loaded"])
        self.assertFalse(warm["model"]["loaded"])
        self.assertEqual(warm["model_load_seconds"], 0.0)
        self.assertEqual(warm["cache"]["hits"], 2)
        self.assertEqual(warm["cache"]["misses"], 0)
        self.assertEqual(warm["cache"]["writes"], 0)
        self.assertEqual(warm["cache"]["miss_reasons"], {})
        self.assertEqual(warm["reference_embeddings"]["computed_spaces"], [])
        self.assertEqual(warm["reference_embeddings"]["total_seconds"], 0.0)
        self.assertEqual(warm["warnings"], [TEMPORARY_WARNING])
        self.assertEqual([entry["embedding_space"] for entry in warm["sources"]], ["base", "tuned"])
        for entry in warm["sources"]:
            self.assertTrue(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "ok")
            self.assertEqual(set(entry["timings"]), {"cache_lookup_seconds", "segmentation_seconds", "total_source_seconds"})
            self.assertNotIn("decode_seconds", entry["timings"])
            self.assertNotIn("total_forward_seconds", entry["timings"])
            self.assertEqual(entry["window_count"], 5)
            self.assertEqual(entry["candidate_count"], 2)
            self.assertEqual(entry["candidates"][0]["start_ms"], 0)
            self.assertEqual(entry["candidates"][-1]["end_ms"], 9000)
            self.assertEqual(entry["candidates"][0]["end_ms"], entry["candidates"][1]["start_ms"])
            windows = cache_payloads[entry["embedding_space"]]["windows"]
            for candidate in entry["candidates"]:
                self.assertGreaterEqual(candidate["end_ms"] - candidate["start_ms"], 3000)
                self.assertLessEqual(candidate["end_ms"] - candidate["start_ms"], 6000)
                selected = windows[candidate["window_index_start"] : candidate["window_index_end"] + 1]
                self.assertEqual(len(selected), candidate["window_count"])
                expected_score = sum(window["score"] for window in selected) / len(selected)
                self.assertAlmostEqual(candidate["score"], round(expected_score, 8), places=8)
        self.assertEqual(cache_before, {path.name: path.read_bytes() for path in self.cache.glob("scores-v1-*.json")})

        # --- 3) 只请求 base：base 缓存命中，tuned 不参与输出、不加载模型 ---
        out3 = self.root / "out_base.json"
        result = _run_cli(self._base_args(out3, spaces="base", low=0.0, high=1.0, min_ms=3000, max_ms=30000))
        self._assert_ok(result, "base-only segment run")
        base_only = json.loads(out3.read_text(encoding="utf-8"))
        self.assertTrue(base_only["ok"])
        self.assertFalse(base_only["model_loaded"])
        self.assertEqual(base_only["cache"]["hits"], 1)
        self.assertEqual(base_only["cache"]["misses"], 0)
        self.assertEqual(len(base_only["sources"]), 1)
        self.assertEqual(base_only["sources"][0]["embedding_space"], "base")
        self.assertEqual(base_only["sources"][0]["candidate_count"], 1)
        self.assertEqual((base_only["sources"][0]["candidates"][0]["start_ms"], base_only["sources"][0]["candidates"][0]["end_ms"]), (0, 9000))

        # --- 4) 源文件变化（同路径、新时长）：缓存失效、重新加载模型并覆盖缓存 ---
        _write_wav(self.query, 10.5, 330.0)
        out4 = self.root / "out_invalidated.json"
        result = _run_cli(self._base_args(out4, low=0.0, high=1.0, min_ms=3000, max_ms=30000))
        self._assert_ok(result, "invalidated segment run")
        invalidated = json.loads(out4.read_text(encoding="utf-8"))
        self.assertTrue(invalidated["ok"])
        self.assertTrue(invalidated["model_loaded"])
        self.assertEqual(invalidated["cache"]["hits"], 0)
        self.assertEqual(invalidated["cache"]["misses"], 2)
        self.assertEqual(invalidated["cache"]["miss_reasons"], {"source_changed": 2})
        self.assertEqual(invalidated["cache"]["writes"], 2)
        self.assertEqual(len(list(self.cache.glob("scores-v1-*.json"))), 2)
        for entry in invalidated["sources"]:
            self.assertFalse(entry["cache_hit"])
            self.assertEqual(entry["cache_lookup_reason"], "source_changed")
            self.assertEqual(entry["window_count"], 6)
            self.assertEqual(entry["duration_ms"], 10500)
            self.assertEqual(entry["candidate_count"], 1)
            self.assertEqual((entry["candidates"][0]["start_ms"], entry["candidates"][0]["end_ms"]), (0, 10500))
        payloads_after = {json.loads(path.read_text(encoding="utf-8"))["space"]: json.loads(path.read_text(encoding="utf-8")) for path in self.cache.glob("scores-v1-*.json")}
        self.assertEqual({cp["window_count"] for cp in payloads_after.values()}, {6})
        self.assertEqual({cp["sample_count_16k"] for cp in payloads_after.values()}, {168_000})


@unittest.skipUnless(ASSETS_PRESENT, "model assets are not present in model_data/audio_model")
class SegmentCliErrorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls._tmp.name)
        cls.query = cls.root / "query.wav"
        cls.ref = cls.root / "ref.wav"
        _write_wav(cls.query, 4.0, 330.0)
        _write_wav(cls.ref, 3.0, 440.0)
        info = sf.info(str(cls.ref))
        cls.manifest = cls.root / "manifest.json"
        cls.manifest.write_text(
            json.dumps({
                "schema_version": 1,
                "id": "error-test-v1",
                "status": "temporary",
                "is_official": False,
                "warning": "临时参考集（测试）：不得用于阈值校准。",
                "references": [{"id": "R1", "file": cls.ref.name, "sha256": _sha(cls.ref), "bytes": cls.ref.stat().st_size, "duration_seconds": round(info.frames / info.samplerate, 6)}],
            }),
            encoding="utf-8",
        )

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def _args(self, *extra: str) -> list[str]:
        return [str(self.query), "--references-manifest", str(self.manifest), "--out", str(self.root / "unused.json"), *extra]

    def _assert_config_error(self, result: subprocess.CompletedProcess, needle: str) -> None:
        self.assertEqual(result.returncode, 2, f"expected exit 2\nSTDOUT:\n{result.stdout[-1000:]}\nSTDERR:\n{result.stderr[-2000:]}")
        self.assertIn("audio_dog: error:", result.stderr)
        self.assertIn(needle, result.stderr)
        self.assertFalse((self.root / "unused.json").exists())

    def test_invalid_thresholds_and_intervals_return_exit_2(self):
        self._assert_config_error(_run_cli(self._args("--low-threshold", "0.8", "--high-threshold", "0.7"), timeout=60), "thresholds must satisfy")
        self._assert_config_error(_run_cli(self._args("--low-threshold", "-0.1"), timeout=60), "thresholds must satisfy")
        self._assert_config_error(_run_cli(self._args("--min-interval-ms", "4000", "--max-interval-ms", "3000"), timeout=60), "min_interval_ms")
        self._assert_config_error(_run_cli(self._args("--max-interval-ms", "2000"), timeout=60), "max_interval_ms")
        self._assert_config_error(_run_cli(self._args("--max-gap-ms", "-1"), timeout=60), "max_gap_ms")

    def test_invalid_spaces_and_batch_size_return_exit_2(self):
        self._assert_config_error(_run_cli(self._args("--spaces", "base,bogus"), timeout=60), "unknown embedding space")
        self._assert_config_error(_run_cli(self._args("--spaces", "base,base"), timeout=60), "duplicate embedding space")
        self._assert_config_error(_run_cli(self._args("--batch-size", "0"), timeout=60), "batch-size")
        self._assert_config_error(_run_cli(self._args("--threads", "0"), timeout=60), "threads")

    def test_missing_and_tampered_manifest_return_exit_2(self):
        missing_manifest = self.root / "missing-manifest.json"
        result = _run_cli([str(self.query), "--references-manifest", str(missing_manifest), "--out", str(self.root / "unused.json")], timeout=60)
        self._assert_config_error(result, "reference manifest does not exist")

        tampered = self.root / "tampered-manifest.json"
        payload = json.loads(self.manifest.read_text(encoding="utf-8"))
        payload["references"][0]["sha256"] = "0" * 64
        tampered.write_text(json.dumps(payload), encoding="utf-8")
        result = _run_cli([str(self.query), "--references-manifest", str(tampered), "--out", str(self.root / "unused.json")], timeout=60)
        self._assert_config_error(result, "SHA-256 mismatch")

    def test_cuda_unavailable_returns_clear_error(self):
        try:
            import torch
        except ImportError:
            cuda_available = False
        else:
            cuda_available = bool(torch.cuda.is_available())
        if cuda_available:
            self.skipTest("CUDA is available in this environment; skip unavailable-device error assertion")
        cache = self.root / "cuda-cache"
        result = _run_cli([
            str(self.query),
            "--references-manifest", str(self.manifest),
            "--scores-cache-dir", str(cache),
            "--device", "cuda",
            "--out", str(self.root / "unused.json"),
        ], timeout=120)
        self._assert_config_error(result, "CUDA was requested")
        self.assertFalse(cache.exists())

    def test_missing_input_only_emits_json_errors_without_model(self):
        missing = self.root / "missing.wav"
        result = _run_cli([
            str(missing),
            "--references-manifest", str(self.manifest),
            "--scores-cache-dir", str(self.root / "missing-cache"),
            "--device", "cpu",
        ], timeout=120)
        self.assertEqual(result.returncode, 0, f"STDERR:\n{result.stderr[-2000:]}")
        payload = json.loads(result.stdout)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["sources"], [])
        self.assertEqual(payload["errors"], [{"source": str(missing), "space": None, "code": "INPUT_NOT_FOUND", "message": f"input path does not exist: {missing}"}])
        self.assertFalse(payload["model_loaded"])
        self.assertFalse(payload["model"]["loaded"])
        self.assertEqual(payload["summary"]["source_count"], 0)
        self.assertEqual(payload["summary"]["entry_count"], 0)
        self.assertFalse((self.root / "missing-cache").exists())


if __name__ == "__main__":
    unittest.main()

