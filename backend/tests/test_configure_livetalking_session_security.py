import ast
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from scripts.configure_livetalking_session_security import VALIDATION, replace, transform


def test_session_ids_reject_shell_and_path_syntax():
    scope = {}
    exec(VALIDATION, scope)
    validate = scope["validate_session_id"]
    assert validate("valid-session_123") == "valid-session_123"
    for value in ("$(id)", "../escape", "foo/bar", "a;b", "", "x" * 65):
        with pytest.raises(ValueError):
            validate(value)


def test_recording_passes_untrusted_filename_as_literal_argument():
    source = '''def finalize(temp_aac, temp_mp4, output_file):
        cmd_combine_audio = f"ffmpeg -y -i {temp_aac} -i {temp_mp4} -c:v copy -c:a copy {output_file}"
        os.system(cmd_combine_audio)
'''
    patched = transform("avatars/base_avatar.py", source)
    assert transform("avatars/base_avatar.py", patched) == patched
    run = Mock()
    scope = {"subprocess": SimpleNamespace(run=run)}
    exec(patched, scope)
    name = "temp$(must_not_execute).aac"
    scope["finalize"](name, "video.mp4", "out.mp4")
    args, kwargs = run.call_args
    assert name in args[0]
    assert isinstance(args[0], list)
    assert not kwargs.get("shell", False)
    ast.parse(patched)


def test_unknown_layout_fails_closed():
    with pytest.raises(RuntimeError):
        replace("unknown upstream revision", "expected anchor", "patched")


def test_existing_offer_cleanup_does_not_skip_whep_cleanup():
    old = "\n        pc = await connect()"
    new = "\n        try:\n            pc = await connect()\n        except Exception:\n            release()"
    source = new + "\n\n" + old
    assert replace(source, old, new).count(new) == 2
