"""Build an isolated emulator HAP pair from saved workspace sources or an explicit historical revision."""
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
    try:
        with zipfile.ZipFile(path) as hap:
            info = json.loads(hap.read('module.json'))
            if info['app']['bundleName'] != bundle or info['module']['name'] != module:
                raise ValueError('Unexpected HAP identity')
    except zipfile.BadZipFile as exc:
        raise ValueError('Corrupt HAP') from exc


def verify_ordinary(path):
    verify_hap(path, 'entry', 'com.shpirt.proxypane')
    with zipfile.ZipFile(path) as hap:
        code = hap.read('ets/modules.abc')
        if not code or any(marker in code for marker in
                           (b'UITestHold', b'UITestSubscription', b'UITestPages', b'ui-policy', b'ui-long', b'ui-width',
                            b'ui-signals', b'ui-monitoring', b'ui-settings', b'ui-home-sample', b'ui-node-sample',
                            b'ui-profile-sample', b'entry_test')):
            raise ValueError('Unexpected ordinary HAP bytecode')


def inject_latency(app, stale=False):
    """Only in the isolated staging copy. Keep production sorting and selection intact."""
    root = app / 'entry/src/main/ets'
    from pages import inject_signals, inject_width, replace
    if stale:
        inject_signals(root)
    else:
        inject_width(root)
        index = root / 'pages/Index.ets'
        shutil.copyfile(Path(__file__).with_name('nodes.ets'), root / 'control/UITestNodes.ets')
        # N05 projects a failed online read over the isolated offline fixture.
        # A real retry publishes a fresh controller snapshot without starting a VPN.
        replace(index, 'policyGroupsCount: this.nodes.groupCount(this.session.online(),',
                '''policyGroupsCount: this.nodes.groupCount(this.session.online() ||
                this.nodes.snapshot.runtimeGroupsState === 'error' || this.nodes.snapshot.runtimeGroupsState === 'loaded',''')
        replace(index, 'display: this.nodeDisplay,\n              isConnected: this.session.online(),',
                """display: this.nodeDisplay,
              isConnected: this.session.online() || this.nodes.snapshot.runtimeGroupsState === 'error',""")
        index.write_text("import { formatProfileRef, ProfileMeta } from '@proxypane/profile-store';\n"
                         "import { ServiceSnapshot } from '@proxypane/contract';\n"
                         "import { hold } from '../control/UITestHold';\n"
                         "import { nodeSample } from '../control/UITestNodes';\n" + index.read_text())
        replace(index, '  aboutToAppear(): void {', '''  private readonly sampleProfile = (sample: string): void => {
    if (sample === 'empty-read-error') {
      const state = this.runtime.profileCtrl?.snapshot();
      if (!state) throw new Error('Missing profile controller');
      state.profiles = [];
      state.selectedProfileId = '';
      state.hasSelectedProfile = false;
      state.selectedMeta = undefined;
      state.catalogReadFailed = true;
      state.profileErrorText = tr('profile_list_failed');
      this.syncProfileState(state);
      return;
    }
    const brokenUrl = sample.startsWith('url-');
    const phase = brokenUrl ? sample.slice(4) : sample;
    if (this.catalog.profiles.length !== 2) throw new Error('Expected two profiles');
    const id = this.catalog.profiles[1].id;
    const running = this.catalog.profiles[phase === 'b' ? 1 : 0];
    if (!running.current) throw new Error('Missing sample revision');
    const ref = formatProfileRef(running.id, running.current.rev);
    const connected = (op: string, revision: string): ServiceSnapshot => ({
      phase: 'session', reason: '', profileRef: revision,
      session: { operationId: op, state: 'Connected', error: 'none' }
    });
    const signals = uiSignals();
    // P03 drives the real selection and reload path. Only the service replies are synthetic.
    if (phase === 'retry') {
      const session = this.runtime.sessionCtrl;
      if (!session) throw new Error('Missing session controller');
      signals.vpnConnected = true;
      signals.reloadCount = 0;
      signals.profileReload = async (op: string, target: string): Promise<ServiceSnapshot> => {
        // Reject switching to B and the sheet retry. Accept the retry from B's card.
        if (++signals.reloadCount <= 2) throw new Error('reload_failed');
        await hold('ui-reload');
        const reply = connected(op, target);
        session.observeSnapshot(reply);
        return reply;
      };
      session.observeStatus('connected');
      session.observeSnapshot(connected('sample', ref));
      return;
    }
    if (phase === 'offline' && signals.profileReload) {
      signals.profileReload = undefined;
      signals.vpnConnected = false;
      this.runtime.sessionCtrl?.observeServiceEnded(false, undefined);
      return;
    }
    this.runtime.profileCtrl?.setSessionBusy(phase === 'switching' || phase === 'reconnecting');
    // Replace only the presentation snapshot. Never change the controller's stored metadata.
    const state = this.runtime.profileCtrl?.snapshot();
    if (!state) throw new Error('Missing profile controller');
    if (brokenUrl) {
      const source = state.profiles[1];
      const meta = new ProfileMeta();
      meta.id = source.id;
      meta.name = source.name;
      meta.source = source.source;
      meta.status = 'url_unreadable';
      meta.lastRefreshErrorCode = 'http_status';
      meta.lastRefreshFailedAt = source.updatedAt + 1;
      meta.current = source.current;
      meta.quota = source.quota;
      meta.updatedAt = source.updatedAt;
      meta.nodeCount = 1234;
      state.profiles = [state.profiles[0], meta];
      state.selectedMeta = meta;
    }
    this.catalog = new ProfileSnapshot(state);
    this.session.active = phase !== 'offline' && phase !== 'reconnecting';
    this.session.snapshotView = this.session.active ? connected('sample', ref) : undefined;
    this.session.connectionStatus = this.session.active ? 'connected' : 'disconnected';
    this.session.displayStatus = this.session.connectionStatus;
    this.session.homeProfileId = this.session.active ? running.id : '';
    this.session.runningProfileRef = this.session.active ? ref : '';
    if (phase === 'switching' || phase === 'reconnecting' || phase === 'failed') {
      this.session.profileSwitch = { id: id, phase: phase };
    } else {
      this.session.profileSwitch = undefined;
    }
  };

  private readonly sampleNodes = (phase: string): void => {
    const state = this.runtime.nodesCtrl?.snapshot();
    if (!state) throw new Error('Missing nodes controller');
    const catalog = this.runtime.profileCtrl?.snapshot();
    if (!catalog) throw new Error('Missing profile controller');
    if (phase === 'unreadable' || phase === 'unselected') {
      catalog.hasSelectedProfile = false;
      catalog.selectedMeta = undefined;
      catalog.selectedProfileId = '';
      catalog.catalogReadFailed = phase === 'unreadable';
      if (catalog.catalogReadFailed) catalog.profiles = [];
      catalog.profileErrorText = catalog.catalogReadFailed ? tr('profile_unavailable') : '';
    }
    this.catalog = new ProfileSnapshot(catalog);
    this.nodes.update(nodeSample(state, phase));
  };

  aboutToAppear(): void {
    this.preference = uiSignals().profileLanguage ?? this.preference;
    uiSignals().language = this.preference;''')
        for action in ('on', 'off'):
            anchor = f"context.eventHub.{action}('pp:configuration', this.updateLanguage);"
            replace(index, anchor, anchor + f"\n    context.eventHub.{action}('ui-node-sample', this.sampleNodes);"
                    + f"\n    context.eventHub.{action}('ui-profile-sample', this.sampleProfile);")
        adapter = root / 'control/HarmonyControlAdapters.ets'
        adapter.write_text("import { uiSignals } from './UiSignals';\n" + adapter.read_text())
        replace(adapter, 'isConnected: (): boolean => client.connected,',
                'isConnected: (): boolean => uiSignals().vpnConnected || client.connected,')
        replace(adapter, 'getConnectionStatus: (): ConnectionStatus => client.connectionStatus,',
                "getConnectionStatus: (): ConnectionStatus => uiSignals().vpnConnected ? 'connected' : client.connectionStatus,")
        replace(adapter, 'client.currentEpoch,', "uiSignals().profileReload ? 'sample' : client.currentEpoch,")
        replace(adapter, 'client.reload(op, ref, policy, expectedOp)',
                'uiSignals().profileReload?.(op, ref) ?? client.reload(op, ref, policy, expectedOp)')
        # P01 drives the real import action with a synthetic file and a deterministic core rejection.
        replace(root / 'control/ProfileBinding.ets', 'pickProfile(ports.context)',
                "Promise.resolve<PickedJsonFile>({ name: 'invalid.json', content: 'ui-core-reject' })")
        access = root / 'control/HarmonyProfileAccess.ets'
        anchor = 'const checked = deriveProfileCheck(body);'
        replace(access, anchor, "if (body === 'ui-core-reject') return { ok: false, code: 'invalid_config', notes: [] };\n  " + anchor)
        code = access.read_text()
        transport = 'new HarmonySubscriptionTransport()'
        if code.count(transport) != 1:
            raise ValueError('Unknown subscription transport')
        shutil.copyfile(Path(__file__).with_name('subscription.ets'), root / 'control/UITestSubscription.ets')
        profiles = app / SUITE / 'ets/test/Profiles.ets'
        suite = profiles.read_text()
        marker = "const fixtureUrl = '';"
        if suite.count(marker) != 1:
            raise ValueError('Unknown subscription fixture')
        profiles.write_text(suite.replace(marker, "const fixtureUrl = 'https://profile.invalid/ui-b';"))
        access.write_text("import { UITestSubscription } from './UITestSubscription';\n" +
                          code.replace(transport, 'new UITestSubscription()'))
    binding = root / 'control/ProfileBinding.ets'
    if not stale:
        binding.write_text("import { uiSignals } from './UiSignals';\n" + binding.read_text())
        replace(binding, 'await this.projectSelectedProfile(meta, current);', '''
          if (meta && uiSignals().failCatalogOnce) {
            uiSignals().failCatalogOnce = false;
            throw new Error('Injected catalog projection failure');
          }
          await this.projectSelectedProfile(meta, current);''')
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
    check = "this.profiles ? this.profiles.validate(policy, ref) : 'store_error',"
    persist = 'return this.prefs !== undefined ? await this.prefs.setNodeSelection('
    if code.count(check) != 1 or code.count(persist) != 2:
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
    native_builder().validate_staged_core(inputs, pin)


