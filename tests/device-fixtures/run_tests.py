#!/usr/bin/env python3
"""Run offline device-fixture unit tests and, when Node/session TS are given, the fault-protect host replay."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).resolve().parent
PYTHON_SUITES = ('test_subscription_https.py', 'route_observer_test.py', 'perf_test.py')


def run_python_suites():
    for name in PYTHON_SUITES:
        res = subprocess.run([sys.executable, '-B', str(FIXTURES / name)], cwd=FIXTURES, timeout=60)
        if res.returncode != 0:
            return res.returncode
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', help='Node binary for fault-protect.cjs')
    parser.add_argument('--tsc', help='TypeScript tsc.js (used when --compiled-ts is omitted)')
    parser.add_argument('--compiled-ts', type=Path, help='precompiled read-only session TS output')
    args = parser.parse_args(argv)

    code = run_python_suites()
    if code != 0:
        return code

    if not args.node:
        return 0

    if args.compiled_ts:
        res = subprocess.run([args.node, str(FIXTURES / 'fault-protect.cjs'), str(args.compiled_ts)], cwd=ROOT, timeout=60)
        return res.returncode

    if not args.tsc:
        parser.error('--tsc is required when --node is given without --compiled-ts')

    with tempfile.TemporaryDirectory(prefix='pp-fixture-ts-') as ts_dir:
        comp = subprocess.run(
            [sys.executable, 'tests/session/run_tests.py', '--node', args.node, '--tsc', args.tsc,
             '--compile-only', ts_dir],
            cwd=ROOT, timeout=90,
        )
        if comp.returncode != 0:
            return comp.returncode
        res = subprocess.run([args.node, str(FIXTURES / 'fault-protect.cjs'), ts_dir], cwd=ROOT, timeout=60)
        return res.returncode


if __name__ == '__main__':
    sys.exit(main())
