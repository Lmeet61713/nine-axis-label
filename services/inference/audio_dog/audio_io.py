"""音频解码、单声道 16 kHz 重采样与固定窗切片（音频 Phase 0）。

模块名：audio_dog.audio_io
职责：把 WAV/FLAC/OGG 及 MP4/MP3 等容器解码为 16 kHz 单声道 float32 波形，并按契约切出推理窗。
边界：只做本地文件解码与数组处理；不加载模型、不访问数据库/网络、不改写源文件。
     PyAV 分支的“优先 ffmpeg、不可用时回退 PyAV”思路沿用上游 pet_voice/audio.py（源文件未改），
     此处直接使用 PyAV 解码以保证不依赖外部 ffmpeg 可执行文件。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.1/§4.2；audio_dog.contracts
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import math

import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as audio_functional

from .contracts import (
    HOP_SAMPLES,
    SAMPLE_RATE_HZ,
    WINDOW_SAMPLES,
    WindowSpec,
    plan_windows,
)


# 可用 soundfile 直接解码的格式；其余交给 PyAV（自带 FFmpeg 库）。
SOUNDFILE_SUFFIXES = {".wav", ".flac", ".ogg", ".aiff", ".aif"}
MEDIA_SUFFIXES = {
    ".wav", ".flac", ".ogg", ".aiff", ".aif", ".mp3", ".m4a", ".aac",
    ".mp4", ".mov", ".mkv", ".webm", ".avi",
}


class AudioDecodeError(ValueError):
    """音频/视频容器无法解码为 16 kHz 单声道波形。"""


@dataclass(frozen=True)
class DecodedAudio:
    """解码结果与源文件元数据；``waveform`` 始终为 16 kHz 单声道 float32。"""

    path: str
    waveform: np.ndarray
    sample_rate_hz: int
    source_sample_rate_hz: int
    source_channels: int
    container: str
    decoded_via: str
    source_duration_seconds: float | None
    container_duration_seconds: float | None
    audio_stream_duration_seconds: float | None

    @property
    def num_samples(self) -> int:
        return int(self.waveform.shape[0])

    @property
    def duration_seconds(self) -> float:
        return self.num_samples / SAMPLE_RATE_HZ

    def to_dict(self) -> dict:
        return {
            "path": self.path,
            "decoded_via": self.decoded_via,
            "container": self.container,
            "source_sample_rate_hz": self.source_sample_rate_hz,
            "source_channels": self.source_channels,
            "source_duration_seconds": None if self.source_duration_seconds is None else round(self.source_duration_seconds, 6),
            "container_duration_seconds": None if self.container_duration_seconds is None else round(self.container_duration_seconds, 6),
            "audio_stream_duration_seconds": None if self.audio_stream_duration_seconds is None else round(self.audio_stream_duration_seconds, 6),
            "decoded_duration_seconds": round(self.duration_seconds, 6),
            "sample_count_16k": self.num_samples,
        }


def mono_resampled(waveform: np.ndarray, sample_rate: int, target_sample_rate: int = SAMPLE_RATE_HZ) -> np.ndarray:
    """返回有限、单声道、指定采样率的 float32 波形（多声道按帧求均值）。

    与上游 ``pet_voice.audio.mono_resampled`` 保持相同语义与校验。
    """
    if isinstance(sample_rate, bool) or not isinstance(sample_rate, (int, np.integer)) or sample_rate <= 0:
        raise ValueError("sample_rate must be a positive integer")
    if isinstance(target_sample_rate, bool) or not isinstance(target_sample_rate, (int, np.integer)) or target_sample_rate <= 0:
        raise ValueError("target_sample_rate must be a positive integer")
    data = np.asarray(waveform, dtype=np.float32)
    if data.ndim == 2:
        data = data.mean(axis=1)
    if data.ndim != 1:
        raise ValueError(f"waveform must be one-dimensional or frame-major multichannel audio, got {data.shape}")
    if data.size == 0:
        raise ValueError("audio waveform is empty")
    if not np.isfinite(data).all():
        raise ValueError("audio waveform must contain only finite samples")
    if int(sample_rate) != int(target_sample_rate):
        tensor = torch.from_numpy(np.ascontiguousarray(data))
        data = audio_functional.resample(tensor, int(sample_rate), int(target_sample_rate)).numpy()
    return np.ascontiguousarray(data, dtype=np.float32)


def slice_windows(waveform: np.ndarray, specs: tuple[WindowSpec, ...]) -> np.ndarray:
    """按窗口规划切出 (n_windows, window_samples) float32 矩阵；不足窗长的部分右侧补零。"""
    data = np.asarray(waveform, dtype=np.float32)
    if data.ndim != 1 or data.size == 0:
        raise ValueError(f"waveform must be a non-empty 1-D array, got shape {data.shape}")
    if not np.isfinite(data).all():
        raise ValueError("waveform must contain only finite samples")
    if not specs:
        raise ValueError("specs must not be empty")
    window_samples = specs[0].window_samples
    out = np.zeros((len(specs), window_samples), dtype=np.float32)
    for row, spec in enumerate(specs):
        if spec.start_sample < 0 or spec.end_sample > data.shape[0] or spec.end_sample < spec.start_sample:
            raise ValueError(f"window spec {spec.index} is outside waveform bounds")
        chunk = data[spec.start_sample : spec.end_sample]
        if chunk.shape[0] > window_samples:
            raise ValueError(f"window spec {spec.index} exceeds window_samples")
        out[row, : chunk.shape[0]] = chunk
    return out


def window_waveform(
    waveform: np.ndarray,
    sample_rate: int = SAMPLE_RATE_HZ,
    window_samples: int = WINDOW_SAMPLES,
    hop_samples: int = HOP_SAMPLES,
) -> np.ndarray:
    """重采样到 16 kHz 后按 3 s 窗/1.5 s 步长切窗（短音频补零、追加尾部对齐窗）。

    上游 ``pet_voice.audio.window_waveform`` 的等价实现，便于对拍与单元测试。
    """
    data = mono_resampled(waveform, sample_rate, SAMPLE_RATE_HZ)
    specs = plan_windows(len(data), window_samples=window_samples, hop_samples=hop_samples)
    return slice_windows(data, specs)


def _decode_with_pyav(path: Path) -> DecodedAudio:
    try:
        import av
    except ImportError as exc:  # pragma: no cover - 依赖缺失时给出明确错误
        raise AudioDecodeError("PyAV is required to decode this container; install requirements-audio.txt") from exc

    target_rate = SAMPLE_RATE_HZ
    try:
        with av.open(str(path)) as container:
            stream = next((item for item in container.streams if item.type == "audio"), None)
            if stream is None:
                raise AudioDecodeError(f"file contains no audio stream: {path}")
            context = stream.codec_context
            source_rate = int(getattr(context, "sample_rate", 0) or 0)
            source_channels = int(getattr(context, "channels", 0) or 0)
            codec_name = str(getattr(context, "name", "") or "unknown")
            container_duration = None
            if container.duration is not None:
                container_duration = float(container.duration) / 1_000_000.0
            stream_duration = None
            if stream.duration is not None and stream.time_base is not None:
                stream_duration = float(stream.duration * stream.time_base)
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=target_rate)
            chunks: list[np.ndarray] = []
            for frame in container.decode(stream):
                chunks.extend(output.to_ndarray().reshape(-1) for output in resampler.resample(frame))
            chunks.extend(output.to_ndarray().reshape(-1) for output in resampler.resample(None))
    except AudioDecodeError:
        raise
    except Exception as exc:  # PyAV 抛出多种 av.error.*，统一为可读错误
        raise AudioDecodeError(f"PyAV could not decode {path}: {exc}") from exc
    if not chunks:
        raise AudioDecodeError(f"decoded audio is empty: {path}")
    waveform = np.ascontiguousarray(np.concatenate(chunks), dtype=np.float32)
    if waveform.size == 0 or not np.isfinite(waveform).all():
        raise AudioDecodeError(f"decoded audio is empty or non-finite: {path}")
    return DecodedAudio(
        path=str(path),
        waveform=waveform,
        sample_rate_hz=target_rate,
        source_sample_rate_hz=source_rate,
        source_channels=source_channels,
        container=f"{container.format.name}/{codec_name}",
        decoded_via="pyav",
        source_duration_seconds=(waveform.shape[0] / target_rate) if source_rate else None,
        container_duration_seconds=container_duration,
        audio_stream_duration_seconds=stream_duration,
    )


def decode_audio(path: str | Path, target_sample_rate: int = SAMPLE_RATE_HZ) -> DecodedAudio:
    """解码本地音频/视频为 16 kHz 单声道 float32 波形，并返回源文件元数据。

    - WAV/FLAC/OGG/AIFF 优先用 SoundFile；失败时回退 PyAV；
    - 其余容器（MP4/M4A/MP3/AAC 等）使用 PyAV（内置 FFmpeg 解码器）；
    - 源多声道按帧求均值转单声道，再用 torchaudio 重采样到 16 kHz。
    """
    audio_path = Path(path)
    if not audio_path.is_file():
        raise FileNotFoundError(f"input file does not exist: {audio_path}")
    suffix = audio_path.suffix.lower()
    if suffix in SOUNDFILE_SUFFIXES:
        try:
            data, sample_rate = sf.read(str(audio_path), dtype="float32", always_2d=True)
        except Exception as exc:  # 交给 PyAV 再试一次
            try:
                return _decode_with_pyav(audio_path)
            except AudioDecodeError as pyav_exc:
                raise AudioDecodeError(f"could not decode {audio_path}: soundfile: {exc}; {pyav_exc}") from pyav_exc
        if data.size == 0:
            raise AudioDecodeError(f"decoded audio is empty: {audio_path}")
        channels = int(data.shape[1])
        frames = int(data.shape[0])
        waveform = mono_resampled(data, int(sample_rate), int(target_sample_rate))
        duration = frames / int(sample_rate)
        return DecodedAudio(
            path=str(audio_path),
            waveform=waveform,
            sample_rate_hz=int(target_sample_rate),
            source_sample_rate_hz=int(sample_rate),
            source_channels=channels,
            container=suffix.lstrip("."),
            decoded_via="soundfile",
            source_duration_seconds=duration,
            container_duration_seconds=duration,
            audio_stream_duration_seconds=duration,
        )
    decoded = _decode_with_pyav(audio_path)
    if decoded.sample_rate_hz != target_sample_rate:  # 防御：PyAV 已按目标采样率重采样
        decoded = DecodedAudio(**{**decoded.__dict__, "waveform": mono_resampled(decoded.waveform, decoded.sample_rate_hz, target_sample_rate), "sample_rate_hz": target_sample_rate})
    return decoded


def frame_duration_seconds(samples: int) -> float:
    """16 kHz 样本数对应的秒数。"""
    if isinstance(samples, bool) or not isinstance(samples, (int, np.integer)) or samples < 0:
        raise ValueError("samples must be a non-negative integer")
    return float(samples) / SAMPLE_RATE_HZ


__all__ = [
    "AudioDecodeError",
    "DecodedAudio",
    "MEDIA_SUFFIXES",
    "SOUNDFILE_SUFFIXES",
    "decode_audio",
    "frame_duration_seconds",
    "mono_resampled",
    "slice_windows",
    "window_waveform",
]