def native_builder():
    # Use the production ELF checks, including comparison after DevEco strips the library.
    previous = sys.path.copy()
    try:
        sys.path.insert(0, str(ROOT))
        from apps.harmony import build as native
    finally:
        sys.path[:] = previous
    return native


def verify_core(pair, config, pin, inputs):
    native = native_builder()
    library = (inputs / pin['build']['library']).read_bytes()
    if hashlib.sha256(library).hexdigest() != pin['build']['artifactSha256']:
        raise ValueError('Core changed during build')
    try:
        native.check_package(pair / 'entry-default-unsigned.hap', config, pin['id'], pin['build'], library)
    except (native.BuildError, zipfile.BadZipFile) as exc:
        raise ValueError('Invalid UI package or core: ' + str(exc)) from exc


def registered_pin(config):
    pins = [item for item in config['cores'] if item['id'] == 'sing-box']
    if len(pins) != 1:
        raise ValueError('Expected one registered sing-box core')
    return pins[0]


def toolchain():
    tools = Path('/Applications/DevEco-Studio.app/Contents')
    cli = shutil.which('devecocli')
    versions = [tools / 'Info.plist', tools / 'sdk/default/sdk-pkg.json', tools / 'tools/hvigor/bin/hvigorw.js']
    if not cli or not all(p.is_file() for p in versions) or any(os.getenv(k) for k in
            ('DEVECO_CLI_CLT_PATH', 'DEVECO_PATH', 'DEVECO_SDK_HOME', 'OHOS_SDK_HOME', 'HOS_SDK_HOME')):
        return None  # Unknown or overridden toolchain: build without cache hits.
    return [sha(p) for p in versions] + [sha(Path(cli))]


