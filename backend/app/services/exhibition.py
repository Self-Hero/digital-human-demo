"""Keep avatar ownership separate from a visitor's speech conversation."""
import asyncio
import time


class ExhibitionSocket:
    def __init__(self, browser, *, idle_seconds=60.0, clock=time.monotonic):
        self.browser = browser
        self.clock = clock
        self.idle_seconds = idle_seconds
        self.active = False
        self.last_voice = clock()
        self.user_speaking = False
        self.responding = False
        self.playing = False
        self.playback_updated = 0.0
        self.stop_requested = asyncio.Event()
        self.send_lock = asyncio.Lock()

    async def receive_json(self):
        while True:
            message = await self.browser.receive_json()
            kind = message.get('type')
            if kind == 'conversation.start':
                if not self.active and not self.stop_requested.is_set():
                    self.active = True
                    self.last_voice = self.clock()
                    text = message.get('text')
                    if isinstance(text, str) and text.strip():
                        return {'type': 'user.text', 'text': text.strip()[:2000]}
                continue
            if kind == 'conversation.stop':
                self.active = False
                self.stop_requested.set()
                continue
            if kind == 'playback.state':
                self.playing = message.get('playing') is True
                self.playback_updated = self.clock()
                continue
            if kind in {'input_audio.append', 'user.text'} and not self.active:
                continue
            return message

    async def send_json(self, event):
        if self.active:
            kind = event.get('type')
            if kind in {'input.speech.started', 'input.speech.stopped', 'transcript.user'}:
                self.last_voice = self.clock()
                if kind != 'transcript.user':
                    self.user_speaking = kind == 'input.speech.started'
            elif kind == 'session.state':
                self.responding = event.get('state') in {'thinking', 'speaking'}
        async with self.send_lock:
            await self.browser.send_json(event)

    def idle_expired(self):
        playback_pending = self.playing and self.clock() - self.playback_updated < 10
        return (self.active and self.clock() - self.last_voice >= self.idle_seconds
                and not self.user_speaking and not self.responding and not playback_pending)

    async def wait_for_sleep(self):
        while not self.stop_requested.is_set():
            if self.idle_expired():
                return 'idle'
            try:
                await asyncio.wait_for(self.stop_requested.wait(), timeout=1)
            except TimeoutError:
                pass
        return 'ended'


async def run_exhibition(bridge, browser, *, idle_seconds=None):
    if idle_seconds is None:
        from app.core.config import get_settings

        idle_seconds = get_settings().realtime_idle_seconds
    try:
        socket = ExhibitionSocket(browser, idle_seconds=idle_seconds)
    except TypeError:
        # Keep compatibility with test or custom socket subclasses using the old constructor.
        socket = ExhibitionSocket(browser)
    provider = asyncio.create_task(bridge.run(socket))
    idle = asyncio.create_task(socket.wait_for_sleep())
    try:
        done, _ = await asyncio.wait({provider, idle}, return_when=asyncio.FIRST_COMPLETED)
        if idle in done:
            # Finish the old audio sink before allowing a new visitor to wake.
            provider.cancel()
            await asyncio.gather(provider, return_exceptions=True)
            await socket.send_json({'type': 'conversation.sleep', 'reason': idle.result()})
        else:
            await provider
    finally:
        for task in (provider, idle):
            if not task.done():
                task.cancel()
        await asyncio.gather(provider, idle, return_exceptions=True)
