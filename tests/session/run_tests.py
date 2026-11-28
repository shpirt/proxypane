#!/usr/bin/env python3
"""Type-check the platform-independent coordinator, then run controlled lifecycle faults.

Uses an existing Node/TypeScript installation, for example the project's DevEco tools;
never downloads a compiler. This is not an ArkTS or device validation.
"""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from packages import link_packages  # noqa: E402  (sibling module)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True, help='existing TypeScript tsc.js')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='proxypane-session-') as output:
        subprocess.run([args.node, args.tsc, '--project', 'tests/session/tsconfig.json',
                        '--outDir', output],
                       cwd=ROOT, check=True, timeout=60)
        link_packages(output)
        for adapter in ('HarmonyTunnel', 'HarmonyExtensionExit', 'HarmonyVpnConfig'):
            subprocess.run([args.node, str(ROOT / 'tests/session/transpile_platform.cjs'),
                            str(Path(args.tsc).resolve().with_name('typescript.js')),
                            str(ROOT / f'apps/harmony/vpn/{adapter}.ets'),
                            str(Path(output) / f'apps/harmony/vpn/{adapter}.js')], check=True, timeout=15)
        for test in ('coordinator.test.cjs', 'resources.test.cjs', 'platform.test.cjs', 'extension.test.cjs',
                     'derivation.test.cjs', 'host.test.cjs', 'client.test.cjs', 'ui_contract.test.cjs'):
            subprocess.run([args.node, str(ROOT / 'tests/session' / test),
                            str(Path(output) / 'apps/harmony/vpn/SessionCoordinator.js')], check=True, timeout=15)


if __name__ == '__main__':
    main()
