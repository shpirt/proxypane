#!/usr/bin/env python3
"""Test the actual Go session owner without the platform/core dependencies."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--go', required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix='pp-box-owner-') as directory:
        work = Path(directory)
        (work / 'owner.go').write_bytes((source.parent / 'session_owner.go.fixture').read_bytes())
        (work / 'owner_test.go').write_bytes((source / 'session_owner_test.go.fixture').read_bytes())
        env = {k: v for k, v in os.environ.items() if not k.startswith(('GO', 'CGO_'))}
        env.update(GO111MODULE='off', GOTOOLCHAIN='local', GOENV='off', GOWORK='off',
                   GOPROXY='off', GOSUMDB='off', GOCACHE=str(work / 'cache'))
        subprocess.run([args.go, 'test', '-count=1', '-timeout=20s', '.'], cwd=work, env=env,
                       check=True, timeout=120)
    print('PASS: Go session ownership faults; platform runtime NOT RUN')


if __name__ == '__main__':
    main()
