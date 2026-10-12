#!/usr/bin/env python3
"""Prepare an isolated ArkTS consumer for the contract and VPN HAR packages.

Run after preparing the formal app's pinned .core-inputs with apps/harmony/build.py.
Never overwrites an existing scratch app or changes the production page/signing profile.
"""
import argparse
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='new direct child of build/')
    args = parser.parse_args()
    output = args.output.resolve()
    if output.parent != ROOT / 'build' or output.exists():
        parser.error('--output must be a new direct child of the repository build directory')
    app = ROOT / 'apps/harmony'
    if not (app / '.core-inputs/core.cmake').is_file():
        parser.error('prepare the formal app core inputs first')
    shutil.copytree(app, output, ignore=shutil.ignore_patterns(
        'build', '.hvigor', '.cxx', 'oh_modules', 'node_modules', '__pycache__',
        'local.properties', 'BuildProfile.ets'))
    # The fixture page consumes the VPN implementation directly; product pages use CoreSelection only.
    package = output / 'entry/oh-package.json5'
    data = json.loads(package.read_text())
    data['dependencies']['@proxypane/vpn'] = 'file:../vpn'
    package.write_text(json.dumps(data, indent=2) + '\n')
    shutil.copy2(ROOT / 'tests/session/compile-page.ets', output / 'entry/src/main/ets/pages/Index.ets')
    print('PASS: prepared isolated ArkTS consumer; build and runtime NOT RUN')


if __name__ == '__main__':
    main()
