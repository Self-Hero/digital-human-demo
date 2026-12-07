import asyncio

from app.services.exhibition import ExhibitionSocket, run_exhibition


class Browser:
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.events = []

    async def receive_json(self):
        return await self.incoming.get()

    async def send_json(self, event):
        self.events.append(event)


def test_wake_forwards_full_greeting_once_and_filters_standby_text():
    async def scenario():
        browser = Browser()
        socket = ExhibitionSocket(browser)
        for message in [{'type': 'user.text', 'text': 'not awake'},
                        {'type': 'conversation.start', 'text': ' 马新强院士你好，请介绍自己 '},
                        {'type': 'conversation.start', 'text': 'duplicate'},
                        {'type': 'input_audio.append', 'audio': 'next question'}]:
            await browser.incoming.put(message)
        assert await socket.receive_json() == {'type': 'user.text', 'text': '马新强院士你好，请介绍自己'}
        assert await socket.receive_json() == {'type': 'input_audio.append', 'audio': 'next question'}
    asyncio.run(scenario())


def test_idle_uses_user_voice_not_audio_packets_and_waits_for_reply_and_playback():
    async def scenario():
        now = [100.0]
        browser = Browser()
        socket = ExhibitionSocket(browser, clock=lambda: now[0])
        now[0] += 500
        assert not socket.idle_expired()  # Preconnected standby has no visitor timer.
        for message in [{'type': 'input_audio.append', 'audio': 'discard'},
                        {'type': 'conversation.start'}, {'type': 'input_audio.append', 'audio': 'forward'}]:
            await browser.incoming.put(message)
        assert (await socket.receive_json())['audio'] == 'forward'
        now[0] += 59
        assert not socket.idle_expired()
        await socket.send_json({'type': 'input.speech.started'})
        now[0] += 61
        assert not socket.idle_expired()
        await socket.send_json({'type': 'input.speech.stopped'})
        await socket.send_json({'type': 'session.state', 'state': 'thinking'})
        now[0] += 61
        assert not socket.idle_expired()
        await socket.send_json({'type': 'session.state', 'state': 'idle'})
        await browser.incoming.put({'type': 'playback.state', 'playing': True})
        await browser.incoming.put({'type': 'ping'})
        assert await socket.receive_json() == {'type': 'ping'}
        assert not socket.idle_expired()
        await browser.incoming.put({'type': 'playback.state', 'playing': False})
        await browser.incoming.put({'type': 'input_audio.append', 'audio': 'silence'})
        await socket.receive_json()
        assert socket.idle_expired()  # Silence packets did not extend the deadline.
    asyncio.run(scenario())


def test_stop_cleans_provider_before_sleep_event_without_closing_avatar():
    async def scenario():
        browser = Browser()

        class Bridge:
            cleaned = False

            async def run(self, socket):
                try:
                    while True:
                        await socket.receive_json()
                finally:
                    self.cleaned = True
                    browser.events.append({'type': 'provider.cleaned'})

        bridge = Bridge()
        await browser.incoming.put({'type': 'conversation.start'})
        await browser.incoming.put({'type': 'conversation.stop'})
        await asyncio.wait_for(run_exhibition(bridge, browser), 2)
        assert bridge.cleaned
        assert browser.events == [{'type': 'provider.cleaned'}, {'type': 'conversation.sleep', 'reason': 'ended'}]
    asyncio.run(scenario())


def test_abandoned_playback_report_does_not_hold_session_forever():
    now = [1.0]
    socket = ExhibitionSocket(Browser(), clock=lambda: now[0])
    socket.active = True
    socket.playing = True
    socket.playback_updated = 1.0
    now[0] = 100.0
    assert socket.idle_expired()


def test_watchdog_expires_without_any_browser_timer(monkeypatch):
    async def scenario():
        browser = Browser()
        class FastSocket(ExhibitionSocket):
            def __init__(self, browser):
                super().__init__(browser, idle_seconds=0.01)
        class Bridge:
            async def run(self, socket):
                while True:
                    await socket.receive_json()
        monkeypatch.setattr('app.services.exhibition.ExhibitionSocket', FastSocket)
        await browser.incoming.put({'type': 'conversation.start'})
        await asyncio.wait_for(run_exhibition(Bridge(), browser), 2)
        assert browser.events == [{'type': 'conversation.sleep', 'reason': 'idle'}]
    asyncio.run(scenario())