SOURCE_DIRS = (str(APP), 'modules', 'native/bridge', 'native/cores')
PROFILE = APP / 'build-profile.json5'
SOURCE_TYPES = {'.ets', '.ts', '.js', '.cjs', '.json', '.json5', '.cpp', '.c', '.h', '.hpp', '.txt',
                '.cmake', '.png', '.jpg', '.webp', '.svg', '.xml', '.so'}
# UI builds consume the verified prebuilt library. Only the separate core build uses these inputs.
CORE_BUILD_ONLY = {
    (Path('native/cores/sing-box'), '.patch'),
    (Path('native/cores/sing-box/adapter'), '.go'),
}


def workspace_files(revision):
    """Only saved build inputs. Git supplies names, never the contents of the index."""
    paths = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard',
                                     '-z', '--', *SOURCE_DIRS], cwd=ROOT)
    profile = subprocess.check_output(['git', 'show', revision + ':' + str(PROFILE)], cwd=ROOT)
    files = {PROFILE: profile}
    for raw in sorted(set(paths.split(b'\0')) - {b''}):
        name = Path(os.fsdecode(raw))
        if name == PROFILE or (APP / SUITE) in name.parents:
            continue
        if name.name in ('BuildProfile.ets', 'local.properties', '.gitignore'):
            continue
        if name.suffix in ('.md', '.py', '.fixture') and 'resources' not in name.parts:
            continue
        if (name.parent, name.suffix) in CORE_BUILD_ONLY:
            continue
        if set(name.parts) & {'oh_modules', '.core-inputs', 'build', '.hvigor', '.cxx', 'node_modules'}:
            continue
        path = ROOT / name
        if path.resolve() != path or path.is_symlink():
            raise ValueError('Linked workspace source')
        if path.is_file():
            if name.suffix not in SOURCE_TYPES:
                raise ValueError(f'Unsupported workspace input: {name}')
            files[name] = path.read_bytes()
    return files


