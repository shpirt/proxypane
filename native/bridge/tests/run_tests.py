#!/usr/bin/env python3
"""Build and run independent native bridge host tests with the host compiler."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import tempfile


TESTS = Path(__file__).resolve().parent
BRIDGE = TESTS.parent
TARGETS = (
    ('core_loader_test', ('.',), None, 15),
    ('control_server_engine_test', ('control',), 'control/control_server_engine.cpp', 30),
    ('protection_queue_test', (), 'session/protection_queue.cpp', 15),
    ('log_ring_test', ('.', 'session'), 'session/log_ring.cpp', 15),
)


def run_target(cxx, directory, target):
    name, includes, source, timeout = target
    executable = directory / name
    flags = [arg for include in includes for arg in ('-I', str(BRIDGE / include))]
    stage = 'compile'
    try:
        subprocess.run([cxx, '-std=c++17', '-pthread', '-Wall', '-Wextra', '-Werror', *flags,
                        *([str(BRIDGE / source)] if source else []), str(TESTS / (name + '.cpp')), '-o', str(executable)], check=True)
        stage = 'test'
        subprocess.run([str(executable)], check=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as exc:
        print(f'FAIL: {name} ({stage}): {exc}', file=sys.stderr, flush=True)
        return False
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cxx', default='clang++')
    parser.add_argument('--jobs', type=int, choices=range(1, len(TARGETS) + 1), default=1,
                        help='maximum concurrent compile-and-test targets (default: 1, serial)')
    args = parser.parse_args(argv)
    with tempfile.TemporaryDirectory(prefix='proxypane-bridge-') as temporary:
        directory = Path(temporary)
        if args.jobs == 1:
            return 0 if all(run_target(args.cxx, directory, target) for target in TARGETS) else 1
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            futures = [pool.submit(run_target, args.cxx, directory, target) for target in TARGETS]
            results = [future.result() for future in futures]
        return 0 if all(results) else 1


if __name__ == '__main__':
    sys.exit(main())
