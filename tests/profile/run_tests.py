#!/usr/bin/env python3
"""Type-check the platform-independent profile store, then run its storage and fault tests.

Uses an existing Node/TypeScript installation (for example the DevEco tools); never downloads a
compiler. Node crypto stands in for HUKS and cryptoFramework, so this is not an ArkTS or device
validation (ADR 0009).
Exit codes: 0=pass, 1=test failure, 2=bad arguments, 3=TypeScript compile failure,
4=runner error, 124=timeout.
"""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import traceback

ROOT = Path(__file__).resolve().parents[2]
TESTS = ('store.test.cjs', 'manager.test.cjs', 'ui_profile_controller.test.cjs', 'harmony_files.test.cjs',
         'harmony_keystore.test.cjs')


def compile_succeeded(result):
    if result.returncode == 124:
        raise TimeoutError(f'compiler exited with timeout status: {result.args}')
    if result.returncode < 0:
        raise RuntimeError(f'compiler terminated by signal {-result.returncode}: {result.args}')
    return result.returncode == 0


def compile_ts(node, tsc, output):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        [node, tsc, '--project', 'tests/profile/tsconfig.json', '--outDir', str(output)],
        cwd=ROOT, timeout=60,
    )
    if not compile_succeeded(res):
        return False
    target = output / 'modules/profile-store/harmony/HarmonyFileIo.js'
    target.parent.mkdir(parents=True, exist_ok=True)
    return compile_succeeded(subprocess.run([
        node, str(ROOT / 'tests/session/transpile_platform.cjs'),
        str(Path(tsc).resolve().with_name('typescript.js')),
        str(ROOT / 'modules/profile-store/harmony/StoreLog.ets'), str(target.with_name('StoreLog.js')),
        str(ROOT / 'modules/profile-store/harmony/HarmonyFileIo.ets'), str(target),
        str(ROOT / 'modules/profile-store/harmony/HarmonyStore.ets'), str(target.with_name('HarmonyStore.js'))
    ], cwd=ROOT, timeout=15))


def run_selected_tests(node, output, selected):
    entry = str(Path(output) / 'modules/profile-store/Index.js')
    for test in selected:
        res = subprocess.run([node, str(ROOT / 'tests/profile' / test), entry], timeout=30)
        if res.returncode == 1:
            return 1
        if res.returncode != 0:
            print(f'FAIL: {test} exited with {res.returncode}', file=sys.stderr)
            return 124 if res.returncode == 124 else 4
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True, help='existing TypeScript tsc.js')
    parser.add_argument('--compile-only', type=Path, help='compile TS into this directory and exit')
    parser.add_argument('--compiled-ts', type=Path, help='reuse precompiled TS output from this directory')
    parser.add_argument('--only', choices=TESTS, help='run only this single test script')
    args = parser.parse_args()
    if args.compile_only and args.compiled_ts:
        parser.error('--compile-only and --compiled-ts are mutually exclusive')

    if args.compile_only:
        return 0 if compile_ts(args.node, args.tsc, args.compile_only) else 3

    selected = (args.only,) if args.only else TESTS
    if args.compiled_ts:
        return run_selected_tests(args.node, args.compiled_ts, selected)

    with tempfile.TemporaryDirectory(prefix='proxypane-profile-') as output:
        if not compile_ts(args.node, args.tsc, output):
            return 3
        return run_selected_tests(args.node, output, selected)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (subprocess.TimeoutExpired, TimeoutError) as exc:
        print(f'FAIL: runner timed out: {exc}', file=sys.stderr)
        sys.exit(124)
    except Exception:
        # Do not let Python's default unhandled-exception exit (1) count as a test failure.
        traceback.print_exc()
        sys.exit(4)
