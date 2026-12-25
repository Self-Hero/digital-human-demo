import asyncio
import gzip
import json
from collections.abc import AsyncIterator

from app.api.routes.sessions import create_realtime_bridge
from app.core.config import Settings
from app.providers.bailian_realtime import BailianRealtimeBridge
from app.providers.doubao_legacy_protocol import (
    GZIP,
    JSON,
    MSG_WITH_EVENT,
    NO_SERIALIZATION,
    SERVER_ACK,
    SERVER_FULL_RESPONSE,
    generate_header,
    parse_response,
)
from app.providers.doubao_realtime import DoubaoRealtimeBridge


class FakeUpstream:
    def __init__(self, messages: list[bytes]) -> None:
        self._messages = messages

    def __aiter__(self) -> AsyncIterator[bytes]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[bytes]:
        for message in self._messages:
            yield message


class FakeAudioSink:
    def __init__(self) -> None:
        self.appended: list[tuple[bytes, str]] = []
        self.flush_count = 0
        self.interrupt_count = 0

    async def append(self, pcm: bytes, turn_id: str) -> None:
        self.appended.append((pcm, turn_id))

    async def flush(self) -> None:
        self.flush_count += 1

    async def interrupt(self) -> None:
        self.interrupt_count += 1


def server_message(
    *,
    event: int | None = None,
    payload: dict | bytes | None = None,
    message_type: int = SERVER_FULL_RESPONSE,
) -> bytes:
    is_audio = isinstance(payload, bytes)
    serialization = NO_SERIALIZATION if is_audio else JSON
    raw = payload if is_audio else json.dumps(payload or {}).encode()
    compressed = gzip.compress(raw)
    flags = MSG_WITH_EVENT if event is not None else 0
    frame = bytearray(
        generate_header(
            message_type=message_type,
            flags=flags,
            serialization=serialization,
            compression=GZIP,
        )
    )
    if event is not None:
        frame.extend(event.to_bytes(4, "big"))
    session_id = b"test-session"
    frame.extend(len(session_id).to_bytes(4, "big"))
    frame.extend(session_id)
    frame.extend(len(compressed).to_bytes(4, "big"))
    frame.extend(compressed)
    return bytes(frame)


def test_legacy_headers_and_session_contract() -> None:
    settings = Settings(
        _env_file=None,
        doubao_app_id="app-id",
        doubao_access_key="access-key",
        doubao_app_key="app-key",
        doubao_realtime_voice="S_clone",
        speech_rate=-15,
        doubao_character_manifest="沉稳可靠",
    )
    bridge = DoubaoRealtimeBridge(settings)

    headers = bridge._headers()
    session = bridge._session_payload()

    assert headers["X-Api-App-ID"] == "app-id"
    assert headers["X-Api-Access-Key"] == "access-key"
    assert headers["X-Api-Resource-Id"] == "volc.speech.dialog"
    assert headers["X-Api-App-Key"] == "app-key"
    assert headers["X-Api-Connect-Id"]
    assert session["tts"]["speaker"] == "S_clone"
    assert session["tts"]["audio_config"]["speech_rate"] == -15
    assert session["tts"]["audio_config"] == {
        "channel": 1,
        "format": "pcm_s16le",
        "sample_rate": 24_000,
        "speech_rate": -15,
    }
    assert session["dialog"]["character_manifest"] == "沉稳可靠"
    assert session["dialog"]["extra"]["input_mod"] == "keep_alive"


def test_binary_audio_response_is_decoded() -> None:
    pcm = b"\x01\x00\x02\x00"
    message = parse_response(
        server_message(payload=pcm, message_type=SERVER_ACK)
    )

    assert message.message_type == SERVER_ACK
    assert message.session_id == "test-session"
    assert message.payload == pcm


def test_wake_greeting_is_a_text_query_and_confirmation_is_not_assistant_speech():
    async def scenario():
        bridge = DoubaoRealtimeBridge(Settings(_env_file=None))
        events, sent = [], []
        class Browser:
            messages = iter([{'type': 'user.text', 'text': '马新强院士你好，请介绍一下自己'},
                             {'type': 'realtime.stop'}])
            async def receive_json(self):
                return next(self.messages)
        class Upstream:
            async def send(self, data):
                sent.append(data)
        async def send(event):
            events.append(event)
        sink = FakeAudioSink()
        await bridge._forward_browser(Browser(), Upstream(), send, sink)
        assert len(sent) == 1
        frame = sent[0]
        assert int.from_bytes(frame[4:8], 'big') == 501
        session_length = int.from_bytes(frame[8:12], 'big')
        payload = json.loads(gzip.decompress(frame[16 + session_length:]))
        assert payload == {'content': '马新强院士你好，请介绍一下自己'}
        assert [e['type'] for e in events] == ['turn.started', 'transcript.user', 'session.state']
        assert events[1]['text'] == payload['content']
        await bridge._forward_upstream(FakeUpstream([server_message(event=553, payload={'content': '用户问候'})]), send, sink)
        assert not any(e['type'].startswith('assistant.') for e in events)
    asyncio.run(scenario())


