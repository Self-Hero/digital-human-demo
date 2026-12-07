import asyncio
import time
from dataclasses import dataclass, field
from uuid import uuid4

from app.providers.contracts import AvatarEngine


@dataclass
class SessionRuntime:
    session_id: str
    client_id: str | None = None
    current_turn_id: str | None = None
    current_task: asyncio.Task[None] | None = None
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    created_at: float = field(default_factory=time.monotonic)
    connected: bool = False


class SessionManager:
    def __init__(self, avatar: AvatarEngine) -> None:
        self._avatar = avatar
        self._sessions: dict[str, SessionRuntime] = {}

    async def create(self, client_id: str | None = None) -> SessionRuntime:
        session = SessionRuntime(session_id=str(uuid4()), client_id=client_id)
        self._sessions[session.session_id] = session
        try:
            await self._avatar.start(session.session_id)
        except BaseException:
            self._sessions.pop(session.session_id, None)
            raise
        return session

    def claim(self, session_id: str) -> bool:
        session = self.get(session_id)
        if session is None or session.connected:
            return False
        session.connected = True
        return True

    async def expire_unconnected(self, timeout: float = 60.0) -> None:
        now = time.monotonic()
        for session_id, session in list(self._sessions.items()):
            if not session.connected and now - session.created_at >= timeout:
                await self.remove(session_id)

    def get(self, session_id: str) -> SessionRuntime | None:
        return self._sessions.get(session_id)

    @property
    def active_count(self) -> int:
        return len(self._sessions)

    async def interrupt(self, session: SessionRuntime) -> None:
        task = session.current_task
        if task and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        session.current_task = None

    async def remove(self, session_id: str) -> bool:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return False
        try:
            await self.interrupt(session)
        finally:
            await self._avatar.stop(session_id)
        return True

    async def close_all(self) -> None:
        for session_id in list(self._sessions):
            await self.remove(session_id)


def new_turn_id() -> str:
    return str(uuid4())
