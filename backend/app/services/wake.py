"""CPU-only wake recognition. No microphone audio is persisted or sent to a provider."""
import array
import re
from functools import lru_cache
from pathlib import Path

NAME_SOUNDS = {
    '马新强': '马[新心欣鑫][强墙]', '闫大鹏': '[闫阎严颜言]大[鹏彭朋]',
    '赵梓森': '赵[梓子紫籽][森深]', '杨代常': '[杨扬阳][代待戴][常长昌]',
    '李德仁': '李[德得][仁人任]', '冯裕才': '冯[裕育玉宇][才材财]',
    '潘垣': '[潘攀][垣源原元园圆员]',
}

CHAIRMEN = {'冯裕才', '杨代常', '闫大鹏', '马新强'}


def wake_pattern(name: str) -> str:
    pattern = NAME_SOUNDS.get(name)
    if not pattern:
        return r'(?!)'
    title = r'[董懂]事[长常]' if name in CHAIRMEN else r'院[士仕事式]'
    surname = pattern[:pattern.index(']') + 1] if pattern.startswith('[') else pattern[0]
    short_titles = r'[董懂]|老师|总' if name in CHAIRMEN else r'老师|总|教授|院[士仕事式]'
    return rf'(?:{pattern}(?:{title}|老师)?|{surname}(?:{short_titles}))[您你]好'


def wake_match(text: str, name: str) -> bool:
    return bool(re.search(wake_pattern(name), re.sub(r'\W', '', text)))


def canonical_greeting(text: str, name: str) -> str:
    # Correct known name homophones without changing the visitor's question.
    return re.sub(NAME_SOUNDS[name], name, text, count=1)

@lru_cache(maxsize=1)
def load_model(path: str):
    import sherpa_onnx
    root = Path(path)
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(root / 'model.int8.onnx'), tokens=str(root / 'tokens.txt'),
        num_threads=2, language='zh', use_itn=True, provider='cpu',
    )

def make_recognizer(path: str):
    return WakeRecognizer(path)


class WakeRecognizer:
    def __init__(self, path: str):
        import sherpa_onnx
        self.model = load_model(path)
        config = sherpa_onnx.VadModelConfig()
        config.sample_rate = 16000
        config.silero_vad.model = str(Path(path) / 'vad-community.onnx')
        config.silero_vad.min_silence_duration = 0.6
        config.silero_vad.max_speech_duration = 12
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=30)
        self.pending = []

    def accept(self, pcm: bytes) -> str | None:
        self.pending.extend(x / 32768 for x in array.array('h', pcm))
        count = len(self.pending) // 512 * 512
        for offset in range(0, count, 512):
            self.vad.accept_waveform(self.pending[offset:offset + 512])
        del self.pending[:count]
        texts = []
        while not self.vad.empty():
            segment = self.vad.front
            stream = self.model.create_stream()
            stream.accept_waveform(16000, segment.samples)
            self.model.decode_stream(stream)
            texts.append(stream.result.text)
            self.vad.pop()
        return ''.join(texts)[:500] or None

def recognize(recognizer, pcm: bytes) -> str | None:
    return recognizer.accept(pcm)
