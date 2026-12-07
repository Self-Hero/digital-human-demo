from pathlib import Path
from types import SimpleNamespace
from textwrap import dedent
import logging
import time
import numpy as np
import pytest
from scripts.configure_livetalking_inference_preroll import configure, START, PRIMED_START, METHOD, METHOD_ANCHOR


def test_preroll_installer_is_atomic_on_unknown_anchor_and_idempotent(tmp_path: Path):
    folder=tmp_path/'avatars';folder.mkdir()
    base=folder/'base_avatar.py';muse=folder/'musetalk_avatar.py'
    base.write_text('class Avatar:\n    def inference(self):\n'+START)
    muse.write_text('unexpected')
    with pytest.raises(ValueError): configure(tmp_path)
    assert PRIMED_START not in base.read_text()
    muse.write_text('class Avatar:\n'+METHOD_ANCHOR+'\n        pass\n')
    configure(tmp_path)
    first=base.read_text(),muse.read_text()
    configure(tmp_path)
    assert first==(base.read_text(),muse.read_text())


def test_preroll_resolves_both_batches_without_publishing_or_compositing():
    batches=[];resolved=[]
    def inference(index, features):
        assert index==0
        assert len(features)==4
        assert all(f.shape==(50,384) and not f.any() for f in features)
        frames=[(object(),i) for i in range(4)]
        batches.append(frames)
        return frames
    namespace=dict(torch=SimpleNamespace(no_grad=lambda:lambda f:f),np=np,time=time,logger=logging.getLogger(__name__))
    exec(dedent(METHOD.split(METHOD_ANCHOR)[0]),namespace)
    avatar=SimpleNamespace(batch_size=4,inference_batch=inference,
        gfpgan_enhancer=SimpleNamespace(resolve_frame=resolved.append))
    namespace['prime_inference_worker'](avatar)
    assert len(batches)==2
    assert resolved==[f for batch in batches for f,_ in batch]
