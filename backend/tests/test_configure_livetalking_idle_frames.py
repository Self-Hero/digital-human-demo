import importlib.util
from pathlib import Path
import pytest

spec=importlib.util.spec_from_file_location('idle_config',Path(__file__).parents[1]/'scripts/configure_livetalking_idle_frames.py')
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

def test_installer_preserves_originals_and_is_idempotent(tmp_path):
    folder=tmp_path/'avatars'; folder.mkdir()
    sources={'musetalk_avatar.py':'class Avatar:\n    def init(self, avatar):\n'+module.LOAD+'\n',
             'base_avatar.py':'class Avatar:\n    def frame(self, idx):\n        if True:\n            if True:\n                if True:\n'+module.FRAME+'\n'}
    for name,text in sources.items(): (folder/name).write_text(text)
    module.configure(tmp_path)
    first={name:(folder/name).read_text() for name in sources}
    module.configure(tmp_path)
    for name,text in sources.items():
        assert (folder/(name+'.before-idle-face-patches')).read_text()==text
        assert (folder/name).read_text()==first[name]

def test_unexpected_source_fails_before_mutating_anything(tmp_path):
    folder=tmp_path/'avatars'; folder.mkdir()
    original='class Avatar:\n    def init(self, avatar):\n'+module.LOAD+'\n'
    (folder/'musetalk_avatar.py').write_text(original)
    (folder/'base_avatar.py').write_text('changed upstream')
    with pytest.raises(ValueError): module.configure(tmp_path)
    assert (folder/'musetalk_avatar.py').read_text()==original
