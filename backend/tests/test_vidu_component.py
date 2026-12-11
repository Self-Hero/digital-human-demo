import asyncio
import json

import pytest
from fastapi.testclient import TestClient

from app.api.routes import avatar as avatar_routes
from app.core.config import Settings
from app.main import app
from app.providers import vidu
from app.providers.pcm import resample_pcm16le
from app.providers.vidu import (
    ViduAvatarRegistry,
    ViduAvatarSession,
    ViduAudioSink,
    ViduError,
    ViduLive,
    ViduRtcInfo,
    image_file_data_uri,
)
from app.services.conversation_access import AccessSnapshot


class FakeSocket:
    def __init__(self, acks: list[dict] | None = None) -> None:
        self.sent: list[str | bytes] = []
        self.acks = list(acks or [])
        self.closed = False
        self.incoming: asyncio.Queue[str] = asyncio.Queue()

    async def send(self, message: str | bytes) -> None:
        self.sent.append(message)

    async def recv(self) -> str:
        if self.acks:
            ack = self.acks.pop(0)
            return json.dumps(
                {
                    "type": 2,
                    "payload": {"conn_init_ack": ack},
                }
            )
        return await self.incoming.get()

    def __aiter__(self) -> "FakeSocket":
        return self

    async def __anext__(self) -> str:
        return await self.incoming.get()

    async def close(self) -> None:
        self.closed = True
        await self.incoming.put("")


def make_live() -> ViduLive:
    return ViduLive(
        live_id="123456",
        model="vidu-s3",
        client_secret="secret",
        rtc=ViduRtcInfo(
            provider="trtc",
            app_id="1400000000",
            channel_id="channel-1",
            user_id="user-1",
            token="token-1",
        ),
        created_at=0.0,
    )


def test_local_image_becomes_data_uri() -> None:
    from pathlib import Path

    image = Path("pytest-avatar-test.png")
    image.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
    try:
        uri = image_file_data_uri(str(image))
        assert uri.startswith("data:image/png;base64,")
    finally:
        image.unlink(missing_ok=True)


def test_missing_local_image_reports_clear_error() -> None:
    with pytest.raises(ViduError, match="不存在"):
        image_file_data_uri("pytest-missing-avatar.png")


def test_resample_16k_to_24k_preserves_duration() -> None:
    pcm = b"\x01\x00" * 160  # 10 ms at 16 kHz
    converted = resample_pcm16le(pcm, 16_000)
    assert len(converted) == 480  # 10 ms at 24 kHz
    assert len(converted) % 2 == 0


def test_session_sends_pcm_and_hangup(monkeypatch) -> None:
    socket = FakeSocket([{"success": True}])

    async def connect(*args, **kwargs):
        return socket

    monkeypatch.setattr(vidu.websockets, "connect", connect)
    session = ViduAvatarSession(
        Settings(_env_file=None, vidu_api_key="vda_test", vidu_audio_chunk_ms=20),
        make_live(),
    )

    async def run() -> None:
        await session.connect()
        assert session.ready
        await session.append(b"\x01\x00" * 480, "turn-1", 24_000)
        await session.send_text("你好", "turn-1")
        await session.flush(timeout=2)
        await session.close()

    asyncio.run(run())

    binary = [item for item in socket.sent if isinstance(item, bytes)]
    controls = [json.loads(item) for item in socket.sent if isinstance(item, str)]
    assert binary == [b"\x01\x00" * 480]
    assert controls[0]["type"] == 1
    assert controls[0]["payload"] == {"conn_init": {"version": 1}}
    assert any(item["type"] == 10 for item in controls)
    assert controls[-1]["type"] == 5
    assert socket.closed


def test_conn_init_retries_not_ready(monkeypatch) -> None:
    socket = FakeSocket(
        [
            {"success": False, "error_code": "NOT_READY"},
            {"success": True},
        ]
    )

    async def connect(*args, **kwargs):
        return socket

    monkeypatch.setattr(vidu.websockets, "connect", connect)
    session = ViduAvatarSession(
        Settings(_env_file=None, vidu_api_key="vda_test"),
        make_live(),
    )

    async def run() -> None:
        await session.connect()
        assert session.ready
        await session.close()

    asyncio.run(run())
    conn_inits = [
        json.loads(item)
        for item in socket.sent
        if isinstance(item, str) and json.loads(item)["type"] == 1
    ]
    assert len(conn_inits) == 2