def source_digest(files):
    hashes = {str(name): hashlib.sha256(content).hexdigest() for name, content in files.items()}
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()


def fingerprint(local, source, fixture):
    inputs = {'source': source, 'fixture': fixture, 'tools': toolchain()}
    for name in ('build.py', 'pages.py', 'pages.ets', 'hold.ets', 'subscription.ets', 'nodes.ets'):
        inputs[name] = sha(Path(__file__).with_name(name))
    for folder in (SUITE, *LOCAL_INPUTS):
        base = local / folder
        if base.is_symlink() or not base.is_dir():
            raise ValueError('Missing or linked build input')
        for path in sorted(base.rglob('*')):
            key = str(path.relative_to(local))
            if path.is_symlink():
                link = os.readlink(path)
                if folder == SUITE or os.path.isabs(link) or not path.resolve().is_relative_to(ROOT):
                    raise ValueError('External build input')
                inputs[key] = ['link', link]
            elif path.is_file():
                inputs[key] = sha(path)
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()


def verify_request(pair, manifest):
    """Reject a superseded pair before installation, including changed test overlays."""
    if manifest.get('storage') != 'ui-cache-v2':
        raise ValueError('Rebuild the UI pair using the current builder')
    local = ROOT / APP
    fixture = manifest['fixture']
    if manifest['workspace']:
        source = source_digest(workspace_files('HEAD'))
        config = json.loads((ROOT / 'config/cores.json').read_bytes())
    else:
        source = manifest['revision']
        if not isinstance(source, str) or len(source) != 40 or any(c not in '0123456789abcdef' for c in source):
            raise ValueError('Invalid control revision')
        config = json.loads(subprocess.check_output(['git', 'show', source + ':config/cores.json'], cwd=ROOT))
    if source != manifest['source'] or fingerprint(local, source, fixture) != manifest['key']:
        raise ValueError('UI inputs changed; rebuild the pair')
    pin = registered_pin(config)
    inputs = local / '.core-inputs'
    validate_core(inputs, pin)
    if manifest['core'] != pin['build']['artifactSha256']:
        raise ValueError('Core mismatch')
    verify_core(pair, config, pin, inputs)


def reusable(dest, key, fixture):
    if not key or dest.is_symlink() or not dest.is_dir():
        return False
    try:
        if (dest / 'manifest.json').is_symlink():
            return False
        manifest = json.loads((dest / 'manifest.json').read_bytes())
        if (not isinstance(manifest, dict) or manifest.get('storage') != 'ui-cache-v2'
                or manifest.get('key') != key or manifest.get('fixture') != fixture):
            return False
        if set(manifest['packages']) != {f'entry-{target}-unsigned.hap' for target, _ in TARGETS}:
            return False
        for target, _ in TARGETS:
            path = dest / f'entry-{target}-unsigned.hap'
            if path.is_symlink() or not path.is_file() or sha(path) != manifest['packages'][path.name]:
                return False
            verify_hap(path, 'entry' if target == 'default' else 'entry_test')
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile):
        return False
    return True


def publish_pair(dest, target, fixture):
    if target.is_symlink():
        raise ValueError('Refusing linked output')
    if target.exists():
        expected = {'manifest.json', *(f'entry-{t}-unsigned.hap' for t, _ in TARGETS)}
        if any(p.name not in expected or p.is_symlink() or not p.is_file() for p in target.iterdir()):
            raise ValueError('Unmanaged files in package directory')
        old = json.loads((target / 'manifest.json').read_bytes())
        if not isinstance(old, dict) or old.get('storage') != 'ui-cache-v2' or old.get('fixture') != fixture:
            raise ValueError('Unmanaged package directory')
    native_builder().replace_output(dest, target)


