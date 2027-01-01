"""CLI 端到端测试（音频 Phase 0）。

模块名：audio_dog.tests.test_cli
职责：通过 ``python -m audio_dog`` 子进程验证 verify-assets、analyze(JSON/JSONL/CSV)、pairwise、
     score-refs（临时参考集标记/重叠告警/映射分）与错误退出码。
边界：使用临时目录中的合成 WAV；不读真实视频、不复制真实数据；模型资产缺失时自动跳过模型相关用例。
关联：audio_dog.cli；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

import csv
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

from audio_dog.assets import DEFAULT_MODEL_DIR, MANIFEST_FILENAME


REPO_ROOT = Path(__file__).resolve().parents[4]
ASSETS_PRESENT = (DEFAULT_MODEL_DIR / MANIFEST_FILENAME).is_file()


def _sine(seconds: float, frequency: float = 440.0, amplitude: float = 0.25) -> np.ndarray:
    t = np.arange(int(round(seconds * 16_000)), dtype=np.float32) / 16_000
    return (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


def _run_cli(args: list[str], *, cwd: Path = REPO_ROOT, timeout: int = 300) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    pythonpath = str(REPO_ROOT / "services" / "inference")
    existing = env.get("PYTHONPATH")
    env["PYTHONPATH"] = pythonpath + (os.pathsep + existing if existing else "")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return subprocess.run(
        [sys.executable, "-m", "audio_dog", *args],
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


@unittest.skipUnless(ASSETS_PRESENT, "model assets are not present in model_data/audio_model")
class CliTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory()
        cls.tmp = Path(cls._tmp.name)
        cls.wav_a = cls.tmp / "a.wav"
        cls.wav_b = cls.tmp / "b.wav"
        sf.write(str(cls.wav_a), _sine(1.0), 16_000, subtype="FLOAT")
        sf.write(str(cls.wav_b), _sine(4.0), 16_000, subtype="FLOAT")

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmp.cleanup()

    def _assert_ok(self, result: subprocess.CompletedProcess, context: str) -> None:
        self.assertEqual(result.returncode, 0, f"{context} failed\nSTDOUT:\n{result.stdout[-2000:]}\nSTDERR:\n{result.stderr[-3000:]}")

    def test_verify_assets_cli(self) -> None:
        out = self.tmp / "verify.json"
        result = _run_cli(["verify-assets", "--out", str(out)])
        self._assert_ok(result, "verify-assets")
        payload = json.loads(out.read_text(encoding="utf-8"))
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["asset_count"], 10)
        self.assertEqual(payload["active_dog_head"]["version"], "dog-v2-beats6-20261209")
        self.assertTrue(any("manifest:" in item for item in payload["checks_passed"]))

    def test_analyze_json_and_csv_without_embeddings(self) -> None:
        out = self.tmp / "analyze.json"
        csv_path = self.tmp / "analyze.csv"
        result = _run_cli(["analyze", str(self.wav_a), "--out", str(out), "--csv", str(csv_path), "--no-embeddings", "--batch-size", "4"])
        self._assert_ok(result, "analyze json")
        payload = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(payload["file_count"], 1)
        self.assertEqual(payload["total_windows"], 1)
        file_record = payload["files"][0]
        self.assertTrue(file_record["embeddings_omitted"])
        window = file_record["windows"][0]
        self.assertNotIn("base_embedding", window)
        self.assertIsInstance(window["base_embedding_l2"], float)
        self.assertAlmostEqual(window["zero_padded_seconds"], 2.0, places=6)
        self.assertEqual(file_record["window_count"], 1)
        self.assertIn("total_forward_seconds", file_record["timings"])
        self.assertIn("decode_seconds", file_record["timings"])
        self.assertGreater(file_record["timings"]["realtime_factor"], 0.0)
        with csv_path.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(len(rows), 1)
        self.assertEqual(len(rows[0]), 21)
        self.assertEqual(rows[0]["window_index"], "0")
        self.assertNotIn("base_000", rows[0])

    def test_analyze_jsonl_and_csv_with_embeddings(self) -> None:
        out = self.tmp / "analyze.jsonl"
        csv_path = self.tmp / "analyze_emb.csv"
        result = _run_cli(["analyze", str(self.wav_a), "--format", "jsonl", "--out", str(out), "--csv", str(csv_path), "--csv-embeddings"])
        self._assert_ok(result, "analyze jsonl")
        lines = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines() if line.strip()]
        self.assertEqual(len(lines), 1)
        record = lines[0]
        self.assertEqual(record["window"]["index"], 0)
        self.assertEqual(len(record["window"]["base_embedding"]), 768)
        self.assertEqual(len(record["window"]["tuned_embedding"]), 768)
        self.assertEqual(record["file"]["window_count"], 1)
        self.assertIn("hashes", record["model"])
        with csv_path.open(encoding="utf-8", newline="") as stream:
            reader = csv.reader(stream)
            header = next(reader)
            rows = list(reader)
        self.assertEqual(len(rows), 1)
        self.assertEqual(len(header), 21 + 768 + 768)
        self.assertIn("base_000", header)
        self.assertIn("tuned_767", header)
        self.assertEqual(len(rows[0]), len(header))

    def test_pairwise_cli(self) -> None:
        out = self.tmp / "pairwise.json"
        csv_path = self.tmp / "pairwise.csv"
        result = _run_cli(["pairwise", str(self.wav_a), str(self.wav_b), "--out", str(out), "--csv", str(csv_path), "--batch-size", "4"])
        self._assert_ok(result, "pairwise")
        payload = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(payload["file_count"], 2)
        self.assertEqual(payload["matrices"]["order"], [str(self.wav_a), str(self.wav_b)])
        for space in ("base", "tuned"):
            matrix = payload["matrices"][space]["clip_cosine"]
            self.assertEqual(len(matrix), 2)
            self.assertAlmostEqual(matrix[0][0], 1.0, places=6)
            self.assertAlmostEqual(matrix[1][1], 1.0, places=6)
            self.assertAlmostEqual(matrix[0][1], matrix[1][0], places=8)
            self.assertGreaterEqual(matrix[0][1], -1.0)
            self.assertLessEqual(matrix[0][1], 1.0)
        self.assertEqual(len(payload["pairs"]), 1)
        pair = payload["pairs"][0]
        self.assertIn("base_cosine", pair)
        self.assertIn("tuned_cosine", pair)
        self.assertIn("base_window_mean_cosine", pair)
        with csv_path.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["file_a"], str(self.wav_a))

    def test_score_refs_cli_temporary_flag_overlap_and_mapping(self) -> None:
        out = self.tmp / "scores.json"
        csv_path = self.tmp / "scores.csv"
        result = _run_cli([
            "score-refs", str(self.wav_a), str(self.wav_b),
            "--references", str(self.wav_a),
            "--out", str(out), "--csv", str(csv_path), "--top-k", "3", "--batch-size", "4",
        ])
        self._assert_ok(result, "score-refs")
        payload = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(payload["parameters"]["reference_set_status"], "temporary")
        self.assertFalse(payload["reference_set"]["is_official_reference_set"])
        self.assertEqual(payload["reference_set"]["count"], 1)
        self.assertEqual(payload["reference_set"]["status"], "temporary")
        self.assertIn("NOT the official", payload["reference_set"]["label"])
        self.assertTrue(any("NOT the official" in warning or "临时参考集" in warning for warning in payload["warnings"]))
        self.assertTrue(any("reference file(s) also appear in queries" in warning for warning in payload["warnings"]))
        self.assertEqual(payload["reference_set"]["overlaps_queries"], [str(self.wav_a)])
        self.assertEqual(payload["query_count"], 2)
        for query in payload["queries"]:
            for space in ("base", "tuned"):
                block = query[space]
                self.assertEqual(block["reference_count"], 1)
                self.assertEqual(block["top_k_requested"], 3)
                self.assertEqual(block["top_k_effective"], 1)
                self.assertEqual(set(block["summary"]), {"mean", "max", "top_k", "centroid"})
                for window in block["windows"]:
                    for key in ("mean", "max", "top_k", "centroid"):
                        self.assertAlmostEqual(window["mapped"][key], (window["raw"][key] + 1.0) / 2.0, places=7)
                        self.assertAlmostEqual(window["raw"][key], window["raw"]["mean"], places=7)
        query_a = next(item for item in payload["queries"] if item["path"] == str(self.wav_a))
        for space in ("base", "tuned"):
            window = query_a[space]["windows"][0]
            self.assertAlmostEqual(window["raw"]["mean"], 1.0, places=6)
            self.assertAlmostEqual(window["mapped"]["mean"], 1.0, places=6)
        with csv_path.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(len(rows), 6)  # 2 queries × (1 + 2) windows × 2 spaces
        self.assertEqual({row["space"] for row in rows}, {"base", "tuned"})

    def test_missing_input_returns_error_code(self) -> None:
        result = _run_cli(["analyze", str(self.tmp / "does-not-exist.wav")], timeout=60)
        self.assertEqual(result.returncode, 2)
        self.assertIn("error", result.stderr.lower())
        self.assertIn("does not exist", result.stderr)


if __name__ == "__main__":
    unittest.main()
