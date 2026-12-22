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


def writer_test(source):
    """Exercise production initialization and WriteMessage with offline Go substitutes."""
    code = (source.parents[3] / 'spikes/sing-box/box_session.go.fixture').read_text()
    init = code[code.index('writer := platformLogWriter'):code.index('created, err := box.New')]
    writer = code[code.index('type platformLogWriter struct'):code.index('var _ adapter.PlatformInterface')]
    if 'PlatformLogWriter: writer' not in code:
        raise ValueError('platform writer must remain registered for traffic tracking')
    init = init.replace('return nil, nil, cancel, E.Cause(parseErr, "parse log level")',
                        'return platformLogWriter{}, parseErr')
    # Only remove the package qualifier for the stand-in level type and parser.
    return (source / 'writer_test.go.fixture').read_text() + f"""
func makeWriter(cfg *logOptions) (platformLogWriter, error) {{
    options := struct {{ Log *logOptions }}{{cfg}}
    {init.replace('log.', '')}
    return writer, nil
}}
{writer.replace('log.', '')}
"""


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
        (work / 'writer_test.go').write_text(writer_test(source))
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
    print('PASS: Go session ownership faults and platform writer boundaries; platform runtime NOT RUN')


if __name__ == '__main__':
    main()
