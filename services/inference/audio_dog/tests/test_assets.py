"""模型资产清单与一致性校验单元测试（音频 Phase 0）。

模块名：audio_dog.tests.test_assets
职责：验证 manifest 逐文件 SHA-256/大小/路径安全校验、篡改检测，以及仓库内真实模型资产的一致性。
边界：只在临时目录构造小文件做篡改测试；真实资产校验只读且不加载权重；不访问网络/数据库。
关联：audio_dog.assets；model_data/audio_model/README.md
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from audio_dog import assets, contracts


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class ManifestEntryTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.data = b"phase0-asset"
        (self.root / "a.bin").write_bytes(self.data)
        self.entry = {"role": "dummy", "path": "a.bin", "bytes": len(self.data), "sha256": _sha(self.data)}

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _manifest(self, entry: dict | None = None) -> dict:
        return {"schema_version": 1, "files": [entry if entry is not None else self.entry]}

    def test_valid_entry_passes(self) -> None:
        verified = assets.verify_manifest_entries(self.root, self._manifest())
        self.assertEqual(set(verified), {"dummy"})
        self.assertEqual(verified["dummy"].sha256, _sha(self.data))
        self.assertEqual(verified["dummy"].bytes, len(self.data))
        self.assertEqual(verified["dummy"].relative_path, "a.bin")

    def test_sha_mismatch_detected(self) -> None:
        bad = dict(self.entry, sha256="0" * 64)
        with self.assertRaises(assets.AssetValidationError) as ctx:
            assets.verify_manifest_entries(self.root, self._manifest(bad))
        self.assertIn("SHA-256 mismatch", str(ctx.exception))

    def test_size_mismatch_detected(self) -> None:
        bad = dict(self.entry, bytes=len(self.data) + 1)
        with self.assertRaises(assets.AssetValidationError) as ctx:
            assets.verify_manifest_entries(self.root, self._manifest(bad))
        self.assertIn("size mismatch", str(ctx.exception))

    def test_file_tamper_after_manifest_detected(self) -> None:
        manifest = self._manifest()
        (self.root / "a.bin").write_bytes(b"tampered-data")
        with self.assertRaises(assets.AssetValidationError):
            assets.verify_manifest_entries(self.root, manifest)

    def test_missing_file_detected(self) -> None:
        (self.root / "a.bin").unlink()
        with self.assertRaises(assets.AssetValidationError) as ctx:
            assets.verify_manifest_entries(self.root, self._manifest())
        self.assertIn("is missing", str(ctx.exception))

    def test_path_traversal_and_absolute_paths_rejected(self) -> None:
        for bad_path in ("../a.bin", "/etc/passwd", "C:/Windows/win.ini", "sub\\a.bin", "a/../../b"):
            with self.subTest(path=bad_path):
                bad = dict(self.entry, path=bad_path)
                with self.assertRaises(assets.AssetValidationError):
                    assets.verify_manifest_entries(self.root, self._manifest(bad))

    def test_duplicate_role_and_bad_schema_rejected(self) -> None:
        manifest = self._manifest()
        manifest["files"].append(dict(self.entry))
        with self.assertRaises(assets.AssetValidationError):
            assets.verify_manifest_entries(self.root, manifest)
        with self.assertRaises(assets.AssetValidationError):
            assets.verify_manifest_entries(self.root, {"schema_version": 2, "files": [self.entry]})
        with self.assertRaises(assets.AssetValidationError):
            assets.verify_manifest_entries(self.root, {"schema_version": 1, "files": []})
        with self.assertRaises(assets.AssetValidationError):
            assets.load_and_verify_assets(self.root)


class RealAssetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (assets.DEFAULT_MODEL_DIR / assets.MANIFEST_FILENAME).is_file():
            raise unittest.SkipTest("model assets are not present in model_data/audio_model")
        cls.verified = assets.load_and_verify_assets()

    def test_all_required_assets_match_hashes(self) -> None:
        self.assertEqual(self.verified.dog_version, contracts.ACTIVE_DOG_VERSION)
        self.assertEqual(self.verified.dog_labels, contracts.DOG_LABELS)
        self.assertEqual(len(self.verified.files), 10)
        self.assertEqual(self.verified.beats_sha256, "7f9362028ac6e5c049e8dc314d87e90e4f82a15a8e472deb56af55d7f9b34d6a")
        self.assertEqual(self.verified.dog_manifest_sha256, "83434bf95d303fadf06bfb139e0bd055800c537384f5746b6cabb370d490ce24")
        self.assertEqual(self.verified.dog_checkpoint_sha256, "543299f7aeb027b1ef6c4a64bc07814ce1127677a54ea9dee37e5c33b1f5c797")
        self.assertEqual(self.verified.species_gate_sha256, "38482bb5fda7c5212c656e0920da9d97112381f9666190396523a03a34622274")
        self.assertEqual(self.verified.animal_gate_sha256, "92a05745385e388e747433bc7aafc0bd5faf4ec6461fd7f5223c49b4abc585b4")
        self.assertEqual(self.verified.total_bytes, sum(item.bytes for item in self.verified.files.values()))
        self.assertIn("dog-v2-beats6-20261209", self.verified.registry["active"]["dog"])

    def test_summary_is_json_ready_and_marks_unvendored(self) -> None:
        summary = self.verified.summary()
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["active_dog_head"]["version"], "dog-v2-beats6-20261209")
        self.assertEqual(summary["embedding_dim"], 768)
        self.assertEqual(summary["asset_count"], 10)
        self.assertEqual(summary["window"], {"sample_rate_hz": 16000, "window_seconds": 3.0, "hop_seconds": 1.5})
        self.assertEqual(summary["model_dir"], "model_data/audio_model")
        self.assertTrue(any("animal" in item or "cat" in item for item in summary["not_vendored"]))
        json.dumps(summary)

    def test_excluded_legacy_and_unrelated_assets_are_absent(self) -> None:
        root = assets.DEFAULT_MODEL_DIR
        forbidden = [
            root / "models" / "heads" / "cat",
            root / "models" / "heads" / "dog" / "dog-v1",
            root / "models" / "heads" / "dog" / "dog-v1" / "fold_1_best.pt",
            root / "corpus",
            root / "serve_model.py",
            root / "config" / "continuity_policy.json",
        ]
        for path in forbidden:
            self.assertFalse(path.exists(), f"unexpected non-minimal asset present: {path}")
        self.assertEqual(list(root.glob("*.zip")), [])
        self.assertTrue((root / "models" / "heads" / "dog" / "dog-v2-beats6-20261209" / "classifier.pt").is_file())
        self.assertTrue((root / "LICENSE-BEATs-MIT.txt").is_file())
        self.assertTrue((root / "THIRD_PARTY_NOTICES.md").is_file())


if __name__ == "__main__":
    unittest.main()
