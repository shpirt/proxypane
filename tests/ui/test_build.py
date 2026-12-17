"""Offline checks for UI build inputs and disposable package reuse."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import build


class BuildTest(unittest.TestCase):
    def test_ordinary_package_rejects_test_bundle_and_injected_code(self):
        path = self.root / 'entry.hap'
        for bundle, code in [('com.shpirt.proxypane', b'normal'), (build.BUNDLE, b'normal'),
                             ('com.shpirt.proxypane', b'UITestPages'), ('com.shpirt.proxypane', b'ui-policy')]:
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

    def test_sidecar_cannot_repin_a_modified_library(self):
        inputs = self.root / '.core-inputs'
        library = inputs / 'libppsingbox.so'
        library.write_bytes(b'original')
        pin = dict(id='sing-box', familyId='sing-box', revision='rev',
                   build=dict(abi='abi', library=library.name, artifactSha256=build.sha(library)))
        (inputs / 'core.cmake').write_text('set(PP_CORE_ID "sing-box")\nset(PP_CORE_LIBRARY "libppsingbox.so")\n')
        metadata = dict(coreId='sing-box', familyId='sing-box', revision='rev', abi='abi',
                        pinned=True, librarySha256=build.sha(library))
        (inputs / 'inputs.json').write_text(json.dumps(metadata))
        build.validate_core(inputs, pin)
        library.write_bytes(b'changed')
        metadata['librarySha256'] = build.sha(library)
        (inputs / 'inputs.json').write_text(json.dumps(metadata))
        with self.assertRaisesRegex(ValueError, 'pinned'):
            build.validate_core(inputs, pin)

    @patch('build.toolchain', return_value=['sdk'])
    def test_key_tracks_commit_fixture_suite_dependencies_and_toolchain(self, tools):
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
        self.assertIsNone(build.fingerprint(self.root, 'rev', 'pages'))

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
        manifest = dict(storage='ui-cache-v1', packages=hashes, key='key', revision='rev', fixture='pages')
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        self.assertEqual(build.reusable(self.root, 'key', 'rev', 'pages'), pair)
        for key in ('changed', None):
            self.assertIsNone(build.reusable(self.root, key, 'rev', 'pages'))
        hashes['extra.hap'] = 'unexpected'
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        self.assertIsNone(build.reusable(self.root, 'key', 'rev', 'pages'))
        del hashes['extra.hap']
        (pair / 'manifest.json').write_text(json.dumps(manifest))
        path.write_bytes(b'corrupt')
        self.assertIsNone(build.reusable(self.root, 'key', 'rev', 'pages'))
