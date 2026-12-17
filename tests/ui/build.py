"""Build an isolated emulator HAP pair from one committed revision plus this test suite."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import os
import json
from pathlib import Path
import shutil
import subprocess
import sys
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


def verify_hap(path, module, bundle=BUNDLE):
    with zipfile.ZipFile(path) as hap:
        info = json.loads(hap.read('module.json'))
        if info['app']['bundleName'] != bundle or info['module']['name'] != module:
            raise ValueError('Unexpected HAP identity')


def verify_ordinary(path):
    verify_hap(path, 'entry', 'com.shpirt.proxypane')
    with zipfile.ZipFile(path) as hap:
        code = hap.read('ets/modules.abc')
        if not code or any(marker in code for marker in
                           (b'UITestHold', b'UITestPages', b'ui-policy', b'ui-long', b'entry_test')):
            raise ValueError('Unexpected ordinary HAP bytecode')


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


LOCAL_INPUTS = ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules', '.core-inputs')
TARGETS = (('default', 'entry'), ('ohosTest', 'entry@ohosTest'))


def validate_core(inputs, pin):
    build = pin['build']
    library = 'libppsingbox.so'
    expected = dict(coreId=pin['id'], familyId=pin['familyId'], revision=pin['revision'],
                    abi=build['abi'], librarySha256=build['artifactSha256'], pinned=True)
    cmake = f'set(PP_CORE_ID "sing-box")\nset(PP_CORE_LIBRARY "{library}")\n'
    if (inputs.is_symlink() or build['library'] != library
            or {p.name for p in inputs.iterdir()} != {library, 'inputs.json', 'core.cmake'}
            or any(p.is_symlink() or not p.is_file() for p in inputs.iterdir())):
        raise ValueError('Unexpected core inputs')
    metadata = json.loads((inputs / 'inputs.json').read_bytes())
    if (metadata != expected or metadata['pinned'] is not True or (inputs / 'core.cmake').read_text() != cmake
            or sha(inputs / library) != build['artifactSha256']):
        raise ValueError('Prepare pinned sing-box inputs with apps/harmony/build.py first')


def verify_core(pair, config, pin, inputs):
    # Use the production ELF checks, including comparison after DevEco strips the library.
    previous = sys.path.copy()
    try:
        sys.path.insert(0, str(ROOT))
        from apps.harmony import build as native
    finally:
        sys.path[:] = previous
    library = (inputs / pin['build']['library']).read_bytes()
    if hashlib.sha256(library).hexdigest() != pin['build']['artifactSha256']:
        raise ValueError('Core changed during build')
    native.check_package(pair / 'entry-default-unsigned.hap', config, pin['id'], pin['build'], library)


def toolchain():
    tools = Path('/Applications/DevEco-Studio.app/Contents')
    cli = shutil.which('devecocli')
    versions = [tools / 'Info.plist', tools / 'sdk/default/sdk-pkg.json', tools / 'tools/hvigor/bin/hvigorw.js']
    if not cli or not all(p.is_file() for p in versions) or any(os.getenv(k) for k in
            ('DEVECO_CLI_CLT_PATH', 'DEVECO_PATH', 'DEVECO_SDK_HOME', 'OHOS_SDK_HOME', 'HOS_SDK_HOME')):
        return None  # Unknown or overridden toolchain: build without cache hits.
    return [sha(p) for p in versions] + [sha(Path(cli))]


def fingerprint(local, revision, fixture):
    tools = toolchain()
    if not tools:
        return None
    inputs = {'revision': revision, 'fixture': fixture, 'tools': tools}
    for name in ('build.py', 'pages.py', 'pages.ets', 'hold.ets'):
        inputs[name] = sha(Path(__file__).with_name(name))
    for folder in (SUITE, *LOCAL_INPUTS):
        base = local / folder
        if base.is_symlink() or not base.is_dir():
            return None
        for path in sorted(base.rglob('*')):
            key = str(path.relative_to(local))
            if path.is_symlink():
                link = os.readlink(path)
                if folder == SUITE or os.path.isabs(link) or not path.resolve().is_relative_to(ROOT):
                    return None
                inputs[key] = ['link', link]
            elif path.is_file():
                inputs[key] = sha(path)
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()


def reusable(directory, key, revision, fixture):
    if not key:
        return None
    for dest in sorted(directory.glob('pair-*'), key=lambda p: p.lstat().st_mtime, reverse=True):
        if dest.is_symlink() or not dest.is_dir():
            continue
        try:
            if (dest / 'manifest.json').is_symlink():
                continue
            manifest = json.loads((dest / 'manifest.json').read_bytes())
            if (not isinstance(manifest, dict) or manifest.get('storage') != 'ui-cache-v1'
                    or manifest.get('key') != key or manifest.get('revision') != revision
                    or manifest.get('fixture') != fixture):
                continue
            if set(manifest['packages']) != {f'entry-{target}-unsigned.hap' for target, _ in TARGETS}:
                continue
            for target, _ in TARGETS:
                path = dest / f'entry-{target}-unsigned.hap'
                if path.is_symlink() or not path.is_file() or sha(path) != manifest['packages'][path.name]:
                    raise ValueError('Changed HAP')
                verify_hap(path, 'entry' if target == 'default' else 'entry_test')
        except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile):
            continue
        dest.touch()
        return dest
    return None


def build(ref, fixture, rebuild=False):
    directory = ROOT / 'build' / 'ui'
    if directory.parent.is_symlink() or directory.is_symlink():
        raise ValueError('Refusing symlinked build directory')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory.parent / '.ui-run.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return build_locked(ref, fixture, rebuild, directory)


def build_locked(ref, fixture, rebuild, directory):
    rev = subprocess.check_output(['git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
                                  cwd=ROOT, text=True).strip()
    local = ROOT / APP
    inputs = local / '.core-inputs'
    config = json.loads(subprocess.check_output(['git', 'show', rev + ':config/cores.json'], cwd=ROOT))
    pin = next(item for item in config['cores'] if item['id'] == 'sing-box')
    validate_core(inputs, pin)
    key = fingerprint(local, rev, fixture) if fixture is not None else None
    if fixture is not None and not rebuild:
        hit = reusable(directory, key, rev, fixture)
        if hit:
            verify_core(hit, config, pin, inputs)
            print('Reused verified HAP pair')
            return hit
    with tempfile.TemporaryDirectory(prefix='.stage-', dir=directory) as tmp:
        dest = Path(tmp) / 'pair'
        dest.mkdir(mode=0o700)
        with tempfile.TemporaryFile() as archive:
            subprocess.run(['git', 'archive', rev, str(APP), 'modules', 'native/bridge', 'native/cores'],
                           cwd=ROOT, stdout=archive, check=True)
            archive.seek(0)
            subprocess.run(['tar', '-xf', '-'], cwd=tmp, stdin=archive, check=True)
        app = Path(tmp) / APP
        for item in LOCAL_INPUTS:
            shutil.copytree(local / item, app / item, symlinks=True)
        if fixture is None:
            # Untouched archive, no test overlay, bundle substitution or installation.
            subprocess.run(['devecocli', 'build', '--modules', 'entry', '--build-mode', 'debug'], cwd=app, check=True)
            outputs = app / 'entry/build/default/outputs/default'
            hap = outputs / 'entry-default-unsigned.hap'
            verify_ordinary(hap)
            verify_core(outputs, config, pin, inputs)
            return f'PASS ordinary debug HAP {rev} sha256={sha(hap)}'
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
        for target, module in TARGETS:
            subprocess.run(['devecocli', 'build', '--modules', module, '--build-mode', 'debug'], cwd=app, check=True)
            name = f'entry-{target}-unsigned.hap'
            path = dest / name
            shutil.copyfile(app / 'entry/build/default/outputs' / target / name, path)
            verify_hap(path, 'entry' if target == 'default' else 'entry_test')
            hashes[name] = sha(path)
        verify_core(dest, config, pin, inputs)
        suite = {str(p.relative_to(app / SUITE)): sha(p) for p in (app / SUITE).rglob('*') if p.is_file()}
        if key != fingerprint(local, rev, fixture):
            raise ValueError('Inputs changed during build')
        manifest = dict(storage='ui-cache-v1', key=key, fixture=fixture, revision=rev,
                        suite=suite, packages=hashes, core=pin['build']['artifactSha256'])
        if fixture in ('pages', 'unclipped', 'medium'):
            manifest['injection'] = {name: sha(Path(__file__).with_name(name))
                                     for name in ('pages.py', 'pages.ets', 'build.py')}
        (dest / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
        published = directory / ('pair-' + rev[:8] + '-' + Path(tmp).name.removeprefix('.stage-'))
        dest.rename(published)
        return published


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rev', default='HEAD')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--fixture', choices=('none', 'latency', 'stale', 'pages', 'unclipped', 'medium'), default='none')
    mode.add_argument('--ordinary', action='store_true', help='Build and verify a disposable ordinary HAP only')
    parser.add_argument('--rebuild', action='store_true', help='Ignore existing pairs and rebuild in isolation')
    args = parser.parse_args()
    print(build(args.rev, None if args.ordinary else args.fixture, args.rebuild))
