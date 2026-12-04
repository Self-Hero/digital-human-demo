"""Disable unnecessary LiveTalking HTTP attack surface; preserve offline tools."""
import argparse
import shutil
from pathlib import Path


def transform(text):
    marker = '    app.middlewares.insert(0, production_request_guard)'
    if marker in text:
        return text
    anchor = 'def setup_routes(app):'
    if text.count(anchor) != 1:
        raise RuntimeError('Unknown routes layout')
    return text.replace(anchor, anchor + '\n    from server.production_request_guard import production_request_guard\n' + marker, 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--livetalking-dir', required=True)
    args = parser.parse_args()
    root = Path(args.livetalking_dir)
    routes = root / 'server/routes.py'
    text = transform(routes.read_text())
    compile(text, str(routes), 'exec')
    backup = routes.with_name('routes.py.before-request-guard')
    if not backup.exists():
        shutil.copy2(routes, backup)
    source = Path(__file__).resolve().parents[2] / 'deploy/livetalking_request_guard.py'
    shutil.copy2(source, root / 'server/production_request_guard.py')
    routes.write_text(text)


if __name__ == '__main__':
    main()
