"""Install optional, independently cached idle face patches; speech frames stay original."""
import argparse
import ast
import shutil
from pathlib import Path

LOAD = '        self.frame_list_cycle,self.mask_list_cycle,self.coord_list_cycle,self.mask_coords_list_cycle, self.input_latent_list_cycle = avatar'
LOAD_PATCH = LOAD + '''
        # Optional idle-only face patches, never used by inference or speech paste-back.
        from avatars.idle_frames import load_idle_patches
        self.idle_face_patches = load_idle_patches(self.frame_list_cycle, self.coord_list_cycle)
'''
FRAME = '                    target_frame = self.frame_list_cycle[idx]'
FRAME_PATCH = FRAME + '''
                    idle_patches = getattr(self, 'idle_face_patches', None)
                    if idle_patches is not None:
                        (x1, y1, x2, y2), patch = idle_patches[idx]
                        target_frame = target_frame.copy()
                        target_frame[y1:y2, x1:x2] = patch
'''
MODULE = '''import os
from pathlib import Path
import cv2

_cache = {}

def load_idle_patches(frames, coords):
    directory = os.getenv('LIVETALKING_IDLE_FRAMES_DIR', '').strip()
    if not directory:
        return None
    paths = sorted(Path(directory).glob('*.png'))
    if len(paths) != len(frames):
        raise ValueError('Idle frames must match original frame count')
    key = (directory, tuple((p.name,p.stat().st_mtime_ns) for p in paths), tuple(tuple(map(int,b)) for b in coords))
    if key in _cache:
        return _cache[key]
    patches = []
    for path, original, box in zip(paths, frames, coords):
        image = cv2.imread(str(path))
        if image is None or image.shape != original.shape:
            raise ValueError('Idle frame dimensions mismatch')
        x1, y1, x2, y2 = map(int, box)
        if not (0 <= x1 < x2 <= image.shape[1] and 0 <= y1 < y2 <= image.shape[0]):
            raise ValueError('Invalid idle face coordinates')
        patches.append(((x1,y1,x2,y2), image[y1:y2,x1:x2].copy()))
    _cache.clear()
    _cache[key] = patches
    return patches
'''

def configure(root):
    edits=[]
    for relative, old, new in [('avatars/musetalk_avatar.py',LOAD,LOAD_PATCH),('avatars/base_avatar.py',FRAME,FRAME_PATCH)]:
        path=root/relative
        text=path.read_text(encoding='utf-8')
        if new in text: continue
        if text.count(old)!=1: raise ValueError(f'Unexpected anchor: {relative}')
        updated=text.replace(old,new,1)
        ast.parse(updated)
        edits.append((path,updated))
    for path,updated in edits:
        backup=path.with_name(path.name+'.before-idle-face-patches')
        if not backup.exists(): shutil.copy2(path,backup)
        path.write_text(updated,encoding='utf-8')
    (root/'avatars/idle_frames.py').write_text(MODULE,encoding='utf-8')
    print('IDLE_PATCH_SUPPORT_INSTALLED')

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    configure(parser.parse_args().root)