def test_interrupt_sends_signal_and_drops_queued_audio(monkeypatch) -> None:
    socket = FakeSocket([{"success": True}])

    async def connect(*args, **kwargs):
        return socket

    monkeypatch.setattr(vidu.websockets, "connect", connect)
    session = ViduAvatarSession(
        Settings(_env_file=None, vidu_api_key="vda_test", vidu_audio_chunk_ms=20),
        make_live(),
    )

    async def run() -> None:
        await session.connect()
        await session.append(b"\x01\x00" * 9600, "turn-1", 24_000)  # 400 ms
        await session.interrupt()
        assert session._queue.empty()
        await session.close()

    asyncio.run(run())
    controls = [json.loads(item) for item in socket.sent if isinstance(item, str)]
    assert any(item["type"] == 7 for item in controls)


def test_sink_attach_rejects_unknown_live() -> None:
    registry = ViduAvatarRegistry(Settings(_env_file=None, vidu_api_key="vda_test"))
    sink = ViduAudioSink(registry)
    with pytest.raises(ViduError):
        sink.attach("missing")


def test_registry_create_posts_component_body(monkeypatch) -> None:
    captured: dict = {}
    socket = FakeSocket([{"success": True}])

    class FakeResponse:
        status_code = 200
        text = ""

        def json(self) -> dict:
            return {
                "live": {
                    "id": "987654",
                    "status": "waiting",
                    "model": "vidu-s3",
                    "trace_id": "trace-1",
                },
                "client_secret": "vls_secret",
                "managed_rtc": {
                    "provider": "trtc",
                    "app_id": "1400000000",
                    "channel_id": "channel-9",
                    "user_id": "user-9",
                    "token": "token-9",
                    "token_expire_at": "1999999999",
                },
            }

    class FakeClient:
        def __init__(self, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args) -> None:
            return None

        async def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["headers"] = headers
            captured["body"] = json
            return FakeResponse()

    async def connect(*args, **kwargs):
        return socket

    monkeypatch.setattr(vidu.httpx, "AsyncClient", FakeClient)
    monkeypatch.setattr(vidu.websockets, "connect", connect)
    settings = Settings(
        _env_file=None,
        avatar_provider="vidu",
        vidu_api_key="vda_test",
        vidu_image_uri="https://example.com/avatar.jpg",
        vidu_persona="一位讲解员",
        vidu_rtc_provider="trtc",
    )

    async def run():
        registry = ViduAvatarRegistry(settings)
        session = await registry.create()
        assert session.live.live_id == "987654"
        payload = session.live.public_payload()
        assert payload["provider"] == "trtc"
        assert "token" in payload
        assert "client_secret" not in payload
        await registry.close_all()

    asyncio.run(run())

    assert captured["url"].endswith("/live/s_avatar/component")
    assert captured["headers"]["Authorization"] == "Token vda_test"
    body = captured["body"]
    assert body["model"] == "vidu-s3"
    assert body["image_uri"] == "https://example.com/avatar.jpg"
    assert body["persona"] == "一位讲解员"
    assert body["managed_rtc"] == {"provider": "trtc", "enable_recording": False}


def test_avatar_config_and_route_guards(monkeypatch) -> None:
    monkeypatch.setattr(
        avatar_routes,
        "get_settings",
        lambda: Settings(_env_file=None, avatar_provider="vidu", vidu_api_key=""),
    )
    monkeypatch.setattr(
        avatar_routes.container.access,
        "snapshot",
        lambda *_: _ready_access(),
    )
    with TestClient(app) as client:
        config = client.get("/api/v1/avatar/config").json()
        assert config["mode"] == "vidu"
        assert config["autoConnect"] is False
        assert config["configured"] is False
        assert "VIDU_API_KEY" in config["missingSettings"]

        missing_client = client.post("/api/v1/avatar/lives", json={})
        assert missing_client.status_code == 422

        created = client.post(
            "/api/v1/avatar/lives", json={"clientId": "12345678-abcd"}
        )
        assert created.status_code == 503


async def _ready_access() -> AccessSnapshot:
    return AccessSnapshot(
        online_clients=1,
        conversation_active=True,
        conversation_in_progress=False,
        owns_conversation=True,
    )
