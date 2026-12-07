"""Export the avatar's existing mirror-index idle frames without starting a session."""
import argparse
import pathlib
import subprocess
import tempfile


def export(frames_dir: pathlib.Path, output: pathlib.Path):
    frames = sorted(p for p in frames_dir.iterdir() if p.suffix.lower() in {'.png', '.jpg', '.jpeg'})
    if not frames:
        raise ValueError(f'No avatar frames in {frames_dir}')
    output.parent.mkdir(parents=True, exist_ok=True)
    # LiveTalking mirror_index repeats both end frames when changing direction.
    with tempfile.TemporaryDirectory(prefix='idle-export-', dir=output.parent) as temporary:
        directory = pathlib.Path(temporary)
        manifest = directory / 'frames.txt'
        def quote(path):
            return str(path.resolve()).replace("'", "'\\''")
        manifest.write_text(''.join(f"file '{quote(p)}'\nduration 0.04\n" for p in frames + frames[::-1]), encoding='utf-8')
        candidate = directory / 'idle.mp4'
        subprocess.run([
            'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
            '-f', 'concat', '-safe', '0', '-i', str(manifest),
            '-an', '-r', '25', '-c:v', 'libx264', '-threads', '2',
            '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart', str(candidate),
        ], check=True)
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(candidate), '-f', 'null', '-'], check=True)
        candidate.chmod(0o644)
        candidate.replace(output)
    print(f'IDLE_EXPORTED frames={len(frames) * 2} duration={len(frames) * 2 / 25}s bytes={output.stat().st_size}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('frames', type=pathlib.Path)
    parser.add_argument('output', type=pathlib.Path)
    args = parser.parse_args()
    export(args.frames, args.output)
