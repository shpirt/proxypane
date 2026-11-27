#!/usr/bin/env python3
"""Type-check the platform-independent profile store, then run its storage and fault tests.

Uses an existing Node/TypeScript installation (for example the DevEco tools); never downloads a
compiler. Node crypto stands in for HUKS and cryptoFramework, so this is not an ArkTS or device
validation (ADR 0009).
"""
import argparse
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True, help='existing TypeScript tsc.js')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='proxypane-profile-') as output:
        subprocess.run([args.node, args.tsc, '--project', 'tests/profile/tsconfig.json', '--outDir', output],
                       cwd=ROOT, check=True, timeout=60)
        subprocess.run([args.node, str(ROOT / 'tests/profile/store.test.cjs'),
                        str(Path(output) / 'modules/profile-store/Index.js')], check=True, timeout=30)
        subprocess.run([args.node, str(ROOT / 'tests/profile/manager.test.cjs'),
                        str(Path(output) / 'modules/profile-store/Index.js')], check=True, timeout=30)


if __name__ == '__main__':
    main()
