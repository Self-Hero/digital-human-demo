"""Keep LiveTalking playback SSE open and restore its state on reconnect."""

import argparse
import shutil
from pathlib import Path


LOOP = """    avatar_session.add_msgqueue(msgqueue)

    try:
        while True:
            try:
                msg = msgqueue.get_nowait()
                await response.write(f"data: {msg}\\n\\n".encode('utf-8'))
            except queue.Empty:
                await asyncio.sleep(0.01)
"""

HEARTBEAT_LOOP = """    avatar_session.add_msgqueue(msgqueue)
    clock = asyncio.get_running_loop().time

    try:
        status = 'start' if avatar_session.is_speaking() else 'end'
        snapshot = json.dumps({'status': status})
        await response.write(f"data: {snapshot}\\n\\n".encode('utf-8'))
        heartbeat_at = clock() + 15
        while session_manager.get_session(sessionid) is avatar_session:
            try:
                msg = msgqueue.get_nowait()
            except queue.Empty:
                if clock() >= heartbeat_at:
                    await response.write(b': keep-alive\\n\\n')
                    heartbeat_at = clock() + 15
                await asyncio.sleep(0.01)
            else:
                await response.write(f"data: {msg}\\n\\n".encode('utf-8'))
                heartbeat_at = clock() + 15
"""


def transform(text: str) -> str:
    start = text.index("async def sse_handler(")
    end = text.index("\n\nasync def ", start + 1)
    handler = text[start:end]
    if HEARTBEAT_LOOP in handler:
        return text
    if handler.count(LOOP) != 1:
        raise RuntimeError("Unknown LiveTalking playback SSE handler")
    return text[:start] + handler.replace(LOOP, HEARTBEAT_LOOP, 1) + text[end:]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--livetalking-dir", required=True, type=Path)
    args = parser.parse_args()
    routes = args.livetalking_dir / "server/routes.py"
    source = routes.read_text(encoding="utf-8")
    updated = transform(source)
    if source == updated:
        return
    compile(updated, str(routes), "exec")
    backup = routes.with_name("routes.py.before-sse-heartbeat")
    if not backup.exists():
        shutil.copy2(routes, backup)
    routes.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
