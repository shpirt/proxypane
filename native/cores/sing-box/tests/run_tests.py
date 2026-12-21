#!/usr/bin/env python3
"""Test the actual Go session owner without the platform/core dependencies."""
import argparse
import hashlib
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile


def scoped_cache_dir(root, go_version, system_name=sys.platform, machine=platform.machine()):
    """Isolate Go build cache by OS, architecture, and exact `go version` output."""
    digest = hashlib.sha256(go_version.strip().encode('utf-8')).hexdigest()[:12]
    return Path(root).expanduser().resolve() / f'{system_name}-{machine}-{digest}'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--go', required=True)
    parser.add_argument('--gocache', default=os.environ.get('PP_GO_TEST_CACHE', ''),
                        help='optional root directory for isolated Go build cache (never caches PASS)')
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix='pp-box-owner-') as directory:
        work = Path(directory)
        (work / 'owner.go').write_bytes((source.parent / 'session_owner.go.fixture').read_bytes())
        (work / 'owner_test.go').write_bytes((source / 'session_owner_test.go.fixture').read_bytes())
        env = {k: v for k, v in os.environ.items() if not k.startswith(('GO', 'CGO_'))}
        env.update(GO111MODULE='off', GOTOOLCHAIN='local', GOENV='off', GOWORK='off',
                   GOPROXY='off', GOSUMDB='off')
        if args.gocache:
            ver = subprocess.run([args.go, 'version'], cwd=work, env=env, capture_output=True,
                                 text=True, check=True, timeout=15).stdout
            cache_dir = scoped_cache_dir(args.gocache, ver)
            cache_dir.mkdir(parents=True, exist_ok=True)
        else:
            cache_dir = work / 'cache'
        env['GOCACHE'] = str(cache_dir)
        subprocess.run([args.go, "vet", "."], cwd=work, env=env, check=True, timeout=120)
        print("PASS: go vet (offline session owner package)", flush=True)
        subprocess.run([args.go, 'test', '-count=1', '-timeout=20s', '.'], cwd=work, env=env,
                       check=True, timeout=120)
    print('PASS: Go session ownership faults; platform runtime NOT RUN')


if __name__ == '__main__':
    main()
