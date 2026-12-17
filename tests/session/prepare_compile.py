#!/usr/bin/env python3
"""Prepare an isolated ArkTS consumer for the contract and VPN HAR packages.

Run after apps/harmony/build.py prepare has staged the pinned .core-inputs.
Never overwrites an existing scratch app or changes the production page/signing profile.
"""
import argparse
import fcntl
import subprocess
import json
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parents[2]


sys.path.insert(0, str(ROOT))
from apps.harmony import build as native  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='new direct child of build/')
    args = parser.parse_args()
    output = args.output.resolve()
    if output.parent != ROOT / 'build' or output.exists():
        parser.error('--output must be a new direct child of the repository build directory')
    app = ROOT / 'apps/harmony'
    output.parent.mkdir(exist_ok=True)
    with (output.parent / '.ui-run.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error('another build or UI run is active')
        try:
            config = native.validate_registry(json.loads(native.REGISTRY.read_bytes()))
            pin, _ = native.select_core(config, 'sing-box')
            native.validate_staged_core(app / '.core-inputs', pin)
        except (native.BuildError, ValueError, OSError, KeyError) as exc:
            parser.error(f'{exc}. Run python3 apps/harmony/build.py prepare --core sing-box')
        template = subprocess.check_output(['git', 'show', 'HEAD:apps/harmony/build-profile.json5'], cwd=ROOT)
        ignored = shutil.ignore_patterns('build', '.hvigor', '.cxx', 'oh_modules', 'node_modules',
                                         '__pycache__', 'local.properties', 'BuildProfile.ets')

        def ignore(directory, names):
            exclude = ignored(directory, names)
            if Path(directory) == app:
                exclude.add('build-profile.json5')
            return exclude

        shutil.copytree(app, output, ignore=ignore)
        (output / 'build-profile.json5').write_bytes(template)
    # The fixture page consumes the VPN implementation directly; product pages use CoreSelection only.
    package = output / 'entry/oh-package.json5'
    data = json.loads(package.read_text())
    data['dependencies']['@proxypane/vpn'] = 'file:../vpn'
    package.write_text(json.dumps(data, indent=2) + '\n')
    shutil.copy2(ROOT / 'tests/session/compile-page.ets', output / 'entry/src/main/ets/pages/Index.ets')
    print('PASS: prepared isolated ArkTS consumer; build and runtime NOT RUN')


if __name__ == '__main__':
    main()
