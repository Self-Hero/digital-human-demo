from pathlib import Path
import asyncio
import logging
from types import SimpleNamespace
from textwrap import dedent, indent

from scripts.configure_livetalking_session_cleanup import (
    APP_HANDLER_ANCHOR,
    APP_ROUTE_ANCHOR,
    HANDLER_ANCHOR,
    MAX_SESSION_RESPONSE_ANCHOR,
    OFFER_ANCHOR,
    PATCHED_HANDLER,
    PATCHED_APP_HANDLER,
    PATCHED_APP_ROUTE,
    PATCHED_MAX_SESSION_RESPONSE,
    PATCHED_OFFER,
    configure,
    configure_app,
    LEGACY_HANDLER,
    LEGACY_OFFER,
)


def test_configure_session_cleanup_is_idempotent(tmp_path: Path) -> None:
    source = tmp_path / "rtc_manager.py"
    original = (
        "import asyncio\n\n"
        "class RTCManager:\n"
        "    async def make(self):\n"
        + HANDLER_ANCHOR
        + "\n    async def offer(self):\n"
        + "        try:\n"
        + "            pass\n"
        + "        except MaxSessionError as e:\n"
        + MAX_SESSION_RESPONSE_ANCHOR
        + OFFER_ANCHOR
        + "            text='ok',\n"
        + "        )\n"
    )
    source.write_text(original, encoding="utf-8")

    first_result = configure(source)
    updated = source.read_text(encoding="utf-8")
    second_result = configure(source)

    assert first_result.startswith("configured; backup:")
    assert second_result == "already configured"
    assert PATCHED_HANDLER in updated
    assert PATCHED_MAX_SESSION_RESPONSE in updated
    assert PATCHED_OFFER in updated
    assert source.with_suffix(".py.before-session-cleanup").read_text(
        encoding="utf-8"
    ) == original


def test_configure_app_adds_explicit_session_close(tmp_path: Path) -> None:
    source = tmp_path / "app.py"
    original = (
        "import json\nfrom aiohttp import web\n\n"
        + APP_HANDLER_ANCHOR
        + "    pass\n\n"
        + "def main():\n"
        + APP_ROUTE_ANCHOR
    )
    source.write_text(original, encoding="utf-8")

    first_result = configure_app(source)
    updated = source.read_text(encoding="utf-8")
    second_result = configure_app(source)

    assert first_result.startswith("configured; backup:")
    assert second_result == "already configured"
    assert PATCHED_APP_HANDLER in updated
    assert PATCHED_APP_ROUTE in updated


def test_upgrade_existing_cleanup(tmp_path: Path) -> None:
    source = tmp_path / "rtc_manager.py"
    source.write_text(
        "class RTCManager:\n    async def make(self):\n" + LEGACY_HANDLER
        + "\n    async def offer(self):\n        try:\n            pass\n"
        + "        except MaxSessionError as e:\n" + PATCHED_MAX_SESSION_RESPONSE
        + LEGACY_OFFER + "            text='ok',\n        )\n",
        encoding="utf-8",
    )
    configure(source)
    assert PATCHED_HANDLER in source.read_text(encoding="utf-8")
    assert PATCHED_OFFER in source.read_text(encoding="utf-8")
    assert configure(source) == "already configured"


def test_connection_deadline_reclaims_only_unconnected_peers() -> None:
    async def scenario(connected):
        deadline = asyncio.Event()
        removed = []

        class Peer:
            connectionState = "connecting"
            def on(self, event):
                def register(callback):
                    self.callback = callback
                return register
            async def close(self):
                self.connectionState = "closed"
                await self.callback()

        pc = Peer()
        manager = SimpleNamespace(pcs={pc})
        async def sleep(seconds):
            await deadline.wait()
        namespace = dict(
            asyncio=SimpleNamespace(sleep=sleep, create_task=asyncio.create_task,
                                    current_task=asyncio.current_task),
            pc=pc, self=manager, sessionid="orphan",
            session_manager=SimpleNamespace(remove_session=removed.append),
            logger=logging.getLogger(__name__),
        )
        exec("async def install():\n" + indent(dedent(PATCHED_HANDLER), "    "), namespace)
        await namespace["install"]()
        await asyncio.sleep(0)
        if connected:
            pc.connectionState = "connected"
            await pc.callback()
        deadline.set()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert removed == ([] if connected else ["orphan"])
        assert (pc in manager.pcs) == connected
    asyncio.run(scenario(False))
    asyncio.run(scenario(True))


def test_cancelled_http_offer_releases_allocated_session() -> None:
    async def scenario():
        removed = []
        namespace = dict(
            asyncio=asyncio, logger=logging.getLogger(__name__), sessionid="cancelled",
            request=SimpleNamespace(transport=None),
            session_manager=SimpleNamespace(remove_session=removed.append),
        )
        body = PATCHED_OFFER.split("        return web.Response(")[0]
        exec("async def offer():\n" + indent(dedent(body), "    "), namespace)
        try:
            await namespace["offer"]()
        except ConnectionError:
            pass
        else:
            raise AssertionError("Disconnected offer must not create a peer")
        assert removed == ["cancelled"]
    asyncio.run(scenario())
