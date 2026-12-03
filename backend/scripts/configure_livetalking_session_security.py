"""Patch LiveTalking session validation, failed negotiation cleanup and shell use.

Run after configure_livetalking_session_cleanup.py. Unknown source layouts fail
before any file is changed; existing deployment-specific tuning is preserved.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path


VALIDATION = '''class InvalidSessionIdError(ValueError):
    pass


def validate_session_id(sessionid: str) -> str:
    import re
    value = str(sessionid).strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", value):
        raise InvalidSessionIdError("Invalid session ID")
    return value


'''


def replace(text: str, old: str, new: str) -> str:
    if old not in text and new in text:
        return text
    if text.count(old) != 1:
        raise RuntimeError(f"Unsupported LiveTalking source layout: {old[:80]!r}")
    return text.replace(old, new, 1)


def transform(relative: str, text: str) -> str:
    if relative == "server/session_manager.py":
        if "def validate_session_id(" not in text:
            text = replace(text, "def _rand_session_id()", VALIDATION + "def _rand_session_id()")
        if "sessionid = validate_session_id(sessionid)" not in text:
            text = replace(text, "            sessionid = _rand_session_id()", '''            sessionid = _rand_session_id()
        sessionid = validate_session_id(sessionid)
        if sessionid in self.sessions:
            raise InvalidSessionIdError("Session ID already exists")''')
        old = '''        avatar_session = await asyncio.get_event_loop().run_in_executor(
            None, self.build_session_fn, sessionid, params
        )'''
        text = replace(text, old, '''        try:
            avatar_session = await asyncio.get_event_loop().run_in_executor(
                None, self.build_session_fn, sessionid, params
            )
        except Exception:
            self.sessions.pop(sessionid, None)
            raise''')
    elif relative == "server/rtc_manager.py":
        text = replace(text, "from server.session_manager import MaxSessionError", "from server.session_manager import InvalidSessionIdError, MaxSessionError")
        old = '''        await pc.setRemoteDescription(offer)
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)'''
        text = replace(text, old, '''        try:
            await pc.setRemoteDescription(offer)
            answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
        except Exception:
            if disconnect_cleanup_task is not None:
                disconnect_cleanup_task.cancel()
            if pc.connectionState != "closed":
                await pc.close()
            self.pcs.discard(pc)
            raise''')
        old = "            sessionid = await session_manager.create_session(params, sessionid=client_sid)"
        if 'logger.warning("Rejecting whep session ID: %s", e)' not in text:
            text = replace(text, old, old + '''
        except InvalidSessionIdError as e:
            logger.warning("Rejecting whep session ID: %s", e)
            return web.Response(status=400, text=str(e))''')
        old = '''        pc = await self._create_pc_and_answer(
            session_manager.get_session(sessionid), sessionid, offer
        )'''
        # The offer handler is already protected by the session-cleanup patch.
        if old in text:
            text = replace(text, old, '''        try:
            pc = await self._create_pc_and_answer(
                session_manager.get_session(sessionid), sessionid, offer
            )
        except Exception:
            session_manager.remove_session(sessionid)
            raise''')
    elif relative == "avatars/base_avatar.py":
        old = '''        cmd_combine_audio = f"ffmpeg -y -i {temp_aac} -i {temp_mp4} -c:v copy -c:a copy {output_file}"
        os.system(cmd_combine_audio)'''
        if "os.system(cmd_combine_audio)" in text:
            text = replace(text, old, '''        subprocess.run(
            ["ffmpeg", "-y", "-i", temp_aac, "-i", temp_mp4,
             "-c:v", "copy", "-c:a", "copy", output_file],
            check=True,
        )''')
        elif "subprocess.run(" not in text:
            raise RuntimeError("Unsupported recording implementation")
    return text


def configure(root: Path) -> None:
    pending = []
    for relative in ("server/session_manager.py", "server/rtc_manager.py", "avatars/base_avatar.py"):
        path = root / relative
        original = path.read_text(encoding="utf-8")
        updated = transform(relative, original)
        compile(updated, str(path), "exec")
        pending.append((path, original, updated))
    for path, original, updated in pending:
        if original == updated:
            continue
        backup = path.with_suffix(path.suffix + ".before-session-security")
        if not backup.exists():
            shutil.copy2(path, backup)
        path.write_text(updated, encoding="utf-8")
        print(f"Patched {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--livetalking-dir", type=Path, default=Path("/data/LiveTalking"))
    configure(parser.parse_args().livetalking_dir)
