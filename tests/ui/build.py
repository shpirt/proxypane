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


def inject_latency(app, stale=False):
    """Only in the isolated staging copy. Keep production sorting and selection intact."""
    root = app / 'entry/src/main/ets'
    binding = root / 'control/ProfileBinding.ets'
    code = binding.read_text()
    anchor = 'groups = analyzeProfileGroups(body);'
    if code.count(anchor) != 1:
        raise ValueError('Unknown offline group adapter')
    binding.write_text(code.replace(anchor, anchor + """
        for (const group of groups) {
          for (const member of group.members) {
            member.delayMs = member.id === 'Beryl' ? 11 : 42;
          }
        }"""))
    runtime = root / 'control/EntryRuntime.ets'
    code = runtime.read_text()
    check = "this.profiles ? this.profiles.validate(policy) : 'store_error',"
    persist = 'return this.prefs !== undefined ? await this.prefs.setNodeSelection('
    if code.count(check) != 1 or persist not in code:
        raise ValueError('Unknown policy or node persistence adapter')
    shutil.copyfile(Path(__file__).with_name('hold.ets'), root / 'control/UITestHold.ets')
    code = code.replace(check, "{ await hold('ui-policy'); return " + check[:-1] + "; },")
    code = code.replace(persist, "await hold('ui-node');\n        " + persist)
    runtime.write_text("import { hold } from './UITestHold';\n" + code)
    if stale:
        view = root / 'components/NodesTab.ets'
        code = view.read_text()
        anchor = 'selected: this.group.selected === member.id,'
        if code.count(anchor) != 1:
            raise ValueError('Unknown single-column selection')
        view.write_text(code.replace(anchor, "selected: this.nodeSortMode === 'latency_asc' ? mIdx === 1 : this.group.selected === member.id,"))


def build(ref, fixture):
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
        if fixture in ('pages', 'unclipped', 'medium'):
            from pages import inject_pages
            inject_pages(app, fixture)
        elif fixture != 'none':
            inject_latency(app, fixture == 'stale')
        hashes = {}
        for target, module in [('default', 'entry'), ('ohosTest', 'entry@ohosTest')]:
            subprocess.run(['devecocli', 'build', '--modules', module, '--build-mode', 'debug'], cwd=app, check=True)
            name = f'entry-{target}-unsigned.hap'
            path = dest / name
            shutil.copyfile(app / 'entry/build/default/outputs' / target / name, path)
            verify_hap(path, 'entry' if target == 'default' else 'entry_test')
            hashes[name] = sha(path)
        suite = {str(p.relative_to(app / SUITE)): sha(p) for p in (app / SUITE).rglob('*') if p.is_file()}
        manifest = dict(fixture=fixture, revision=rev, suite=suite, packages=hashes, core=core['librarySha256'])
        if fixture in ('pages', 'unclipped', 'medium'):
            manifest['injection'] = {name: sha(Path(__file__).with_name(name))
                                     for name in ('pages.py', 'pages.ets', 'build.py')}
        (dest / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
    print(dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rev', default='HEAD')
    parser.add_argument('--fixture', choices=('none', 'latency', 'stale', 'pages', 'unclipped', 'medium'), default='none')
    args = parser.parse_args()
    build(args.rev, args.fixture)
