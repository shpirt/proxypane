#!/usr/bin/env python3
"""Prepare an unsigned, isolated app that exercises the pinned core's failure ownership.

Signing must be configured only in the generated ignored copy. Never uses the
product page or registers test exports in the production bridge.
"""
import argparse
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    subprocess.run([sys.executable, str(ROOT / 'tests/session/prepare_compile.py'),
                    '--output', str(args.output)], check=True)
    app = args.output.resolve()
    cmake = app / 'entry/src/main/cpp/CMakeLists.txt'
    text = cmake.read_text()
    source = '${BRIDGE}/napi_init.cpp'
    if text.count(source) != 1:
        raise SystemExit('FAIL: expected one production bridge entry')
    cmake.write_text(text.replace(source, '${REPO_ROOT}/native/cores/sing-box/tests/owner_napi.cpp'))
    (app / 'entry/src/main/cpp/types/libproxypane/Index.d.ts').write_text(
        'export const runOwnerProbe: (directory: string) => Promise<string>;\n')
    shutil.copy2(ROOT / 'tests/session/owner-probe.ets', app / 'entry/src/main/ets/pages/Index.ets')
    print('PASS: prepared ownership probe; signing, build and device runtime NOT RUN')


if __name__ == '__main__':
    main()
