"""模块：GPU 离线切片 FastAPI 服务（services/inference，离线视频切分 · 2026-12-24）

职责：接收主 Fastify API 的单段切片请求，用本机 NVIDIA CUDA/NVDEC + NVENC 对 MP4 做精确起止秒数转码并写到指定输出路径。
边界：只做媒体编码，不处理登录权限/源哈希去重/数据库写入（这些仍由 Fastify 主 API 负责）；监听 127.0.0.1 供本机调用；不建 Redis 队列。
关联：apps/api/src/media/videoSplit.ts（HTTP 调用方）、docs/adr/ADR-0013-GPU切片服务回退到services-inference.md、README.md。
"""
from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

SERVICE_DIR = Path(__file__).resolve().parent
load_dotenv(SERVICE_DIR / ".env")


def _read_gpu_id() -> int:
    raw = os.getenv("GPU_ID", "0").strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError("GPU_ID 必须是大于等于 0 的整数，例如 0") from exc
    if value < 0:
        raise RuntimeError("GPU_ID 必须是大于等于 0 的整数，例如 0")
    return value


GPU_ID = _read_gpu_id()
FFMPEG_BIN = os.getenv("FFMPEG_BIN", "ffmpeg")
CLIP_TIMEOUT_SECONDS = float(os.getenv("GPU_SPLIT_CLIP_TIMEOUT_SECONDS", "300"))
ENCODER = "h264_nvenc"
DECODER = "cuda"


class SplitClipRequest(BaseModel):
    input_path: str = Field(min_length=1)
    output_path: str = Field(min_length=1)
    start_seconds: float = Field(ge=0)
    duration_seconds: float = Field(gt=0)


app = FastAPI(title="nine-axis-label GPU split service", version="1.0.0")
# 单进程串行执行；本阶段不引入 Redis 队列，主 API 也保证同一时间只有一个活动切分任务。
_gpu_lock = asyncio.Lock()


def build_ffmpeg_args(request: SplitClipRequest) -> list[str]:
    """构造 NVDEC 解码 + NVENC 编码命令；GPU 编号来自环境变量 GPU_ID。"""
    return [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-hwaccel",
        DECODER,
        "-hwaccel_device",
        str(GPU_ID),
        "-ss",
        f"{request.start_seconds:.3f}",
        "-i",
        request.input_path,
        "-t",
        f"{request.duration_seconds:.3f}",
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-sn",
        "-dn",
        "-c:v",
        ENCODER,
        "-gpu",
        str(GPU_ID),
        "-preset",
        "p4",
        "-tune",
        "hq",
        "-rc",
        "vbr",
        "-cq",
        "23",
        "-b:v",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        request.output_path,
    ]


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "nine-axis-gpu-split",
        "gpu_id": GPU_ID,
        "encoder": ENCODER,
        "decoder": DECODER,
    }


@app.post("/api/split-clip")
async def split_clip(request: SplitClipRequest) -> dict[str, object]:
    input_path = Path(request.input_path)
    output_path = Path(request.output_path)
    if not input_path.is_file():
        raise HTTPException(status_code=400, detail="输入视频不存在")
    if input_path.suffix.lower() != ".mp4" or output_path.suffix.lower() != ".mp4":
        raise HTTPException(status_code=400, detail="输入/输出只接受 .mp4")
    if not output_path.parent.is_dir():
        raise HTTPException(status_code=400, detail="输出目录不存在（应由主 API 先创建临时目录）")
    if request.start_seconds < 0 or request.duration_seconds <= 0:
        raise HTTPException(status_code=400, detail="起止秒数不合法")

    args = build_ffmpeg_args(request)
    async with _gpu_lock:
        started = time.perf_counter()
        try:
            process = await asyncio.create_subprocess_exec(
                *args,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=500, detail=f"找不到 ffmpeg（{FFMPEG_BIN}）") from exc
        try:
            _stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=CLIP_TIMEOUT_SECONDS)
        except asyncio.TimeoutError as exc:
            process.kill()
            await process.communicate()
            raise HTTPException(status_code=504, detail=f"GPU 切片超时（>{CLIP_TIMEOUT_SECONDS:g}s）") from exc
        if process.returncode != 0:
            tail = stderr.decode("utf-8", errors="replace").strip()[-800:]
            raise HTTPException(status_code=502, detail=f"GPU 切片失败（ffmpeg 退出码 {process.returncode}）：{tail or '无错误输出'}")
        return {
            "ok": True,
            "output_path": str(output_path),
            "gpu_id": GPU_ID,
            "encoder": ENCODER,
            "decoder": DECODER,
            "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
        }
