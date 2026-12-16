"""Build an isolated emulator HAP pair from one committed revision plus this test suite."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
APP = Path('apps/harmony')
SUITE = Path('entry/src/ohosTest')
BUNDLE = 'com.shpirt.proxypane.uitest'


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def verify_hap(path, module):
    with zipfile.ZipFile(path) as hap:
        info = json.loads(hap.read('module.json'))
        if info['app']['bundleName'] != BUNDLE or info['module']['name'] != module:
            raise ValueError('Unexpected HAP identity')


def build(ref):
    rev = subprocess.check_output(['git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
                                  cwd=ROOT, text=True).strip()
    local = ROOT / APP
    inputs = local / '.core-inputs'
    core = json.loads((inputs / 'inputs.json').read_text())
    config = json.loads(subprocess.check_output(['git', 'show', rev + ':config/cores.json'], cwd=ROOT))
    pin = next(item for item in config['cores'] if item['id'] == 'sing-box')
    if (not core['pinned'] or core['coreId'] != pin['id'] or core['revision'] != pin['revision']
            or core['abi'] != pin['build']['abi'] or sha(inputs / 'libppsingbox.so') != core['librarySha256']):
        raise ValueError('Prepare pinned sing-box inputs with apps/harmony/build.py first')
    (ROOT / 'build').mkdir(exist_ok=True)
    dest = Path(tempfile.mkdtemp(prefix='ui-' + rev[:8] + '-', dir=ROOT / 'build'))
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        with tempfile.TemporaryFile() as archive:
            subprocess.run(['git', 'archive', rev, str(APP), 'modules', 'native/bridge', 'native/cores'],
                           cwd=ROOT, stdout=archive, check=True)
            archive.seek(0)
            subprocess.run(['tar', '-xf', '-'], cwd=tmp, stdin=archive, check=True)
        app = Path(tmp) / APP
        for item in ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules', '.core-inputs'):
            shutil.copytree(local / item, app / item, symlinks=True)
        if (app / SUITE).exists():
            shutil.rmtree(app / SUITE)  # Only the temporary archive copy.
        shutil.copytree(local / SUITE, app / SUITE)
        scope = app / 'AppScope/app.json5'
        original = scope.read_text()
        if original.count('"com.shpirt.proxypane"') != 1:
            raise ValueError('Unknown application ID')
        scope.write_text(original.replace('"com.shpirt.proxypane"', json.dumps(BUNDLE)))
        hashes = {}
        for target, module in [('default', 'entry'), ('ohosTest', 'entry@ohosTest')]:
            subprocess.run(['devecocli', 'build', '--modules', module, '--build-mode', 'debug'], cwd=app, check=True)
            name = f'entry-{target}-unsigned.hap'
            path = dest / name
            shutil.copyfile(app / 'entry/build/default/outputs' / target / name, path)
            verify_hap(path, 'entry' if target == 'default' else 'entry_test')
            hashes[name] = sha(path)
        suite = {str(p.relative_to(app / SUITE)): sha(p) for p in (app / SUITE).rglob('*') if p.is_file()}
        manifest = dict(revision=rev, suite=suite, packages=hashes, core=core['librarySha256'])
        (dest / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rev', default='HEAD')
    build(parser.parse_args().rev)
