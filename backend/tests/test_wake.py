from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from app.main import app
from app.services.wake import wake_match, canonical_greeting

@pytest.mark.parametrize('name', ['冯裕才', '杨代常', '闫大鹏', '马新强', '赵梓森', '李德仁', '潘垣'])
def test_expanded_addresses(name):
    names = ['冯裕才', '杨代常', '闫大鹏', '马新强', '赵梓森', '李德仁', '潘垣']
    titles = ['董', '老师', '总'] if name in names[:4] else ['老师', '总', '教授', '院士']
    for address in [name + '老师', name, *[name[0] + title for title in titles]]:
        for greeting in ['您好', '你好']:
            assert wake_match(address + greeting + '，请介绍自己', name)
        assert not wake_match(address + '的介绍', name)
        for other in names:
            if other != name:
                assert not wake_match(address + '您好', other)

@pytest.mark.parametrize('name,text', [
    ('马新强','马新强董事长您好'), ('闫大鹏','严大鹏董事长你好'),
    ('赵梓森','赵子森院士您好'), ('杨代常','杨待常你好'),
    ('李德仁','李德仁院士您好'), ('冯裕才','冯育才董事长您好'),
    ('潘垣','潘源院士你好'),
])
def test_names_match_only_full_greeting(name, text):
    assert wake_match(text, name)
    assert not wake_match('您好，今天天气怎么样', name)
    assert not wake_match(name + '院士的介绍', name)
    assert canonical_greeting(text, name).startswith(name)

@pytest.fixture
def wake_setup(monkeypatch):
    from app.api.routes import wake
    settings = SimpleNamespace(wake_model_path='test-model', wake_persona_name='马新强')
    state = {'owner': True, 'active': False, 'text': '马新强董事长您好，请介绍自己'}
    class Access:
        async def snapshot(self, client_id):
            return SimpleNamespace(owns_conversation=state['owner'], conversation_in_progress=state['active'])
    monkeypatch.setattr(wake, 'get_settings', lambda: settings)
    monkeypatch.setattr(wake, 'container', SimpleNamespace(access=Access()))
    monkeypatch.setattr(wake, 'make_recognizer', lambda path: object())
    monkeypatch.setattr(wake, 'recognize', lambda recognizer, data: state['text'])
    return state

def test_wake_returns_full_greeting_and_releases_slot(wake_setup):
    with TestClient(app) as client:
        for _ in range(2):
            with client.websocket_connect('/api/v1/wake/audio?clientId=owner') as ws:
                assert ws.receive_json() == {'type': 'wake.ready'}
                ws.send_bytes(bytes(3200))
                assert ws.receive_json() == {'type':'wake.detected', 'text':wake_setup['text']}
                with pytest.raises(WebSocketDisconnect) as exc: ws.receive_json()
                assert exc.value.code == 1000

@pytest.mark.parametrize('flag', ['owner', 'active'])
def test_wake_rejects_non_owner_and_active_conversation(wake_setup, flag):
    wake_setup[flag] = flag == 'active'
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect('/api/v1/wake/audio?clientId=other'): pass
        assert exc.value.code == 4403

@pytest.mark.parametrize('packet', [b'x', bytes(8194), b''], ids=['odd', 'oversize', 'empty'])
def test_wake_rejects_invalid_pcm(wake_setup, packet):
    with TestClient(app) as client:
        with client.websocket_connect('/api/v1/wake/audio?clientId=owner') as ws:
            ws.receive_json(); ws.send_bytes(packet)
            with pytest.raises(WebSocketDisconnect) as exc: ws.receive_json()
            assert exc.value.code == 4400

def test_wake_rechecks_ownership_and_ignores_nonwake(wake_setup):
    with TestClient(app) as client:
        with client.websocket_connect('/api/v1/wake/audio?clientId=owner') as ws:
            ws.receive_json()
            wake_setup['text'] = '今天天气不错'
            ws.send_bytes(bytes(3200))
            wake_setup['owner'] = False
            ws.send_bytes(bytes(3200))
            with pytest.raises(WebSocketDisconnect) as exc: ws.receive_json()
            assert exc.value.code == 4403


def test_wake_allows_a_short_pause_between_name_and_greeting(wake_setup, monkeypatch):
    texts = iter(['马新强董事长', '您好，请介绍一下自己'])
    monkeypatch.setattr('app.api.routes.wake.recognize', lambda *args: next(texts))
    with TestClient(app) as client:
        with client.websocket_connect('/api/v1/wake/audio?clientId=owner') as ws:
            ws.receive_json()
            ws.send_bytes(bytes(3200)); ws.send_bytes(bytes(3200))
            assert ws.receive_json() == {'type':'wake.detected', 'text':'马新强董事长您好，请介绍一下自己'}


@pytest.mark.parametrize('name', ['冯裕才', '杨代常', '闫大鹏', '马新强'])
def test_chairman_wake_title_and_homophones(name):
    for greeting in ['董事长您好', '董事长你好', '懂事长您好', '董事常你好', '您好']:
        assert wake_match(name + greeting, name)
    for text in [name + '院士您好', name + '董事长的介绍', '董事长您好', '李德仁董事长您好']:
        assert not wake_match(text, name)


def test_wake_rejects_duplicate_recognizer(wake_setup):
    with TestClient(app) as client:
        with client.websocket_connect('/api/v1/wake/audio?clientId=owner') as ws:
            ws.receive_json()
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect('/api/v1/wake/audio?clientId=owner'): pass
            assert exc.value.code == 4429
