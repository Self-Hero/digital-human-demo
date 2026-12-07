"""Prime the actual inference and enhancement workers before emitting idle frames."""
import argparse
import ast
import shutil
from pathlib import Path

START = "        logger.info('start inference')\n"
PRIMED_START = '''        # Prime in this session's inference thread, before its media is ready.
        prime = getattr(self, "prime_inference_worker", None)
        if prime is not None:
            prime()
''' + START
METHOD_ANCHOR = '    @torch.no_grad()\n    def inference_batch(self, index, audiofeat_batch):'
METHOD = '''    @torch.no_grad()
    def prime_inference_worker(self):
        started = time.perf_counter()
        # No audio is enqueued and no generated picture is sent to the browser.
        # Use the real shapes and per-session asynchronous enhancement worker.
        features = [np.zeros((50, 384), dtype=np.float32) for _ in range(self.batch_size)]
        for _ in range(2):
            frames = self.inference_batch(0, features)
            for frame, _position in frames:
                self.gfpgan_enhancer.resolve_frame(frame)
        logger.info("Session inference workers primed in %.1fms", (time.perf_counter() - started) * 1000)

''' + METHOD_ANCHOR


def configure(root: Path):
    pending = []
    for name, old, new in [('base_avatar.py', START, PRIMED_START),
                           ('musetalk_avatar.py', METHOD_ANCHOR, METHOD)]:
        path = root / 'avatars' / name
        original = path.read_text(encoding='utf-8')
        if new in original:
            continue
        if original.count(old) != 1:
            raise ValueError(f'Unexpected preroll anchor: {name}')
        updated = original.replace(old, new, 1)
        ast.parse(updated)
        pending.append((path, updated))
    for path, updated in pending:
        backup = path.with_name(path.name + '.before-worker-preroll')
        if not backup.exists():
            shutil.copy2(path, backup)
        path.write_text(updated, encoding='utf-8')
    print('INFERENCE_PREROLL_CONFIGURED')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--livetalking-dir', type=Path, default=Path('/data/LiveTalking'))
    configure(parser.parse_args().livetalking_dir)
