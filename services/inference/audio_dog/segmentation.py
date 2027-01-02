"""候选区间切分纯函数（音频候选切分 · 2027-01-02）。

模块名：audio_dog.segmentation
职责：把逐窗映射分按 low/high 分三档；只保留 score >= low 的窗口；按覆盖间隙合并保留窗
      （可桥接短间隙）；丢弃短于 min_interval_ms 的候选；对长于 max_interval_ms 的候选在最低分
      窗口的起点/终点边界递归切开；保证同一 source+space 候选互不重叠。另提供现有窗口规划
      WindowSpec -> 整数毫秒的确定性换算（供 segment 与分数缓存校验共用）。
边界：纯计算与常量；不加载模型、不读音频/参考文件、不写缓存或数据库；不读取/解析 CSV；
      阈值是调用方传入的参数（默认 0.40/0.70 不是正式阈值），全部候选都只是候选，不自动发布。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.4/§4.5；audio_dog.segment、audio_dog.score_cache
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Mapping, Sequence

from .contracts import HOP_SAMPLES, SAMPLE_RATE_HZ, WINDOW_SAMPLES, WindowSpec


WINDOW_MS = (WINDOW_SAMPLES * 1000) // SAMPLE_RATE_HZ  # 3000
HOP_MS = (HOP_SAMPLES * 1000) // SAMPLE_RATE_HZ  # 1500
DEFAULT_LOW_THRESHOLD = 0.40
DEFAULT_HIGH_THRESHOLD = 0.70
DEFAULT_MIN_INTERVAL_MS = 3000
DEFAULT_MAX_INTERVAL_MS = 30000
DEFAULT_MAX_GAP_MS = 0

BAND_LOW = "low"
BAND_MID = "mid"
BAND_HIGH = "high"

WINDOW_BOUNDARY_RULE = (
    "overlong candidates (> max_interval_ms) are split at a boundary (start or end) of the lowest-scoring "
    "retained window inside the piece; among windows in ascending score order, boundaries that keep both "
    "pieces >= min_interval_ms are preferred; when both boundaries of the chosen window are valid, the one "
    "with the smaller |left-right| duration difference is chosen; pieces are split recursively until every "
    "piece is <= max_interval_ms"
)
GAP_RULE = (
    "retained windows (score >= low_threshold) are merged while the uncovered gap between their source-covered "
    "[start_ms, end_ms] intervals is <= max_gap_ms; because windows are 3 s long at a 1.5 s hop, adjacent retained "
    "windows overlap and merge; low-scoring windows inside a bridged gap are not included in the candidate score"
)
CANDIDATE_SCORE_RULE = (
    "candidate score = arithmetic mean of the mapped per-window scores score=(S+1)/2 of the retained windows "
    "assigned to the candidate (raw cosine stays internal to the score cache)"
)


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _require_int(value: object, name: str, *, minimum: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    if minimum is not None and value < minimum:
        raise ValueError(f"{name} must be >= {minimum}, got {value}")
    return value


def _require_finite(value: object, name: str) -> float:
    if not _is_number(value):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    return float(value)


def samples_to_ms(samples: int, *, minimum: int = 0) -> int:
    """把 16 kHz 采样点位置换算为整数毫秒（四舍五入到最近毫秒；非负）。"""
    _require_int(samples, "samples", minimum=0)
    _require_int(minimum, "minimum", minimum=0)
    milliseconds = (samples * 1000 + SAMPLE_RATE_HZ // 2) // SAMPLE_RATE_HZ
    return max(int(milliseconds), minimum)


def total_duration_ms(samples: int) -> int:
    """源音频 16 kHz 样本数对应的整数毫秒时长；极短音频至少 1 ms（保证 [start,end) 非空）。"""
    return samples_to_ms(samples, minimum=1)


@dataclass(frozen=True)
class WindowTime:
    """一个推理窗在源时间轴上的整数毫秒范围（含起点、不含终点）。

    end_ms 是源音频实际覆盖到的结束位置（短音频补零/尾部对齐窗取源结束），不是补零后的 3 s。
    """

    index: int
    start_ms: int
    end_ms: int

    def to_dict(self) -> dict[str, int]:
        return {"index": self.index, "start_ms": self.start_ms, "end_ms": self.end_ms}


def window_times_from_plan(plan: Sequence[WindowSpec]) -> tuple[WindowTime, ...]:
    """把 contracts.plan_windows 的结果换算为整数毫秒窗口范围。

    规则：起点/终点各自四舍五入到最近毫秒；终点不超过总时长；源音频极短时总时长至少 1 ms。
    由于常规窗起点严格为 1.5 s 的整数倍，常规 3 s 窗换算后仍精确为 3000 ms 宽；仅尾部对齐窗的起点
    可能带亚毫秒舍入，但终点等于总时长，因此尾部窗宽度仍为 3000 ms（源音频 < 3 s 时例外）。
    """
    if not plan:
        raise ValueError("plan must not be empty")
    times: list[WindowTime] = []
    for position, spec in enumerate(plan):
        if spec.index != position:
            raise ValueError(f"window plan index mismatch at position {position}: got {spec.index}")
        total_ms = total_duration_ms(spec.source_samples)
        start_ms = min(samples_to_ms(spec.start_sample), total_ms - 1)
        end_ms = min(max(samples_to_ms(spec.end_sample), start_ms + 1), total_ms)
        if start_ms < 0 or end_ms <= start_ms:
            raise ValueError(f"window {spec.index} has invalid millisecond range [{start_ms}, {end_ms})")
        times.append(WindowTime(index=spec.index, start_ms=int(start_ms), end_ms=int(end_ms)))
    return tuple(times)


@dataclass(frozen=True)
class WindowScore:
    """一个推理窗的映射分（score=(S+1)/2，范围 [0,1]）。"""

    index: int
    start_ms: int
    end_ms: int
    score: float


def scored_windows_from_plan(plan: Sequence[WindowSpec], scores: Sequence[float]) -> tuple[WindowScore, ...]:
    """按现有窗口规划与逐窗映射分构造输入；scores 长度必须与窗口数一致。"""
    times = window_times_from_plan(plan)
    values = list(scores)
    if len(values) != len(times):
        raise ValueError(f"expected {len(times)} window scores, got {len(values)}")
    windows: list[WindowScore] = []
    for time, value in zip(times, values):
        score = _require_finite(value, f"score[{time.index}]")
        if not 0.0 <= score <= 1.0:
            raise ValueError(f"score[{time.index}] must be in [0, 1], got {score!r}")
        windows.append(WindowScore(index=time.index, start_ms=time.start_ms, end_ms=time.end_ms, score=score))
    return tuple(windows)


@dataclass(frozen=True)
class SegmentationPolicy:
    """候选切分参数；默认 0.40/0.70 仅为待校准初值，不是正式阈值。"""

    low_threshold: float = DEFAULT_LOW_THRESHOLD
    high_threshold: float = DEFAULT_HIGH_THRESHOLD
    min_interval_ms: int = DEFAULT_MIN_INTERVAL_MS
    max_interval_ms: int = DEFAULT_MAX_INTERVAL_MS
    max_gap_ms: int = DEFAULT_MAX_GAP_MS

    def validate(self) -> "SegmentationPolicy":
        low = _require_finite(self.low_threshold, "low_threshold")
        high = _require_finite(self.high_threshold, "high_threshold")
        if not 0.0 <= low < high <= 1.0:
            raise ValueError(f"thresholds must satisfy 0 <= low < high <= 1, got low={low!r}, high={high!r}")
        _require_int(self.min_interval_ms, "min_interval_ms", minimum=1)
        _require_int(self.max_interval_ms, "max_interval_ms", minimum=WINDOW_MS)
        _require_int(self.max_gap_ms, "max_gap_ms", minimum=0)
        if self.min_interval_ms > self.max_interval_ms:
            raise ValueError(f"min_interval_ms must be <= max_interval_ms, got {self.min_interval_ms} > {self.max_interval_ms}")
        return self

    def band_for(self, score: float) -> str:
        value = _require_finite(score, "score")
        if value < float(self.low_threshold):
            return BAND_LOW
        if value < float(self.high_threshold):
            return BAND_MID
        return BAND_HIGH

    def describe(self) -> dict[str, object]:
        """输出给 API/审计用的规则摘要（与实现保持同源）。"""
        self.validate()
        return {
            "window_seconds": WINDOW_MS / 1000.0,
            "hop_seconds": HOP_MS / 1000.0,
            "low_threshold": float(self.low_threshold),
            "high_threshold": float(self.high_threshold),
            "min_interval_ms": int(self.min_interval_ms),
            "max_interval_ms": int(self.max_interval_ms),
            "max_gap_ms": int(self.max_gap_ms),
            "bands": {
                "low": "score < low_threshold (window not retained; never part of a candidate)",
                "mid": "low_threshold <= score < high_threshold",
                "high": "score >= high_threshold",
            },
            "retention_rule": "only windows with score >= low_threshold can form candidates",
            "gap_rule": GAP_RULE,
            "min_rule": "merged runs/candidates shorter than min_interval_ms are discarded",
            "split_rule": WINDOW_BOUNDARY_RULE,
            "candidate_score_rule": CANDIDATE_SCORE_RULE,
            "band_rule": "candidate.band is the band of the candidate's mean mapped score using the same low/high thresholds; it is a summary only",
            "non_overlap": "candidates within one source+space never overlap; adjacent candidates may share a boundary (end_ms == next.start_ms)",
            "window_interval": "window [start_ms, end_ms) is the source-covered range (tail-padded windows end at source end)",
            "auto_publish": False,
            "formal_thresholds": False,
            "note": "0.40/0.70 是待校准初值；全部候选仅为候选，不自动发布，也不写数据库。",
        }


@dataclass(frozen=True)
class CandidateInterval:
    """一个候选区间（同一 source+space 内互不重叠）。score 为纳入窗口映射分的均值。"""

    start_ms: int
    end_ms: int
    score: float
    band: str
    window_indices: tuple[int, ...]
    window_count: int
    band_counts: Mapping[str, int]

    @property
    def window_index_start(self) -> int:
        return self.window_indices[0]

    @property
    def window_index_end(self) -> int:
        return self.window_indices[-1]

    def to_dict(self, *, score_digits: int = 8) -> dict[str, object]:
        return {
            "start_ms": int(self.start_ms),
            "end_ms": int(self.end_ms),
            "score": round(float(self.score), score_digits),
            "band": self.band,
            "window_count": int(self.window_count),
            "window_index_start": int(self.window_index_start),
            "window_index_end": int(self.window_index_end),
            "band_counts": {BAND_MID: int(self.band_counts.get(BAND_MID, 0)), BAND_HIGH: int(self.band_counts.get(BAND_HIGH, 0))},
        }


@dataclass(frozen=True)
class _Piece:
    windows: tuple[WindowScore, ...]
    start_ms: int
    end_ms: int


@dataclass(frozen=True)
class _BoundaryOption:
    owner_index: int
    owner_score: float
    kind: str  # "start" | "end"
    cut_ms: int
    left: _Piece
    right: _Piece
    imbalance: int
    feasible: bool


def _piece_span(windows: Sequence[WindowScore], start_ms: int, end_ms: int) -> tuple[int, int]:
    """把窗口子集裁剪到当前片段范围 [start_ms, end_ms]（保留首窗起点/末窗终点，但不越界）。"""
    clipped_start = max(start_ms, windows[0].start_ms)
    clipped_end = min(end_ms, windows[-1].end_ms)
    return clipped_start, clipped_end


def _boundary_options(windows: tuple[WindowScore, ...], start_ms: int, end_ms: int, policy: SegmentationPolicy) -> list[_BoundaryOption]:
    options: list[_BoundaryOption] = []
    count = len(windows)
    for k, window in enumerate(windows):
        for kind, cut_ms, split_index in (
            ("start", window.start_ms, k),
            ("end", window.end_ms, k + 1),
        ):
            if split_index <= 0 or split_index >= count:
                continue
            if not (start_ms < cut_ms < end_ms):
                continue
            left_windows = windows[:split_index]
            right_windows = windows[split_index:]
            left_start, left_end = _piece_span(left_windows, start_ms, cut_ms)
            right_start, right_end = _piece_span(right_windows, cut_ms, end_ms)
            # 左段必须止于切点或更早（桥接间隙），右段必须始于切点或更晚；保证互不重叠且不越界。
            if left_end <= left_start or right_end <= right_start:
                continue
            if left_end > cut_ms or right_start < cut_ms:
                continue
            left = _Piece(windows=left_windows, start_ms=left_start, end_ms=left_end)
            right = _Piece(windows=right_windows, start_ms=right_start, end_ms=right_end)
            left_duration = left_end - left_start
            right_duration = right_end - right_start
            feasible = left_duration >= policy.min_interval_ms and right_duration >= policy.min_interval_ms
            options.append(
                _BoundaryOption(
                    owner_index=window.index,
                    owner_score=window.score,
                    kind=kind,
                    cut_ms=cut_ms,
                    left=left,
                    right=right,
                    imbalance=abs(left_duration - right_duration),
                    feasible=feasible,
                )
            )
    return options


def _split_overlong(windows: tuple[WindowScore, ...], start_ms: int, end_ms: int, policy: SegmentationPolicy) -> list[_Piece]:
    duration = end_ms - start_ms
    if duration <= policy.max_interval_ms:
        return [_Piece(windows=windows, start_ms=start_ms, end_ms=end_ms)] if duration >= policy.min_interval_ms else []
    if len(windows) < 2:
        # max_interval_ms >= 3000 且单个窗口覆盖不超过 3000 ms；防御性保留，避免丢失唯一窗口。
        return [_Piece(windows=windows, start_ms=start_ms, end_ms=end_ms)] if duration >= policy.min_interval_ms else []
    options = _boundary_options(windows, start_ms, end_ms, policy)
    if not options:
        return []
    # 优先不制造 <min 段的边界；同一最低分窗口的两条边界再按均衡度；最后按切点确定性排序。
    options.sort(key=lambda item: (0 if item.feasible else 1, item.owner_score, item.imbalance, item.cut_ms, 0 if item.kind == "start" else 1))
    chosen = options[0]
    pieces: list[_Piece] = []
    for side in (chosen.left, chosen.right):
        pieces.extend(_split_overlong(side.windows, side.start_ms, side.end_ms, policy))
    return pieces


def _build_candidate(piece: _Piece, policy: SegmentationPolicy) -> CandidateInterval:
    scores = [window.score for window in piece.windows]
    mean_score = sum(scores) / len(scores)
    band = policy.band_for(mean_score)
    band_counts = {BAND_MID: 0, BAND_HIGH: 0}
    for window in piece.windows:
        window_band = policy.band_for(window.score)
        if window_band == BAND_LOW:  # 保留窗理论上不可能落入 low；防御性拒绝静默错误
            raise ValueError(f"retained window {window.index} unexpectedly scored below low_threshold")
        band_counts[window_band] += 1
    return CandidateInterval(
        start_ms=int(piece.start_ms),
        end_ms=int(piece.end_ms),
        score=float(mean_score),
        band=band,
        window_indices=tuple(window.index for window in piece.windows),
        window_count=len(piece.windows),
        band_counts=band_counts,
    )


def validate_scoring_windows(windows: Sequence[WindowScore]) -> tuple[WindowScore, ...]:
    """校验逐窗输入（索引唯一、范围合法、分数有限且在 [0,1]），按 (start_ms, index) 排序返回。"""
    items = list(windows)
    seen_indices: set[int] = set()
    for window in items:
        if not isinstance(window, WindowScore):
            raise ValueError(f"windows must contain WindowScore entries, got {type(window).__name__}")
        _require_int(window.index, "window.index", minimum=0)
        _require_int(window.start_ms, "window.start_ms", minimum=0)
        _require_int(window.end_ms, "window.end_ms", minimum=1)
        if window.end_ms <= window.start_ms:
            raise ValueError(f"window {window.index} must satisfy end_ms > start_ms, got [{window.start_ms}, {window.end_ms})")
        score = _require_finite(window.score, f"window[{window.index}].score")
        if not 0.0 <= score <= 1.0:
            raise ValueError(f"window[{window.index}].score must be in [0, 1], got {score!r}")
        if window.index in seen_indices:
            raise ValueError(f"duplicate window index {window.index}")
        seen_indices.add(window.index)
    return tuple(sorted(items, key=lambda item: (item.start_ms, item.index)))


def build_candidates(windows: Sequence[WindowScore], policy: SegmentationPolicy | None = None) -> list[CandidateInterval]:
    """按固定规则把逐窗映射分合并成互不重叠的候选区间（纯函数，不做模型推理）。

    规则（与 SegmentationPolicy.describe() 同源）：
    1. score < low 的窗口不参与候选；score >= low 的窗口按起点排序；
    2. 相邻保留窗的覆盖间隙 <= max_gap_ms 时合并为一个 run（3 s 窗/1.5 s 步长下相邻窗重叠，0 间隙也合并）；
       被桥接间隙里的低分窗不计入候选分数；
    3. run 时长 < min_interval_ms 丢弃；
    4. run 时长 > max_interval_ms 时在最低分窗口的起点/终点边界递归切开（优先两侧均 >= min 的边界）；
    5. 候选分数 = 纳入窗口映射分的算术平均；band = 该均值的同一阈值分带（仅摘要）；
    6. 返回按 start_ms 升序；同一输入内绝不重叠（允许 end_ms == 下一段 start_ms）。
    """
    active = (policy or SegmentationPolicy()).validate()
    ordered = validate_scoring_windows(windows)
    if not ordered:
        return []
    low = float(active.low_threshold)
    retained = [window for window in ordered if window.score >= low]
    if not retained:
        return []

    runs: list[tuple[list[WindowScore], int, int]] = []
    current: list[WindowScore] = [retained[0]]
    run_start = retained[0].start_ms
    run_end = retained[0].end_ms
    for window in retained[1:]:
        gap = window.start_ms - run_end
        if gap <= active.max_gap_ms:
            current.append(window)
            run_end = max(run_end, window.end_ms)
        else:
            runs.append((current, run_start, run_end))
            current = [window]
            run_start = window.start_ms
            run_end = window.end_ms
    runs.append((current, run_start, run_end))

    pieces: list[_Piece] = []
    for run_windows, start_ms, end_ms in runs:
        if end_ms - start_ms < active.min_interval_ms:
            continue
        pieces.extend(_split_overlong(tuple(run_windows), start_ms, end_ms, active))

    candidates: list[CandidateInterval] = []
    for piece in pieces:
        duration = piece.end_ms - piece.start_ms
        if duration < active.min_interval_ms:
            continue
        candidates.append(_build_candidate(piece, active))

    if candidates:
        candidates.sort(key=lambda item: (item.start_ms, item.end_ms, item.window_indices[0]))
        for previous, following in zip(candidates, candidates[1:]):
            if previous.end_ms > following.start_ms:
                raise AssertionError(
                    f"internal non-overlap invariant violated: [{previous.start_ms}, {previous.end_ms}) overlaps "
                    f"[{following.start_ms}, {following.end_ms})"
                )
    return candidates


__all__ = [
    "BAND_HIGH",
    "BAND_LOW",
    "BAND_MID",
    "CANDIDATE_SCORE_RULE",
    "CandidateInterval",
    "DEFAULT_HIGH_THRESHOLD",
    "DEFAULT_LOW_THRESHOLD",
    "DEFAULT_MAX_GAP_MS",
    "DEFAULT_MAX_INTERVAL_MS",
    "DEFAULT_MIN_INTERVAL_MS",
    "GAP_RULE",
    "HOP_MS",
    "SegmentationPolicy",
    "WINDOW_BOUNDARY_RULE",
    "WINDOW_MS",
    "WindowScore",
    "WindowTime",
    "build_candidates",
    "samples_to_ms",
    "scored_windows_from_plan",
    "total_duration_ms",
    "validate_scoring_windows",
    "window_times_from_plan",
]

