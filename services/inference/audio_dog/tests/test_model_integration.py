"""模型集成测试：加载真实模型并验证输出契约、确定性与 batch 稳定性（音频 Phase 0）。

模块名：audio_dog.tests.test_model_integration
职责：在仓库内模型资产存在时验证 768 维 base/tuned 嵌入、门控/四分类概率、补零/尾部窗、
      batch 不变性、确定性与 unsafe torch.load 仅限 BEATs 的静态约束。
边界：只使用合成正弦波，不读真实视频/转写；权重缺失时自动跳过；不访问数据库/网络。
关联：audio_dog.model；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

import ast
import math
from pathlib import Path
import unittest

import numpy as np

from audio_dog import contracts
from audio_dog.assets import DEFAULT_MODEL_DIR, MANIFEST_FILENAME
from audio_dog.model import AudioDogModel, VENDOR_BEATS_DIR


PACKAGE_DIR = Path(__file__).resolve().parents[1]


def _sine(seconds: float, frequency: float = 440.0, amplitude: float = 0.25) -> np.ndarray:
    t = np.arange(int(round(seconds * 16_000)), dtype=np.float32) / 16_000
    return (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


@unittest.skipUnless((DEFAULT_MODEL_DIR / MANIFEST_FILENAME).is_file(), "model assets are not present in model_data/audio_model")
class ModelIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.model = AudioDogModel.load()
        cls.one_second = _sine(1.0)
        cls.four_seconds = _sine(4.0)
        cls.analysis = cls.model.analyze_waveform(cls.one_second, batch_size=8)

    def test_model_metadata(self) -> None:
        metadata = self.model.metadata
        self.assertEqual(metadata["active_dog_head"]["version"], contracts.ACTIVE_DOG_VERSION)
        self.assertEqual(metadata["active_dog_head"]["checkpoint_sha256"], "543299f7aeb027b1ef6c4a64bc07814ce1127677a54ea9dee37e5c33b1f5c797")
        self.assertEqual(metadata["hashes"]["shared_beats_sha256"], "7f9362028ac6e5c049e8dc314d87e90e4f82a15a8e472deb56af55d7f9b34d6a")
        self.assertEqual(metadata["hashes"]["dog_manifest_sha256"], "83434bf95d303fadf06bfb139e0bd055800c537384f5746b6cabb370d490ce24")
        self.assertEqual(metadata["embedding_spaces"]["base"]["id"], contracts.BASE_EMBEDDING_ID)
        self.assertEqual(metadata["embedding_spaces"]["tuned"]["id"], contracts.TUNED_EMBEDDING_ID)
        self.assertNotEqual(metadata["embedding_spaces"]["base"]["id"], metadata["embedding_spaces"]["tuned"]["id"])
        self.assertEqual(metadata["labels"]["dog_4class"], ["bark", "growl", "whine", "acute"])
        self.assertEqual(metadata["preprocessing"]["sample_rate_hz"], 16_000)
        self.assertEqual(metadata["active_dog_head"]["head_metadata"]["tail_layers"], 6)
        self.assertEqual(metadata["beats_source"]["load_state_dict_missing_keys"], 0)
        self.assertEqual(metadata["beats_source"]["load_state_dict_unexpected_keys"], 0)
        # 资产实测发现：animal 门控 checkpoint 内嵌版本与 animal_gate.json asset_version 不一致；加载器按 SHA-256 固定并显式记录。
        self.assertTrue(any("animal gate checkpoint version" in note for note in metadata["gates"]["version_notes"]))

    def test_single_padded_window_outputs(self) -> None:
        self.assertEqual(self.analysis["window_count"], 1)
        window = self.analysis["windows"][0]
        self.assertEqual(window["source_end_seconds"], 1.0)
        self.assertAlmostEqual(window["zero_padded_seconds"], 2.0, places=9)
        self.assertFalse(window["tail_aligned"])
        self.assertFalse(window["appended_tail"])
        self.assertEqual(len(window["base_embedding"]), 768)
        self.assertEqual(len(window["tuned_embedding"]), 768)
        self.assertEqual(set(window["animal_gate"]), set(contracts.ANIMAL_LABELS))
        self.assertEqual(set(window["species_gate"]), set(contracts.SPECIES_LABELS))
        self.assertEqual(set(window["dog_4class"]), set(contracts.DOG_LABELS))
        for group in ("animal_gate", "species_gate", "dog_4class"):
            probabilities = list(window[group].values())
            self.assertTrue(all(math.isfinite(value) and 0.0 <= value <= 1.0 for value in probabilities))
            self.assertAlmostEqual(sum(probabilities), 1.0, places=6)
        for key in ("base_embedding", "tuned_embedding"):
            values = np.asarray(window[key], dtype=np.float64)
            self.assertTrue(np.isfinite(values).all())
            self.assertGreater(float(np.linalg.norm(values)), 0.0)
        # base / tuned 是不同空间，不应几乎相同
        self.assertGreater(float(np.max(np.abs(np.asarray(window["base_embedding"]) - np.asarray(window["tuned_embedding"])))), 0.1)
        self.assertIn(self.analysis["aggregate"]["dog_4class_argmax"], contracts.DOG_LABELS)
        self.assertIn(self.analysis["aggregate"]["species_gate_argmax"], contracts.SPECIES_LABELS)
        self.assertIn(self.analysis["aggregate"]["animal_gate_argmax"], contracts.ANIMAL_LABELS)

    def test_tail_aligned_window_plan_and_outputs(self) -> None:
        analysis = self.model.analyze_waveform(self.four_seconds, batch_size=8, include_embeddings=False)
        self.assertEqual(analysis["window_count"], 2)
        first, second = analysis["windows"]
        self.assertEqual((first["start_seconds"], first["tail_aligned"], first["appended_tail"]), (0.0, False, False))
        self.assertEqual((second["start_seconds"], second["tail_aligned"], second["appended_tail"]), (1.0, True, True))
        self.assertEqual(second["source_end_seconds"], 4.0)
        self.assertNotIn("base_embedding", second)
        self.assertIn("base_embedding_l2", second)
        self.assertGreater(second["base_embedding_l2"], 0.0)
        self.assertGreater(second["tuned_embedding_l2"], 0.0)

    def test_batch_size_invariance(self) -> None:
        reference = self.model.extract_embeddings(self.four_seconds, batch_size=8)
        for batch_size in (1, 2, 4):
            with self.subTest(batch_size=batch_size):
                other = self.model.extract_embeddings(self.four_seconds, batch_size=batch_size)
                self.assertLessEqual(float(np.max(np.abs(reference.base - other.base))), 2e-4)
                self.assertLessEqual(float(np.max(np.abs(reference.tuned - other.tuned))), 2e-4)
                for left, right in ((reference.animal_probs, other.animal_probs), (reference.species_probs, other.species_probs), (reference.dog_probs, other.dog_probs)):
                    self.assertLessEqual(float(np.max(np.abs(left - right))), 5e-4)

    def test_determinism(self) -> None:
        first = self.model.extract_embeddings(self.one_second, batch_size=8)
        second = self.model.extract_embeddings(self.one_second, batch_size=8)
        self.assertLessEqual(float(np.max(np.abs(first.base - second.base))), 1e-7)
        self.assertLessEqual(float(np.max(np.abs(first.tuned - second.tuned))), 1e-7)
        self.assertLessEqual(float(np.max(np.abs(first.dog_probs - second.dog_probs))), 1e-7)

    def test_invalid_inputs_rejected(self) -> None:
        with self.assertRaises(ValueError):
            self.model.extract_embeddings(np.zeros(0, dtype=np.float32))
        with self.assertRaises(ValueError):
            self.model.extract_embeddings(self.one_second, batch_size=0)
        with self.assertRaises(ValueError):
            self.model.extract_embeddings(np.array([np.nan], dtype=np.float32))


def _torch_load_calls(source: str) -> list[tuple[int, object, str | None]]:
    """用 AST 找到真实 torch.load(...) 调用及其 weights_only 参数（忽略 docstring/注释）。"""
    tree = ast.parse(source)
    functions: list[tuple[int, int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions.append((node.lineno, getattr(node, "end_lineno", node.lineno), node.name))
    calls: list[tuple[int, object, str | None]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "load" and isinstance(func.value, ast.Name) and func.value.id == "torch"):
            continue
        weights_only: object = "<missing>"
        for keyword in node.keywords:
            if keyword.arg == "weights_only":
                weights_only = ast.literal_eval(keyword.value)
        enclosing = None
        for start, end, name in functions:
            if start <= node.lineno <= end and (enclosing is None or start >= enclosing[0]):
                enclosing = (start, name)
        calls.append((node.lineno, weights_only, enclosing[1] if enclosing else None))
    return calls


class TorchLoadSafetyTests(unittest.TestCase):
    def test_weights_only_false_only_for_verified_beats(self) -> None:
        sources = {path.name: path.read_text(encoding="utf-8") for path in PACKAGE_DIR.glob("*.py")}
        calls = {name: _torch_load_calls(text) for name, text in sources.items() if "torch.load(" in text or "torch.load (" in text}
        unsafe = [(name, entry) for name, entries in calls.items() for entry in entries if entry[1] is not True]
        self.assertEqual(len(unsafe), 1, f"expected exactly one non-weights_only torch.load call: {calls}")
        name, (line, weights_only, enclosing) = unsafe[0]
        self.assertEqual(name, "model.py")
        self.assertIs(weights_only, False)
        self.assertEqual(enclosing, "_load_beats_backbone")
        # 非 BEATs checkpoint 必须全部 weights_only=True
        self.assertTrue(all(entry[1] is True for entry in calls["heads.py"]))
        self.assertGreaterEqual(len(calls["heads.py"]), 2)
        self.assertTrue(all(entry[1] is True for entry in calls.get("assets.py", [])))
        # BEATs checkpoint 路径必须来自已校验资产（model_asset_manifest.json 指定的本地文件），而不是任意输入。
        function_source = ast.get_source_segment(sources["model.py"], next(node for node in ast.walk(ast.parse(sources["model.py"])) if isinstance(node, ast.FunctionDef) and node.name == "_load_beats_backbone")) or ""
        self.assertIn("assets.files[\"shared_beats_checkpoint\"].path", function_source)
        self.assertTrue((VENDOR_BEATS_DIR / "LICENSE").is_file())


if __name__ == "__main__":
    unittest.main()
