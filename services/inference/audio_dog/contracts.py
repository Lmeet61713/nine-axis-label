"""音频狗声推理契约（音频 Phase 0 模型相似度实验）。

模块名：audio_dog.contracts
职责：定义采样率、窗长/步长、标签顺序、预处理契约、活跃狗头版本、嵌入空间标识与纯函数窗口规划。
边界：只含不可变常量、数据类与纯计算；不加载权重、不读写模型/音频文件、不访问数据库或网络。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3/§4.7；docs/音频Phase0-模型相似度实验.md
"""

from __future__ import annotations

from dataclasses import dataclass


# --- 预处理契约（与模型包 config/deployment.json 保持一致） ---
SAMPLE_RATE_HZ = 16_000
WINDOW_SECONDS = 3.0
HOP_SECONDS = 1.5
WINDOW_SAMPLES = 48_000  # 3 s * 16 kHz
HOP_SAMPLES = 24_000  # 1.5 s * 16 kHz
FEATURE_DIM = 768
PREPROCESSING_CONTRACT = "beats-16khz-mono-3s-hop1.5-v1"
PACKAGE_NAME = "pet_voice_dual_4class_20261010"

# --- 当前 registry 活跃狗头（见 model_data/audio_model/config/model_registry.json） ---
ACTIVE_DOG_VERSION = "dog-v2-beats6-20261209"
ACTIVE_DOG_HEAD_TYPE = "tuned_linear"
ACTIVE_DOG_FOLD_COUNT = 1
ACTIVE_DOG_TAIL_LAYERS = 6

# --- 标签顺序（以 deployment/manifest 为权威，代码仅作校验期望） ---
DOG_LABELS = ("bark", "growl", "whine", "acute")
DOG_LABELS_ZH = {"bark": "犬吠", "growl": "低吼", "whine": "呜咽", "acute": "尖细叫声"}
SPECIES_LABELS = ("cat", "dog", "neg")
SPECIES_LABELS_ZH = {"cat": "猫叫", "dog": "狗叫", "neg": "负样本"}
ANIMAL_LABELS = ("animal", "non_animal")
ANIMAL_LABELS_ZH = {"animal": "动物声", "non_animal": "非动物声"}

# --- 两个 768 维空间不同，禁止混用；Phase 0 临时版本标识，选定后需冻结并写入策略版本 ---
BASE_EMBEDDING_ID = "beats-as2m-frozen-12l-mean-768-v1"
TUNED_EMBEDDING_ID = "dog-v2-beats6-tuned-12l-mean-768-v1"
EMBEDDING_DIM = FEATURE_DIM
# segment 的 embedding-only 前向/评分口径版本；前向代码或窗口换算语义变化时递增，用于分数缓存失效。
EMBEDDING_ONLY_PIPELINE_VERSION = "audio-dog-embedding-only-v1"


@dataclass(frozen=True)
class WindowSpec:
    """一个推理窗在源音频时间轴上的位置与补齐信息。

    ``start_sample``/``end_sample`` 是源 16 kHz 波形上实际覆盖的范围（左闭右开）；
    ``window_samples`` 固定为 3 秒；源音频不足 3 秒或尾部对齐窗可能不足 3 秒，
    实际送入模型前在右侧补零到 ``window_samples``。
    """

    index: int
    start_sample: int
    end_sample: int
    window_samples: int
    source_samples: int
    tail_aligned: bool
    appended_tail: bool

    @property
    def start_seconds(self) -> float:
        return self.start_sample / SAMPLE_RATE_HZ

    @property
    def source_end_seconds(self) -> float:
        return self.end_sample / SAMPLE_RATE_HZ

    @property
    def window_end_seconds(self) -> float:
        return (self.start_sample + self.window_samples) / SAMPLE_RATE_HZ

    @property
    def source_covered_samples(self) -> int:
        return self.end_sample - self.start_sample

    @property
    def zero_padded_samples(self) -> int:
        return self.window_samples - self.source_covered_samples

    @property
    def zero_padded_seconds(self) -> float:
        return self.zero_padded_samples / SAMPLE_RATE_HZ

    def to_dict(self) -> dict:
        return {
            "index": self.index,
            "start_seconds": round(self.start_seconds, 6),
            "source_end_seconds": round(self.source_end_seconds, 6),
            "window_end_seconds": round(self.window_end_seconds, 6),
            "start_sample": self.start_sample,
            "end_sample": self.end_sample,
            "zero_padded_seconds": round(self.zero_padded_seconds, 6),
            "tail_aligned": self.tail_aligned,
            "appended_tail": self.appended_tail,
        }


