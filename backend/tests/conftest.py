"""Keep the test suite independent from a developer's local .env.

The app builds its container at import time from get_settings(), so a local
backend/.env with AVATAR_PROVIDER=vidu would otherwise switch integration tests
to the Vidu branch.  Tests that need another provider build Settings explicitly.
"""

import os

os.environ.setdefault("AVATAR_PROVIDER", "mock")
# Make sure a local .env cannot point tests at a real Vidu account either.
os.environ.setdefault("VIDU_API_KEY", "")
