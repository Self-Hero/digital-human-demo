"""Probe the Vidu S3 Avatar component integration end to end.

Run from the backend directory after filling in .env:

    uv run python scripts/probe_vidu_component.py
    uv run python scripts/probe_vidu_component.py --seconds 2 --keep-open

The script creates one managed-RTC live, waits for conn_init_ack, sends a short
tone as 24 kHz PCM, sends a reply text, then hangs up.  It verifies the backend
half of the chain; open the printed RTC room with the browser UI for video.
"""

from __future__ import annotations

import argparse
import asyncio
import math
import struct
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings  # noqa: E402
from app.providers.vidu import (  # noqa: E402
    VIDU_SAMPLE_RATE,
    ViduAvatarRegistry,
    ViduError,
)


def make_tone(seconds: float, frequency: float = 440.0) -> bytes:
    frames = max(1, int(VIDU_SAMPLE_RATE * seconds))
    amplitude = int(0.18 * 32767)
    samples = (
        int(amplitude * math.sin(2 * math.pi * frequency * index / VIDU_SAMPLE_RATE))
        for index in range(frames)
    )
    return b"".join(struct.pack("<h", sample) for sample in samples)


async def run(args: argparse.Namespace) -> int:
    settings = Settings(_env_file=".env")
    registry = ViduAvatarRegistry(settings)
    missing = registry.missing_settings()
    if missing:
        print("缺少配置：" + "、".join(missing))
        return 2
    started = time.perf_counter()
    session = None
    try:
        session = await registry.create(args.avatar_id)
        elapsed = int((time.perf_counter() - started) * 1000)
        print(f"live ready in {elapsed} ms")
        print(f"  live_id   {session.live.live_id}")
        print(f"  model     {session.live.model}")
        print(f"  resolution {session.live.resolution}")
        print(f"  rtc       {session.live.rtc.provider}")
        print(f"  channel   {session.live.rtc.channel_id}")
        print(f"  expires   {session.live.rtc.expires_at or '-'}")
        print(f"  token     {session.live.rtc.token[:12]}... (not printed in full)")

        pcm = make_tone(args.seconds)
        print(f"sending {len(pcm)} bytes / {len(pcm) / 48000:.2f}s of 24 kHz PCM")
        await session.send_text(args.text, "probe-turn")
        await session.append(pcm, "probe-turn", VIDU_SAMPLE_RATE)
        await session.flush(timeout=args.seconds + 5)
        print("pcm flushed")
        if args.keep_open:
            print("keeping the live open; press Ctrl+C to hang up")
            await asyncio.sleep(args.keep_open)
        return 0
    except ViduError as exc:
        print(f"Vidu error: {exc}")
        if exc.trace_id:
            print(f"  trace_id: {exc.trace_id}")
        return 1
    finally:
        if session is not None:
            await session.close("probe_done")
        await registry.close_all()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--avatar-id", default=None, help="frontend persona key")
    parser.add_argument("--seconds", type=float, default=1.5)
    parser.add_argument("--text", default="你好，这是一次 Vidu 组件版连通性测试。")
    parser.add_argument(
        "--keep-open",
        type=float,
        default=0,
        help="seconds to keep the live open after sending audio",
    )
    return asyncio.run(run(parser.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