def _positive_int(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive integer, got {value!r}")
    return value


def plan_windows(
    num_samples: int,
    *,
    window_samples: int = WINDOW_SAMPLES,
    hop_samples: int = HOP_SAMPLES,
) -> tuple[WindowSpec, ...]:
    """按与上游模型包一致的规则规划 3 s 窗：1.5 s 步长、短音频补零、追加尾部对齐窗。

    规则复刻自上游 ``pet_voice.audio.window_waveform``（不改源文件）：

    1. 若源样本数 < 窗长：只产生 1 个窗口，起点 0，右侧补零到窗长；
    2. 否则从 0 起按步长取窗，直到 ``start + window <= num_samples``；
    3. 若最后一个常规窗起点不等于 ``num_samples - window``，追加一个尾部对齐窗。

    注意：当尾部恰好与常规窗对齐时不会产生重复窗；返回的坐标均为 16 kHz 样本。
    """
    _positive_int(num_samples, "num_samples")
    _positive_int(window_samples, "window_samples")
    _positive_int(hop_samples, "hop_samples")
    if num_samples < window_samples:
        return (
            WindowSpec(
                index=0,
                start_sample=0,
                end_sample=num_samples,
                window_samples=window_samples,
                source_samples=num_samples,
                tail_aligned=False,
                appended_tail=False,
            ),
        )

    tail_start = num_samples - window_samples
    starts = list(range(0, tail_start + 1, hop_samples))
    appended = starts[-1] != tail_start
    if appended:
        starts.append(tail_start)
    return tuple(
        WindowSpec(
            index=index,
            start_sample=start,
            end_sample=start + window_samples,
            window_samples=window_samples,
            source_samples=num_samples,
            tail_aligned=start == tail_start,
            appended_tail=appended and start == tail_start,
        )
        for index, start in enumerate(starts)
    )


def window_count(num_samples: int) -> int:
    """返回 16 kHz 单声道样本数对应的窗口数（不构造窗口）。"""
    return len(plan_windows(num_samples))


def duration_to_samples(duration_seconds: float) -> int:
    """把秒数换算为 16 kHz 样本数（四舍五入，非负）。"""
    if isinstance(duration_seconds, bool) or not isinstance(duration_seconds, (int, float)):
        raise ValueError(f"duration_seconds must be numeric, got {duration_seconds!r}")
    if duration_seconds < 0:
        raise ValueError("duration_seconds must be non-negative")
    return int(round(float(duration_seconds) * SAMPLE_RATE_HZ))


__all__ = [
    "ACTIVE_DOG_FOLD_COUNT",
    "ACTIVE_DOG_HEAD_TYPE",
    "ACTIVE_DOG_TAIL_LAYERS",
    "ACTIVE_DOG_VERSION",
    "ANIMAL_LABELS",
    "ANIMAL_LABELS_ZH",
    "BASE_EMBEDDING_ID",
    "DOG_LABELS",
    "DOG_LABELS_ZH",
    "EMBEDDING_DIM",
    "EMBEDDING_ONLY_PIPELINE_VERSION",
    "FEATURE_DIM",
    "HOP_SAMPLES",
    "HOP_SECONDS",
    "PACKAGE_NAME",
    "PREPROCESSING_CONTRACT",
    "SAMPLE_RATE_HZ",
    "SPECIES_LABELS",
    "SPECIES_LABELS_ZH",
    "TUNED_EMBEDDING_ID",
    "WINDOW_SAMPLES",
    "WINDOW_SECONDS",
    "WindowSpec",
    "duration_to_samples",
    "plan_windows",
    "window_count",
]