def test_upstream_events_are_mapped_to_browser_and_livetalking() -> None:
    received: list[dict] = []
    activity: list[bool] = []
    sink = FakeAudioSink()
    pcm = b"\x01\x00\x02\x00"

    async def on_activity(active: bool) -> None:
        activity.append(active)

    bridge = DoubaoRealtimeBridge(Settings(_env_file=None), on_activity)

    async def send(event: dict) -> None:
        received.append(event)

    upstream = FakeUpstream(
        [
            server_message(event=450),
            server_message(event=451, payload={"transcript": "你"}),
            server_message(event=459, payload={"transcript": "你好"}),
            server_message(event=550, payload={"content": "你好"}),
            server_message(payload=pcm, message_type=SERVER_ACK),
            server_message(event=359),
        ]
    )

    asyncio.run(bridge._forward_upstream(upstream, send, sink))

    event_types = [event["type"] for event in received]
    assert event_types.index('input.speech.started') < event_types.index('input.speech.stopped')
    assert event_types.index('transcript.user.partial') < event_types.index('input.speech.stopped')
    assert event_types.index('input.speech.stopped') < event_types.index('transcript.user')
    partial, final, reply = [next(e for e in received if e['type'] == kind) for kind in (
        'transcript.user.partial', 'transcript.user', 'assistant.delta',
    )]
    assert partial['text'] == '你'
    assert final['text'] == '你好'
    assert partial['turnId'] == final['turnId'] == reply['turnId']
    assert "playback.clear" in event_types
    assert "transcript.user" in event_types
    assert "assistant.delta" in event_types
    assert "assistant.done" in event_types
    assert "audio.delta" not in event_types
    assert "turn.completed" in event_types
    assert activity == [True, False]
    assert received[-1] == {"type": "session.state", "state": "idle"}
    assert len(sink.appended) == 1
    assert sink.appended[0][0] == pcm
    assert sink.appended[0][1]
    assert sink.interrupt_count == 1
    assert sink.flush_count == 1


def test_realtime_provider_can_fall_back_to_bailian() -> None:
    doubao = create_realtime_bridge(
        Settings(_env_file=None, realtime_provider="doubao")
    )
    bailian = create_realtime_bridge(
        Settings(_env_file=None, realtime_provider="bailian")
    )

    assert isinstance(doubao, DoubaoRealtimeBridge)
    assert isinstance(bailian, BailianRealtimeBridge)


def test_unknown_realtime_provider_is_rejected() -> None:
    settings = Settings(_env_file=None, realtime_provider="unknown")

    try:
        create_realtime_bridge(settings)
    except ValueError as exc:
        assert "Unsupported realtime provider" in str(exc)
    else:
        raise AssertionError("unknown realtime provider should fail")


def test_interleaved_tts_sentences_do_not_duplicate_model_deltas() -> None:
    async def scenario():
        bridge = DoubaoRealtimeBridge(Settings(_env_file=None))
        events = []
        async def send(event):
            events.append(event)
        frames = [
            (350, {"text": "好好学习 AI。"}),
            (550, {"content": "好"}), (550, {"content": "好"}),
            (351, {"text": "好好学习 AI。"}),
            (550, {"content": "学习"}), (550, {"content": " "}),
            (550, {"content": "AI。"}), (559, {}), (359, {}),
            (350, {"text": "只有语音。"}),
            (351, {"text": "只有语音。"}), (359, {}),
        ]
        sink = FakeAudioSink()
        await bridge._forward_upstream(FakeUpstream([
            server_message(event=e, payload=p) for e, p in frames
        ]), send, sink)
        assert "".join(e["delta"] for e in events if e["type"] == "assistant.delta") == "好好学习 AI。"
        assert [e["text"] for e in events if e["type"] == "assistant.done"] == ["好好学习 AI。", "只有语音。"]
        assert sink.flush_count == 2
    asyncio.run(scenario())


def test_asr_revisions_replace_hypothesis_and_reset_between_utterances() -> None:
    async def scenario():
        bridge = DoubaoRealtimeBridge(Settings(_env_file=None))
        events = []
        async def send(event):
            events.append(event)
        frames = [(450, {}),
                  (451, {"results": [{"index": 0, "text": "潘园你"}]}),
                  (451, {"results": [{"index": 0, "text": "潘园你"}]}),
                  (451, {"results": [{"index": 0, "text": "潘垣您好。", "is_interim": False}]}),
                  (451, {"results": [{"index": 1, "text": "请介绍自己。"}]}),
                  (459, {}), (359, {}), (450, {}),
                  (451, {"results": [{"index": 0, "text": "谢谢。"}]}), (459, {})]
        await bridge._forward_upstream(FakeUpstream([
            server_message(event=e, payload=p) for e, p in frames
        ]), send, FakeAudioSink())
        partials = [e for e in events if e["type"] == "transcript.user.partial"]
        finals = [e for e in events if e["type"] == "transcript.user"]
        assert [e["text"] for e in partials] == ["潘园你", "潘垣您好。", "潘垣您好。请介绍自己。", "谢谢。"]
        assert [e["text"] for e in finals] == ["潘垣您好。请介绍自己。", "谢谢。"]
        assert all(e["turnId"] == finals[0]["turnId"] for e in partials[:3])
        assert partials[3]["turnId"] == finals[1]["turnId"] != finals[0]["turnId"]
    asyncio.run(scenario())
