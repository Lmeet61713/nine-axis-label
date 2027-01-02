"""参考集 manifest 加载与校验单元测试（音频候选切分）。

模块名：audio_dog.tests.test_references
职责：验证临时 CC0 3 条 manifest 的 id/status/非正式标记/file/hash/duration；验证相对/绝对路径解析、
      哈希与大小强校验、重复/缺失/篡改/字段矛盾报错，以及官方状态与临时警告。
边界：只读 model_data/audio_samples 的 CC0 样例（用于校验真实 manifest）；其余用例在临时目录生成合成 WAV；
      不加载模型、不读真实视频、不写缓存/数据库。
关联：model_data/audio_references/temporary-cc0-3-v1.json、README.md；audio_dog.references
"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import tempfile
import unittest

import numpy as np
import soundfile as sf

from audio_dog.assets import REPO_ROOT
from audio_dog.references import (
    REFERENCE_EMBEDDING_DEFINITION,
    ReferenceManifestError,
    TEMPORARY_REFERENCE_WARNING,
    load_reference_manifest,
)


REAL_MANIFEST = REPO_ROOT / "model_data" / "audio_references" / "temporary-cc0-3-v1.json"


def _sine(seconds: float, frequency: float = 440.0, sample_rate: int = 16_000) -> np.ndarray:
    t = np.arange(int(round(seconds * sample_rate)), dtype=np.float32) / sample_rate
    return (0.25 * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class RealTemporaryManifestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not REAL_MANIFEST.is_file():
            raise unittest.SkipTest("temporary reference manifest is not present")
        cls.reference_set = load_reference_manifest(REAL_MANIFEST)

    def test_identity_status_and_non_official_markers(self):
        reference_set = self.reference_set
        self.assertEqual(reference_set.id, "temporary-cc0-3-v1")
        self.assertEqual(reference_set.status, "temporary")
        self.assertFalse(reference_set.is_official)
        self.assertTrue(reference_set.is_temporary)
        self.assertEqual(reference_set.count, 3)
        self.assertEqual([item.id for item in reference_set.references], ["D02", "D04", "D10"])
        self.assertEqual(reference_set.manifest_display_path, "model_data/audio_references/temporary-cc0-3-v1.json")
        self.assertIn("temporary", reference_set.label.lower())
        self.assertIn("NOT the official", reference_set.label)
        self.assertIsNotNone(reference_set.warning)
        self.assertIn("临时参考集", reference_set.warning)
        self.assertIn("不得用于阈值校准", reference_set.warning)
        self.assertEqual(reference_set.embedding_definition, REFERENCE_EMBEDDING_DEFINITION)
        payload = reference_set.to_dict()
        self.assertFalse(payload["is_official_reference_set"])
        self.assertEqual(payload["status"], "temporary")
        self.assertEqual(payload["count"], 3)
        self.assertEqual([item["id"] for item in payload["files"]], ["D02", "D04", "D10"])
        self.assertEqual(payload["manifest"], "model_data/audio_references/temporary-cc0-3-v1.json")
        self.assertEqual(payload["manifest_sha256"], _sha(REAL_MANIFEST))
        for item in payload["files"]:
            self.assertTrue(item["path"].startswith("model_data/audio_samples/dog/"))
            self.assertEqual(item["license"], "CC0-1.0")
            self.assertGreater(item["duration_seconds"], 0.0)
            self.assertGreater(item["bytes"], 0)

    def test_hashes_bytes_and_durations_match_files(self):
        for reference in self.reference_set.references:
            with self.subTest(reference=reference.id):
                self.assertTrue(reference.path.is_file())
                self.assertEqual(reference.sha256, _sha(reference.path))
                self.assertEqual(reference.bytes, reference.path.stat().st_size)
                self.assertGreater(reference.duration_seconds, 0.0)
                self.assertEqual(reference.path.name, Path(reference.file).name)

    def test_recorded_durations_match_decoded_audio(self):
        try:
            from audio_dog.audio_io import decode_audio
        except Exception as exc:  # pragma: no cover - 缺少音频依赖时跳过
            self.skipTest(f"audio_io dependencies are not available: {exc}")
        for reference in self.reference_set.references:
            with self.subTest(reference=reference.id):
                decoded = decode_audio(reference.path)
                self.assertAlmostEqual(reference.duration_seconds, decoded.duration_seconds, delta=0.002)

    def test_fingerprint_and_warning(self):
        fingerprint = self.reference_set.fingerprint()
        self.assertEqual(fingerprint["id"], "temporary-cc0-3-v1")
        self.assertEqual(fingerprint["manifest_sha256"], _sha(REAL_MANIFEST))
        self.assertEqual(len(fingerprint["references"]), 3)
        self.assertEqual(fingerprint["references"][0]["id"], "D02")
        self.assertEqual(fingerprint["references"][0]["sha256"], self.reference_set.references[0].sha256)
        self.assertEqual(TEMPORARY_REFERENCE_WARNING, "临时参考集仅用于候选切分管线验证；不是正式 10 条参考音频，不得用于阈值校准或验收。")


class SyntheticManifestTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.ref_a = self.root / "ref_a.wav"
        self.ref_b = self.root / "ref_b.wav"
        sf.write(str(self.ref_a), _sine(0.5), 16_000, subtype="FLOAT")
        sf.write(str(self.ref_b), _sine(0.75, 660.0), 16_000, subtype="FLOAT")
        self.manifest_path = self.root / "manifest.json"

    def tearDown(self):
        self._tmp.cleanup()

    def _entry(self, ref_id: str, path: Path, *, relative: bool = True, **overrides):
        exists = path.is_file()
        entry = {
            "id": ref_id,
            "file": path.name if relative else str(path),
            "sha256": _sha(path) if exists else "0" * 64,
            "bytes": path.stat().st_size if exists else 0,
            "duration_seconds": 0.5,
            "license": "CC0-1.0",
            "author": "test",
        }
        entry.update(overrides)
        return entry

    def _write(self, payload) -> Path:
        self.manifest_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return self.manifest_path

    def _base(self, **overrides):
        payload = {
            "schema_version": 1,
            "id": "synthetic-2-v1",
            "status": "temporary",
            "is_official": False,
            "created_at": "2027-01-02",
            "path_base": "manifest_dir",
            "embedding_definition": REFERENCE_EMBEDDING_DEFINITION,
            "preprocessing_contract": "beats-16khz-mono-3s-hop1.5-v1",
            "references": [self._entry("R1", self.ref_a), self._entry("R2", self.ref_b)],
        }
        payload.update(overrides)
        return payload

    def test_temporary_manifest_loads_with_defaults_and_relative_paths(self):
        payload = self._base()
        payload.pop("path_base")
        payload.pop("embedding_definition")
        payload.pop("preprocessing_contract")
        payload.pop("created_at")
        manifest = self._write(payload)
        loaded = load_reference_manifest(manifest)
        self.assertEqual(loaded.id, "synthetic-2-v1")
        self.assertFalse(loaded.is_official)
        self.assertEqual([ref.path for ref in loaded.references], [self.ref_a.resolve(), self.ref_b.resolve()])
        self.assertIn("temporary", loaded.label.lower())
        self.assertEqual(loaded.warning, TEMPORARY_REFERENCE_WARNING)
        self.assertEqual(loaded.count, 2)
        self.assertEqual(loaded.references[0].metadata["license"], "CC0-1.0")
        self.assertEqual(loaded.references[0].metadata["author"], "test")

    def test_manifest_relative_parent_paths_and_absolute_paths(self):
        subdir = self.root / "manifests"
        subdir.mkdir()
        manifest = subdir / "nested.json"
        payload = self._base(
            references=[
                self._entry("R1", self.ref_a, file="../ref_a.wav"),
                self._entry("R2", self.ref_b, relative=False),
            ]
        )
        manifest.write_text(json.dumps(payload), encoding="utf-8")
        loaded = load_reference_manifest(manifest)
        self.assertEqual([ref.path for ref in loaded.references], [self.ref_a.resolve(), self.ref_b.resolve()])

    def test_official_manifest_has_no_temporary_warning(self):
        payload = self._base(status="official", is_official=True)
        payload.pop("warning", None)
        payload["label"] = "official 10-clip reference set"
        manifest = self._write(payload)
        loaded = load_reference_manifest(manifest)
        self.assertTrue(loaded.is_official)
        self.assertFalse(loaded.is_temporary)
        self.assertIsNone(loaded.warning)
        self.assertEqual(loaded.label, "official 10-clip reference set")

    def test_missing_optional_fields_are_tolerated(self):
        payload = self._base()
        payload["references"] = [
            {"id": "R1", "file": "ref_a.wav", "sha256": _sha(self.ref_a), "duration_seconds": 0.5},
        ]
        manifest = self._write(payload)
        loaded = load_reference_manifest(manifest)
        self.assertEqual(loaded.references[0].bytes, self.ref_a.stat().st_size)
        self.assertNotIn("license", loaded.references[0].to_dict())

    def test_invalid_json_and_schema_errors(self):
        self.manifest_path.write_text("{not json", encoding="utf-8")
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)
        self._write([])
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)
        for field, value in (
            ("schema_version", 2),
            ("schema_version", True),
            ("id", ""),
            ("status", "draft"),
            ("is_official", "false"),
            ("is_official", True),  # 与 temporary 矛盾
            ("path_base", "repo_root"),
            ("embedding_definition", "custom"),
            ("preprocessing_contract", "other-contract"),
            ("references", []),
            ("references", "not-a-list"),
            ("warning", ""),
        ):
            with self.subTest(field=field, value=value):
                payload = self._base()
                payload[field] = value
                self._write(payload)
                with self.assertRaises(ReferenceManifestError):
                    load_reference_manifest(self.manifest_path)

    def test_official_flag_must_match_status(self):
        payload = self._base(status="official", is_official=False)
        self._write(payload)
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)
        payload = self._base(status="official")
        payload.pop("is_official")
        self._write(payload)
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)

    def test_reference_entry_validation_errors(self):
        bad_entries = [
            ("duplicate id", [self._entry("R1", self.ref_a), self._entry("R1", self.ref_b)]),
            ("duplicate file", [self._entry("R1", self.ref_a), self._entry("R2", self.ref_a)]),
            ("missing file", [self._entry("R1", self.root / "missing.wav")]),
            ("bad sha format", [self._entry("R1", self.ref_a, sha256="abc")]),
            ("sha mismatch", [self._entry("R1", self.ref_a, sha256="0" * 64)]),
            ("bytes mismatch", [self._entry("R1", self.ref_a, bytes=1)]),
            ("negative bytes", [self._entry("R1", self.ref_a, bytes=-1)]),
            ("zero duration", [self._entry("R1", self.ref_a, duration_seconds=0)]),
            ("negative duration", [self._entry("R1", self.ref_a, duration_seconds=-0.1)]),
            ("string duration", [self._entry("R1", self.ref_a, duration_seconds="0.5")]),
            ("nan duration", [self._entry("R1", self.ref_a, duration_seconds=float("nan"))]),
            ("empty id", [self._entry("", self.ref_a)]),
            ("empty file", [self._entry("R1", self.ref_a, file="")]),
            ("entry not object", ["bad"]),
        ]
        for name, entries in bad_entries:
            with self.subTest(case=name):
                self._write(self._base(references=entries))
                with self.assertRaises(ReferenceManifestError):
                    load_reference_manifest(self.manifest_path)
        payload = self._base()
        payload["references"][0].pop("duration_seconds")
        self._write(payload)
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)
        payload = self._base()
        payload["references"][0].pop("sha256")
        self._write(payload)
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.manifest_path)

    def test_tampered_reference_file_is_detected(self):
        self._write(self._base())
        loaded = load_reference_manifest(self.manifest_path)
        self.assertEqual(loaded.count, 2)
        with self.ref_a.open("ab") as stream:
            stream.write(b"\x00")
        with self.assertRaises(ReferenceManifestError) as ctx:
            load_reference_manifest(self.manifest_path)
        self.assertIn("SHA-256 mismatch", str(ctx.exception))

    def test_missing_manifest_path_rejected(self):
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.root / "does-not-exist.json")
        with self.assertRaises(ReferenceManifestError):
            load_reference_manifest(self.root)


if __name__ == "__main__":
    unittest.main()

