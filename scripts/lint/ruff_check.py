"""Check repository-owned Python sources, including new worktree files."""
import argparse
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
RULES = 'E9,F63,F7,F82,F401,F841'
BASE_ARGS = ('check', '--isolated', '--no-cache', '--target-version', 'py310', '--select', RULES)
PROBE_SOURCE = 'import os\ndef f():\n    x = 1\n    return y\n'
PROBE_RULES = ('F401', 'F841', 'F821')


def verify_rules(ruff):
    """Exercise required rules against an in-memory probe without touching repository files."""
    probe = subprocess.run(
        [ruff, *BASE_ARGS, '--output-format', 'concise', '--stdin-filename', 'probe.py', '-'],
        cwd=ROOT, input=PROBE_SOURCE, text=True, capture_output=True
    )
    if probe.returncode != 1:
        sys.exit(f'FAIL: Ruff rule self-check exited {probe.returncode}')
    lines = probe.stdout.splitlines()
    missing = [rule for rule in PROBE_RULES if not any(f': {rule} ' in line for line in lines)]
    if missing:
        sys.exit(f'FAIL: Ruff rule self-check missed {", ".join(missing)}')


def main(ruff):
    names = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others',
                                     '--exclude-standard', '--', '*.py'], cwd=ROOT, text=True)
    files = [f for f in names.split('\0') if f and (ROOT / f).is_file() and not (ROOT / f).is_symlink()]
    if not files:
        sys.exit('FAIL: no Python inputs')
    verify_rules(ruff)
    print(f'Python files: {len(files)}', flush=True)
    return subprocess.run([ruff, *BASE_ARGS, '--', *files], cwd=ROOT).returncode


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ruff', help='path to the Ruff executable')
    sys.exit(main(parser.parse_args().ruff))
