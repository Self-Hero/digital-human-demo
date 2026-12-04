import importlib.util
import sys
import types
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('request_guard', ROOT / 'deploy/livetalking_request_guard.py')
guard = importlib.util.module_from_spec(spec)
# The backend test environment does not install the separate LiveTalking runtime.
with patch.dict(sys.modules, {'aiohttp': types.SimpleNamespace(web=types.SimpleNamespace(middleware=lambda fn: fn))}):
    spec.loader.exec_module(guard)


def test_blocks_provisioning_and_files_even_on_loopback():
    for path in ['/api/avatar/task', '/api/admin/config', '/tgsec/full_imgs/hostname',
                 '/record', '/../../etc/passwd', '/dashboard.html']:
        for method in ['GET', 'POST', 'DELETE']:
            assert not guard.permitted(path, method, '127.0.0.1')


def test_preserves_runtime_and_restricts_methods():
    for path, method in [('/offer', 'POST'), ('/sse', 'GET'), ('/humanpcm', 'GET'),
                         ('/humanaudio', 'POST'), ('/session/123-ab', 'DELETE')]:
        assert guard.permitted(path, method, '127.0.0.1')
    assert not guard.permitted('/session/123-ab', 'POST', '127.0.0.1')
    assert not guard.permitted('/session/../config', 'DELETE', '127.0.0.1')
    assert not guard.permitted('/offer/extra', 'POST', '127.0.0.1')


def test_admin_diagnostics_loopback_only():
    assert guard.permitted('/api/admin/sessions', 'GET', '127.0.0.1')
    assert not guard.permitted('/api/admin/sessions', 'GET', '10.0.20.178')
