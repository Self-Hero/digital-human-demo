import asyncio
import logging
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.container import container
from app.core.config import get_settings
from app.services.wake import NAME_SOUNDS, make_recognizer, recognize, wake_match, canonical_greeting

router = APIRouter(prefix='/wake', tags=['wake'])
_busy = False

@router.get('/config')
async def config():
    settings = get_settings()
    return {'mode': 'local' if settings.wake_model_path and settings.wake_persona_name in NAME_SOUNDS else 'browser'}

@router.websocket('/audio')
async def audio(websocket: WebSocket):
    global _busy
    settings = get_settings()
    client_id = websocket.query_params.get('clientId', '')
    if not settings.wake_model_path or settings.wake_persona_name not in NAME_SOUNDS:
        await websocket.close(code=4404); return
    snapshot = await container.access.snapshot(client_id)
    if not snapshot.owns_conversation or snapshot.conversation_in_progress:
        await websocket.close(code=4403); return
    if _busy:
        await websocket.close(code=4429); return
    _busy = True
    try:
        await websocket.accept()
        recognizer = await asyncio.to_thread(make_recognizer, settings.wake_model_path)
        await websocket.send_json({'type': 'wake.ready'})
        allowance, checked = 64000.0, time.monotonic()
        previous, previous_at = '', 0.0
        while True:
            packet = await asyncio.wait_for(websocket.receive(), timeout=15)
            if packet['type'] == 'websocket.disconnect': break
            data = packet.get('bytes')
            now = time.monotonic()
            allowance = min(64000.0, allowance + (now - checked) * 36000)
            checked = now
            if not data or len(data) > 8192 or len(data) % 2 or len(data) > allowance:
                await websocket.close(code=4400); break
            allowance -= len(data)
            snapshot = await container.access.snapshot(client_id)
            if not snapshot.owns_conversation or snapshot.conversation_in_progress:
                await websocket.close(code=4403); break
            text = await asyncio.to_thread(recognize, recognizer, data)
            if text:
                candidate = text
                if not wake_match(candidate, settings.wake_persona_name) and time.monotonic() - previous_at < 3:
                    candidate = (previous + text)[-500:]
                if wake_match(candidate, settings.wake_persona_name):
                    await websocket.send_json({'type': 'wake.detected', 'text': canonical_greeting(candidate, settings.wake_persona_name)})
                    await websocket.close(code=1000); break
                previous, previous_at = text, time.monotonic()
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except Exception:
        logging.getLogger(__name__).exception('Local wake recognition failed')
        try: await websocket.close(code=1011)
        except (RuntimeError, WebSocketDisconnect): pass
    finally:
        _busy = False
