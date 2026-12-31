"""Offline checks for UI build inputs and disposable package reuse."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import build
from pages import inject_home, inject_pages


class BuildTest(unittest.TestCase):
    def test_latency_reports_the_actual_window_breakpoint(self):
        ets = Path('entry/src/main/ets')
        for name in ('control/ProfileBinding.ets', 'control/EntryRuntime.ets',
                     'control/HarmonyProfileAccess.ets', 'control/HarmonyControlAdapters.ets', 'pages/Index.ets'):
            dest = self.root / ets / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes((build.ROOT / build.APP / ets / name).read_bytes())
        profiles = build.SUITE / 'ets/test/Profiles.ets'
        (self.root / profiles).parent.mkdir(parents=True, exist_ok=True)
        (self.root / profiles).write_bytes((build.ROOT / build.APP / profiles).read_bytes())
        signals = build.SUITE / 'ets/test/UiSignals.ets'
        (self.root / signals).write_bytes((build.ROOT / build.APP / signals).read_bytes())
        build.inject_latency(self.root)
        self.assertEqual((self.root / signals).read_bytes(), (self.root / ets / 'control/UiSignals.ets').read_bytes())
        adapter = (self.root / ets / 'control/HarmonyControlAdapters.ets').read_text()
        self.assertIn("uiSignals().vpnConnected || client.connected", adapter)
        self.assertIn("uiSignals().vpnConnected ? 'connected' : client.connectionStatus", adapter)
        self.assertIn("await hold('ui-refresh')", (self.root / ets / 'control/UITestSubscription.ets').read_text())
        access = (self.root / ets / 'control/HarmonyProfileAccess.ets').read_text()
        self.assertIn('new SubscriptionDownloader(new UITestSubscription())', access)
        self.assertNotIn('new HarmonySubscriptionTransport()', access)
        runtime = (self.root / ets / 'control/EntryRuntime.ets').read_text()
        self.assertEqual(runtime.count("await hold('ui-node')"), 2)
        self.assertIn("await hold('ui-policy'); return this.profiles ? this.profiles.validate(policy, ref)", runtime)
        index = (self.root / ets / 'pages/Index.ets').read_text()
        for action in ('on', 'off'):
            self.assertIn(f"context.eventHub.{action}('ui-node-sample', this.sampleNodes);", index)
            self.assertIn(f"context.eventHub.{action}('ui-profile-sample', this.sampleProfile);", index)
        self.assertIn("uiSignals().width = width", index)

    def test_pages_rejects_missing_v2_preferences_before_injection(self):
        with self.assertRaisesRegex(ValueError, 'V2 display preferences'):
            inject_pages(self.root, 'pages')

    def test_home_sample_listener_is_scoped_to_the_root(self):
        index = self.root / 'Index.ets'
        index.write_bytes((build.ROOT / build.APP / 'entry/src/main/ets/pages/Index.ets').read_bytes())
        inject_home(index)
        code = index.read_text()
        for lifecycle, action in [('aboutToAppear', 'on'), ('aboutToDisappear', 'off')]:
            body = code.split(f'  {lifecycle}(): void {{', 1)[1].split('\n  }', 1)[0]
            listener = f"context.eventHub.{action}('ui-home-sample', this.sampleHome);"
            self.assertEqual(body.count(listener), 1)
            self.assertEqual(code.count(listener), 1)

    def test_ordinary_package_rejects_test_bundle_and_injected_code(self):
        path = self.root / 'entry.hap'
        for bundle, code in [('com.shpirt.proxypane', b'normal'), (build.BUNDLE, b'normal'),
                             ('com.shpirt.proxypane', b'ui-settings'),
                             ('com.shpirt.proxypane', b'ui-home-sample'),
                             ('com.shpirt.proxypane', b'ui-node-sample'),
                             ('com.shpirt.proxypane', b'ui-profile-sample'),
                             ('com.shpirt.proxypane', b'UITestSubscription'),
                             ('com.shpirt.proxypane', b'UITestPages'), ('com.shpirt.proxypane', b'ui-policy'),
                             ('com.shpirt.proxypane', b'ui-width'), ('com.shpirt.proxypane', b'ui-signals'),
                             ('com.shpirt.proxypane', b'ui-monitoring')]:
            with self.subTest(bundle=bundle, code=code), zipfile.ZipFile(path, 'w') as hap:
                hap.writestr('module.json', json.dumps(dict(app=dict(bundleName=bundle), module=dict(name='entry'))))
                hap.writestr('ets/modules.abc', code)
            if bundle == build.BUNDLE or code != b'normal':
                with self.assertRaises(ValueError):
                    build.verify_ordinary(path)
            else:
                build.verify_ordinary(path)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for folder in (build.SUITE, *build.LOCAL_INPUTS):
            (self.root / folder).mkdir(parents=True)

    def test_disposable_build_disables_daemon_before_cli_and_cleans_up_on_failure(self):
        project = self.root / build.APP
        config = Path('hvigor/hvigor-config.json5')
        template = (build.ROOT / build.APP / config).read_bytes()
        (project / config).parent.mkdir(parents=True)
        (project / config).write_bytes(template)
        for folder in (build.SUITE, *build.LOCAL_INPUTS):
            (project / folder).mkdir(parents=True)
        (project / '.core-inputs/core.so').write_bytes(b'core')
        (self.root / 'config').mkdir()
        (self.root / 'config/cores.json').write_text('{"cores":[{"id":"sing-box","build":{"library":"core.so"}}]}')
        files = {build.APP / config: template, build.APP / 'AppScope/app.json5': b'"com.shpirt.proxypane"'}
        with (patch.object(build, 'ROOT', self.root),
              patch.object(build.subprocess, 'check_output', return_value='abc'),
              patch.object(build, 'workspace_files', return_value=files),
              patch.object(build, 'validate_core'),
              patch.object(build, 'fingerprint', return_value='key'),
              patch.object(build.subprocess, 'run') as cli):
            for failure in (subprocess.CalledProcessError(1, 'build'), KeyboardInterrupt()):
                def fail(command, *, cwd, check):
                    self.assertEqual(command[:2], ['devecocli', 'build'])
                    self.assertTrue(check)
                    self.assertIs(json.loads((cwd / config).read_text())['execution']['daemon'], False)
                    raise failure

                cli.side_effect = fail
                with self.assertRaises(type(failure)):
                    build.build(None, 'none', rebuild=True)
                self.assertFalse(cli.call_args.kwargs['cwd'].exists())
                self.assertEqual((project / config).read_bytes(), template)

    def test_sidecar_cannot_repin_a_modified_library(self):
        inputs = self.root / '.core-inputs'
        library = inputs / 'libppsingbox.so'
        library.write_bytes(b'original')
        pin = dict(id='sing-box', version='v1', familyId='sing-box', revision='rev',
                   build=dict(abi='abi', library=library.name, artifactSha256=build.sha(library)))
        (inputs / 'core.cmake').write_text('set(PP_CORE_ID "sing-box")\nset(PP_CORE_LIBRARY "libppsingbox.so")\n')
        metadata = dict(coreId='sing-box', coreVersion='v1', familyId='sing-box', revision='rev', abi='abi',
                        pinned=True, librarySha256=build.sha(library))
        (inputs / 'inputs.json').write_text(json.dumps(metadata))
        build.validate_core(inputs, pin)
        with self.assertRaises(ValueError):
            build.validate_core(inputs, dict(pin, version='v2'))
        library.unlink()
        with self.assertRaises(ValueError):
            build.validate_core(inputs, pin)
        original = self.root / 'original'
        original.write_bytes(b'original')
        library.symlink_to(original)
        with self.assertRaises(ValueError):
            build.validate_core(inputs, pin)
        library.unlink()
        library.write_bytes(b'original')
        (inputs / 'inputs.json').write_text(json.dumps(dict(metadata, pinned=False)))
        with self.assertRaises(ValueError):
            build.validate_core(inputs, pin)
        (inputs / 'inputs.json').write_text(json.dumps(metadata))
        library.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            build.validate_core(inputs, pin)
        metadata['librarySha256'] = build.sha(library)
        (inputs / 'inputs.json').write_text(json.dumps(metadata))
        with self.assertRaisesRegex(ValueError, 'pinned'):
            build.validate_core(inputs, pin)

    @patch('build.toolchain', return_value=['sdk'])
    def test_key_tracks_source_fixture_suite_dependencies_and_toolchain(self, tools):
        key = build.fingerprint(self.root, 'rev', 'pages')
        self.assertIsNotNone(key)
        self.assertNotEqual(key, build.fingerprint(self.root, 'other', 'pages'))
        self.assertNotEqual(key, build.fingerprint(self.root, 'rev', 'medium'))
        for folder in (build.SUITE, *build.LOCAL_INPUTS):
            file = self.root / folder / 'change'
            file.touch()
            self.assertNotEqual(key, build.fingerprint(self.root, 'rev', 'pages'))
            file.unlink()
        tools.return_value = ['other']
        self.assertNotEqual(key, build.fingerprint(self.root, 'rev', 'pages'))
        tools.return_value = None
        unknown = build.fingerprint(self.root, 'rev', 'pages')
        self.assertNotEqual(key, unknown)
        self.assertNotEqual(unknown, build.fingerprint(self.root, 'other', 'pages'))

    def git(self, *args):
        subprocess.run(['git', *args], cwd=self.root, check=True, capture_output=True)

    def commit_workspace(self):
        self.git('init', '-q')
        profile = self.root / build.PROFILE
        profile.parent.mkdir(parents=True, exist_ok=True)
        profile.write_text('template')
        self.git('add', '.')
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')

    def test_repository_workspace_inputs(self):
        # Exercise the actual checkout so new source layouts are checked before packaging.
        files = build.workspace_files('HEAD')
        self.assertIn(build.APP / 'entry/src/main/module.json5', files)
        self.assertIn(Path('native/cores/sing-box/core_adapter.cpp'), files)

    def test_workspace_excludes_only_separate_core_build_inputs(self):
        root = self.root.resolve()
        core = root / 'native/cores/sing-box'
        adapter = core / 'adapter'
        adapter.mkdir(parents=True)
        bridge = core / 'core_adapter.cpp'
        bridge.write_text('bridge')
        (adapter / 'main.go').write_text('package main')
        self.commit_workspace()
        with patch('build.ROOT', root):
            first = build.workspace_files('HEAD')
            self.assertEqual(first, {build.PROFILE: b'template', bridge.relative_to(root): b'bridge'})
            (adapter / 'main.go').write_text('changed')
            (adapter / 'routing_test.go').touch()
            (core / 'process-lookup.patch').touch()
            self.assertEqual(first, build.workspace_files('HEAD'))
            for unexpected in (core / 'other.go', adapter / 'other.unknown'):
                with self.subTest(path=unexpected):
                    unexpected.touch()
                    with self.assertRaisesRegex(ValueError, 'Unsupported workspace input'):
                        build.workspace_files('HEAD')
                    unexpected.unlink()

    def test_saved_sources_exclude_local_profile_and_deleted_files(self):
        root = self.root.resolve()
        profile = root / build.PROFILE
        profile.parent.mkdir(parents=True)
        source = profile.parent / 'Node.ets'
        source.write_text('committed')
        self.commit_workspace()
        with patch('build.ROOT', root):
            first = build.workspace_files('HEAD')
            profile.write_text('local signing material')
            (root / 'README.md').touch()
            self.assertEqual(first, build.workspace_files('HEAD'))
            source.write_text('staged')
            self.git('add', str(source))
            source.write_text('saved')
            new = source.with_name('Added.ets')
            new.write_text('added')
            snapshot = build.workspace_files('HEAD')
            self.assertEqual(snapshot[build.PROFILE], b'template')
            self.assertEqual(snapshot[source.relative_to(root)], b'saved')
            self.assertEqual(snapshot[new.relative_to(root)], b'added')
            source.unlink()
            self.assertNotIn(source.relative_to(root), build.workspace_files('HEAD'))
            source.symlink_to(profile)
            with self.assertRaisesRegex(ValueError, 'Linked'):
                build.workspace_files('HEAD')

    def test_unmanaged_report_prevents_pair_replacement(self):
        dest = self.root / 'pages'
        dest.mkdir()
        report = dest / 'results.json'
        report.write_text('[]')
        with self.assertRaisesRegex(ValueError, 'Unmanaged'):
            build.publish_pair(self.root / 'new', dest, 'pages')
        self.assertTrue(report.exists())

    def test_pair_requires_matching_key_and_both_verified_modules(self):
        pair = self.root / 'pair-example'
        pair.mkdir()
        hashes = {}
        for target, _ in build.TARGETS:
            path = pair / f'entry-{target}-unsigned.hap'
            module = 'entry' if target == 'default' else 'entry_test'
            with zipfile.ZipFile(path, 'w') as hap:
                hap.writestr('module.json', json.dumps(dict(app=dict(bundleName=build.BUNDLE),
                                                            module=dict(name=module))))
            hashes[path.name] = build.sha(path)
        manifest = dict(storage='ui-cache-v2', packages=hashes, key='key', revision='rev', fixture='pages')
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        self.assertTrue(build.reusable(pair, 'key', 'pages'))
        for key in ('changed', None):
            self.assertFalse(build.reusable(pair, key, 'pages'))
        hashes['extra.hap'] = 'unexpected'
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        self.assertFalse(build.reusable(pair, 'key', 'pages'))
        del hashes['extra.hap']
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        path.write_bytes(b'corrupt')
        self.assertFalse(build.reusable(pair, 'key', 'pages'))
