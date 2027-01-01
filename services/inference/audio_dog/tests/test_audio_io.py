"""音频解码与切窗单元测试（音频 Phase 0）。

模块名：audio_dog.tests.test_audio_io
职责：验证 16 kHz 单声道解码、重采样、短音频补零与尾部对齐窗切片。
边界：只在临时目录写合成 WAV/OGG；不读真实视频、不访问网络/数据库。
关联：audio_dog.audio_io；docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.1/§4.2
"""

from __future__ import annotations

import math
from pathlib import Path
import tempfile
import unittest

import numpy as np
import soundfile as sf

from audio_dog import audio_io, contracts


def _sine(seconds: float, sample_rate: int = 16_000, frequency: float = 440.0, amplitude: float = 0.5) -> np.ndarray:
    t = np.arange(int(round(seconds * sample_rate)), dtype=np.float32) / sample_rate
    return (amplitude * np.sin(2.0 * math.pi * frequency * t)).astype(np.float32)


class AudioIoTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_decode_16k_mono_wav(self) -> None:
        waveform = _sine(0.5)
        path = self.tmp / "tone.wav"
        sf.write(str(path), waveform, 16_000, subtype="FLOAT")
        decoded = audio_io.decode_audio(path)
        self.assertEqual(decoded.sample_rate_hz, 16_000)
        self.assertEqual(decoded.source_sample_rate_hz, 16_000)
        self.assertEqual(decoded.source_channels, 1)
        self.assertEqual(decoded.decoded_via, "soundfile")
        self.assertEqual(decoded.container, "wav")
        self.assertEqual(decoded.waveform.shape, waveform.shape)
        self.assertEqual(decoded.waveform.dtype, np.float32)
        self.assertAlmostEqual(decoded.duration_seconds, 0.5, places=6)
        np.testing.assert_allclose(decoded.waveform, waveform, atol=1e-6)
        meta = decoded.to_dict()
        self.assertEqual(meta["sample_count_16k"], 8_000)
        self.assertEqual(meta["decoded_via"], "soundfile")

    def test_decode_8k_stereo_resamples_and_downmixes(self) -> None:
        left = _sine(0.5, sample_rate=8_000, frequency=440.0, amplitude=0.4)
        right = _sine(0.5, sample_rate=8_000, frequency=660.0, amplitude=0.2)
        stereo = np.stack([left, right], axis=1)
        path = self.tmp / "stereo8k.wav"
        sf.write(str(path), stereo, 8_000, subtype="FLOAT")
        decoded = audio_io.decode_audio(path)
        self.assertEqual(decoded.sample_rate_hz, 16_000)
        self.assertEqual(decoded.source_sample_rate_hz, 8_000)
        self.assertEqual(decoded.source_channels, 2)
        self.assertAlmostEqual(decoded.duration_seconds, 0.5, delta=0.001)
        self.assertTrue(np.isfinite(decoded.waveform).all())
        self.assertEqual(decoded.waveform.ndim, 1)
        self.assertGreater(float(np.abs(decoded.waveform).max()), 0.05)
        # 单声道均值后重采样应与 mono_resampled 明确路径一致
        expected = audio_io.mono_resampled(stereo, 8_000, 16_000)
        np.testing.assert_allclose(decoded.waveform, expected, atol=1e-7)

    def test_short_audio_window_is_zero_padded(self) -> None:
        waveform = _sine(1.0)
        windows = audio_io.window_waveform(waveform, 16_000)
        self.assertEqual(windows.shape, (1, contracts.WINDOW_SAMPLES))
        np.testing.assert_allclose(windows[0, :16_000], waveform, atol=1e-7)
        np.testing.assert_allclose(windows[0, 16_000:], 0.0, atol=0.0)

    def test_tail_aligned_window_is_appended(self) -> None:
        waveform = _sine(4.0)  # 64,000 samples: regular start 0 only; tail start 16,000 appended
        specs = contracts.plan_windows(waveform.shape[0])
        windows = audio_io.slice_windows(waveform, specs)
        self.assertEqual([spec.start_sample for spec in specs], [0, 16_000])
        self.assertEqual(windows.shape, (2, contracts.WINDOW_SAMPLES))
        np.testing.assert_allclose(windows[0], waveform[:48_000], atol=0.0)
        np.testing.assert_allclose(windows[1], waveform[16_000:64_000], atol=0.0)
        # 重叠区域一致
        np.testing.assert_allclose(windows[0, 16_000:], windows[1, :32_000], atol=0.0)
        np.testing.assert_allclose(audio_io.window_waveform(waveform, 16_000), windows, atol=0.0)

    def test_window_waveform_resamples_input(self) -> None:
        waveform = _sine(0.25, sample_rate=8_000)
        windows = audio_io.window_waveform(waveform, 8_000)
        self.assertEqual(windows.shape, (1, 48_000))
        tail_start = int(round(0.25 * 16_000))
        self.assertGreater(int(np.count_nonzero(windows[0, :tail_start])), tail_start - 100)
        np.testing.assert_allclose(windows[0, tail_start + 50 :], 0.0, atol=1e-7)

    def test_decode_ogg_if_supported(self) -> None:
        waveform = _sine(0.6)
        path = self.tmp / "tone.ogg"
        try:
            sf.write(str(path), waveform, 16_000, format="OGG", subtype="VORBIS")
        except Exception as exc:  # libsndfile 无 OGG 编码器时跳过
            self.skipTest(f"soundfile cannot write OGG in this environment: {exc}")
        decoded = audio_io.decode_audio(path)
        self.assertEqual(decoded.sample_rate_hz, 16_000)
        self.assertAlmostEqual(decoded.duration_seconds, 0.6, delta=0.02)
        self.assertTrue(np.isfinite(decoded.waveform).all())

    def test_invalid_audio_inputs(self) -> None:
        with self.assertRaises(FileNotFoundError):
            audio_io.decode_audio(self.tmp / "missing.wav")
        with self.assertRaises(ValueError):
            audio_io.mono_resampled(np.array([], dtype=np.float32), 16_000)
        with self.assertRaises(ValueError):
            audio_io.mono_resampled(np.array([float("nan")], dtype=np.float32), 16_000)
        with self.assertRaises(ValueError):
            audio_io.slice_windows(np.zeros(10, dtype=np.float32), ())
        self.assertEqual(audio_io.frame_duration_seconds(16_000), 1.0)


if __name__ == "__main__":
    unittest.main()
