"""Small PCM helpers shared by avatar providers (stdlib only)."""

from __future__ import annotations

import sys
from array import array

TARGET_SAMPLE_RATE = 24_000


def resample_pcm16le(pcm: bytes, sample_rate: int) -> bytes:
    """Convert mono s16le PCM to 24 kHz, the rate used by both avatar stacks."""
    if len(pcm) % 2:
        pcm = pcm[:-1]
    if not pcm or sample_rate == TARGET_SAMPLE_RATE:
        return pcm
    samples = array("h")
    samples.frombytes(pcm)
    if sys.byteorder == "big":
        samples.byteswap()
    ratio = TARGET_SAMPLE_RATE / float(sample_rate or TARGET_SAMPLE_RATE)
    count = max(1, int(len(samples) * ratio))
    out = array("h")
    last = len(samples) - 1
    for index in range(count):
        position = index / ratio
        left = int(position)
        if left >= last:
            out.append(samples[last])
            continue
        fraction = position - left
        sample = samples[left] + (samples[left + 1] - samples[left]) * fraction
        out.append(max(-32768, min(32767, int(sample))))
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()
