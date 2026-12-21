"""Check repository-owned Python sources, including new worktree files."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def main(ruff):
    names = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others',
                                     '--exclude-standard', '--', '*.py'], cwd=ROOT, text=True)
    files = [f for f in names.split('\0') if f and (ROOT / f).is_file() and not (ROOT / f).is_symlink()]
    if not files:
        sys.exit('FAIL: no Python inputs')
    print(f'Python files: {len(files)}', flush=True)
    return subprocess.run([ruff, 'check', '--isolated', '--no-cache', '--target-version', 'py310',
                           '--select', 'E9,F63,F7,F82', '--', *files], cwd=ROOT).returncode


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