def build(ref, fixture, rebuild=False):
    directory = ROOT / 'build' / 'ui'
    if directory.parent.is_symlink() or directory.is_symlink():
        raise ValueError('Refusing symlinked build directory')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory.parent / '.ui-run.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return build_locked(ref, fixture, rebuild, directory)


def build_locked(ref, fixture, rebuild, directory):
    workspace = ref is None and fixture is not None
    ref = ref or 'HEAD'
    rev = subprocess.check_output(['git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
                                  cwd=ROOT, text=True).strip()
    local = ROOT / APP
    inputs = local / '.core-inputs'
    config = json.loads((ROOT / 'config/cores.json').read_bytes() if workspace else
                        subprocess.check_output(['git', 'show', rev + ':config/cores.json'], cwd=ROOT))
    pin = registered_pin(config)
    validate_core(inputs, pin)
    files = workspace_files(rev) if workspace else None
    source = source_digest(files) if workspace else rev
    if fixture is not None:
        if fixture not in ('none', 'latency', 'stale', 'pages', 'unclipped', 'medium'):
            raise ValueError('Unknown fixture')
        packages = directory / ('packages' if workspace else 'controls')
        if packages.is_symlink():
            raise ValueError('Linked packages directory')
        packages.mkdir(exist_ok=True)
        published = packages / fixture
        key = fingerprint(local, source, fixture)
        if not rebuild and toolchain() and reusable(published, key, fixture):
            verify_request(published, json.loads((published / 'manifest.json').read_bytes()))
            print('Reused verified HAP pair')
            return published
    with tempfile.TemporaryDirectory(prefix='.stage-', dir=directory) as tmp:
        dest = Path(tmp) / 'pair'
        dest.mkdir(mode=0o700)
        if workspace:
            for name, content in files.items():
                path = Path(tmp) / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
        else:
            with tempfile.TemporaryFile() as archive:
                subprocess.run(['git', 'archive', rev, str(APP), 'modules', 'native/bridge', 'native/cores'],
                               cwd=ROOT, stdout=archive, check=True)
                archive.seek(0)
                subprocess.run(['tar', '-xf', '-'], cwd=tmp, stdin=archive, check=True)
        native_builder().disable_snapshot_daemon(Path(tmp))
        app = Path(tmp) / APP
        for item in LOCAL_INPUTS:
            shutil.copytree(local / item, app / item, symlinks=True)
            for child in (app / item).rglob('*'):
                if child.is_symlink() and not child.resolve().is_relative_to(Path(tmp)):
                    raise ValueError('Dependency escapes UI snapshot')
        library = pin['build']['library']
        native_builder().stage_library(app, library, (app / '.core-inputs' / library).read_bytes())
        if fixture is None:
            # No test overlay, bundle substitution or installation.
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
        if workspace and source != source_digest(workspace_files(rev)):
            raise ValueError('Workspace changed during build')
        if key != fingerprint(local, source, fixture) or (workspace and config != json.loads(
                (ROOT / 'config/cores.json').read_bytes())):
            raise ValueError('Inputs changed during build')
        manifest = dict(storage='ui-cache-v2', key=key, fixture=fixture, revision=rev,
                        source=source, workspace=workspace, toolchainKnown=bool(toolchain()),
                        suite=suite, packages=hashes, core=pin['build']['artifactSha256'])
        if fixture in ('pages', 'unclipped', 'medium'):
            manifest['injection'] = {name: sha(Path(__file__).with_name(name))
                                     for name in ('pages.py', 'pages.ets', 'build.py')}
        (dest / 'manifest.json').write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n')
        publish_pair(dest, published, fixture)
        return published


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rev', help='Explicit committed business code; default uses saved workspace sources')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--fixture', choices=('none', 'latency', 'stale', 'pages', 'unclipped', 'medium'), default='none')
    mode.add_argument('--ordinary', action='store_true', help='Build and verify a disposable ordinary HAP only')
    parser.add_argument('--rebuild', action='store_true', help='Ignore existing pairs and rebuild in isolation')
    args = parser.parse_args()
    print(build(args.rev, None if args.ordinary else args.fixture, args.rebuild))
