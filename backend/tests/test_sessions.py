from fastapi.testclient import TestClient
import asyncio
import pytest
from starlette.websockets import WebSocketDisconnect
from app.services.sessions import SessionManager

from app.container import container
from app.main import app


class ShortRealtimeBridge:
    async def run(self, websocket) -> None:
        await websocket.send_json({"type": "test.complete"})


@pytest.mark.parametrize('disconnect_at', ['bridge', 'close'])
def test_realtime_peer_disconnect_always_releases_session(monkeypatch, disconnect_at):
    from app.api.routes.sessions import session_realtime
    removed = []
    class Sessions:
        def get(self, session_id): return object()
        def claim(self, session_id): return True
        async def remove(self, session_id): removed.append(session_id)
    class Socket:
        query_params = {'exhibition': '1'}
        async def accept(self): pass
        async def close(self, **kwargs): raise WebSocketDisconnect(1006)
    async def exhibition(bridge, websocket):
        if disconnect_at == 'bridge': raise WebSocketDisconnect(1006)
    from types import SimpleNamespace
    monkeypatch.setattr('app.api.routes.sessions.container', SimpleNamespace(sessions=Sessions()))
    monkeypatch.setattr('app.api.routes.sessions.create_realtime_bridge', lambda *args: object())
    monkeypatch.setattr('app.api.routes.sessions.run_exhibition', exhibition)
    asyncio.run(session_realtime(Socket(), 'closing-session'))
    assert removed == ['closing-session']


def test_realtime_websocket_removes_session_when_bridge_finishes(monkeypatch) -> None:
    monkeypatch.setattr(
        "app.api.routes.sessions.create_realtime_bridge",
        lambda settings, on_activity=None: ShortRealtimeBridge(),
    )

    with TestClient(app) as client:
        session_id = client.post("/api/v1/sessions").json()["sessionId"]
        with client.websocket_connect(
            f"/api/v1/sessions/{session_id}/realtime"
        ) as websocket:
            assert websocket.receive_json() == {"type": "test.complete"}

        assert container.sessions.get(session_id) is None


def test_events_disconnect_removes_session_and_rejects_duplicate():
    with TestClient(app) as client:
        session_id = client.post('/api/v1/sessions').json()['sessionId']
        with client.websocket_connect(f'/api/v1/sessions/{session_id}/events') as ws:
            assert ws.receive_json()['type'] == 'session.ready'
            ws.receive_json()
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect(f'/api/v1/sessions/{session_id}/events'):
                    pass
            assert exc.value.code == 4409
            ws.send_json({'type': 'ping'})
            assert ws.receive_json() == {'type': 'pong'}
        assert container.sessions.get(session_id) is None


def test_unconnected_expiry_preserves_connected_sessions():
    class Avatar:
        def __init__(self): self.stopped = []
        async def start(self, session_id): pass
        async def stop(self, session_id): self.stopped.append(session_id)
    async def scenario():
        avatar = Avatar()
        manager = SessionManager(avatar)
        orphan = await manager.create()
        live = await manager.create()
        fresh = await manager.create()
        orphan.created_at -= 120
        live.created_at -= 120
        assert manager.claim(live.session_id)
        await manager.expire_unconnected()
        assert manager.get(orphan.session_id) is None
        assert manager.get(live.session_id) is live
        assert manager.get(fresh.session_id) is fresh
        assert avatar.stopped == [orphan.session_id]
    asyncio.run(scenario())


def test_failed_avatar_start_does_not_leave_session():
    class Avatar:
        async def start(self, session_id): raise RuntimeError('failed')
    async def scenario():
        manager = SessionManager(Avatar())
        with pytest.raises(RuntimeError): await manager.create()
        assert manager.active_count == 0
    asyncio.run(scenario())
