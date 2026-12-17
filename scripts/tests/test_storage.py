"""Exercise reclamation on disposable trees only."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import storage  # noqa: E402


class StorageTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name)
        self.build = self.root / 'build'
        self.now = time.time()

    def run_cli(self, *args):
        with patch.object(storage, 'ROOT', self.root), patch.object(sys, 'argv', ['storage', *args]), \
                contextlib.redirect_stdout(io.StringIO()):
            storage.main()

    def archive(self, path):
        app = path / 'apps/harmony'
        base = app / 'entry/build/default'
        for name in ('cache', 'intermediates', 'outputs'):
            (base / name).mkdir(parents=True)
            (base / name / 'sample').write_text('test')
        (app / 'build-profile.json5').touch()
        return base

    def test_only_old_generated_folders_are_candidates(self):
        old = self.archive(self.build / 'history')
        protected = [self.archive(self.build / name) for name in ('release-demo', 'local-evidence', 'active')]
        (self.build / 'active/.git').touch()
        fresh = self.archive(self.build / 'fresh')
        (fresh / 'cache/.keep').touch()
        (fresh / 'intermediates/final.hap').touch()
        mixed = self.archive(self.build / 'mixed')
        (mixed / 'cache/preview.png').touch()
        (mixed / 'intermediates/link').symlink_to(old / 'cache')
        linked = self.build / 'link'
        linked.symlink_to(protected[0].parents[4], target_is_directory=True)
        self.assertEqual(set(storage.generated(self.build, self.now + 30)), {old / 'cache', old / 'intermediates'})
        self.assertEqual(list(storage.generated(self.build, self.now - 30)), [])

    def test_evidence_requires_opt_in_and_preserves_outputs(self):
        base = self.archive(self.root / 'private-evidence/run')
        for path in [base, *base.rglob('*')]:
            os.utime(path, (1, 1))
        args = ['--archives-before', '2020-01-01']
        self.run_cli(*args, '--apply')
        self.run_cli(*args, '--include-evidence')
        self.assertTrue((base / 'cache').exists())
        self.run_cli(*args, '--include-evidence', '--apply')
        self.assertFalse((base / 'cache').exists())
        self.assertFalse((base / 'intermediates').exists())
        self.assertTrue((base / 'outputs/sample').exists())

    def test_release_ancestors_protect_both_archive_roots_and_nested_artifacts(self):
        for parent in [self.build, self.root / 'private-evidence']:
            for name in ['Release', 'RELEASES', 'release_1', 'ReLeAsE-v2', 'releases.3']:
                base = self.archive(parent / 'old' / name / 'nested')
                for path in base.rglob('*'):
                    os.utime(path, (1, 1))
            mixed = self.archive(parent / 'mixed')
            (mixed / 'cache/Release_1').mkdir()
            for path in mixed.rglob('*'):
                os.utime(path, (1, 1))
            self.assertEqual(list(storage.generated(parent, self.now + 30)), [mixed / 'intermediates'])
        self.run_cli('--archives-before', '2020-01-01', '--include-evidence', '--apply')
        self.assertEqual(len(list(self.root.rglob('cache/sample'))), 12)
        self.assertEqual(len(list(self.root.rglob('intermediates/sample'))), 10)

    def test_pair_retention_preserves_pins_recent_reports_and_modified_files(self):
        pairs = []
        for i in range(5):
            pair = self.build / 'ui' / f'pair-{i}'
            pair.mkdir(parents=True)
            pairs.append(pair)
            hashes = {}
            for name in storage.PACKAGES:
                (pair / name).write_bytes(b'hap')
                hashes[name] = hashlib.sha256(b'hap').hexdigest()
            (pair / 'manifest.json').write_text(json.dumps(dict(storage='ui-cache-v1', packages=hashes, fixture='pages')))
            (pair / 'results.json').touch()
        (pairs[0] / '.keep').touch()
        (pairs[4] / storage.PACKAGES[0]).write_text('modified')
        for i, pair in enumerate(pairs):
            t = self.now - (9.5 - i) * 86400
            os.utime(pair, (t, t))
        # Even the third newest intact pair is protected while less than seven days old.
        self.assertEqual(list(storage.ui_packages(self.build / 'ui', self.now - 2 * 86400)), [])
        self.run_cli()
        self.assertTrue((pairs[1] / storage.PACKAGES[0]).exists())
        self.run_cli('--apply')
        for i, pair in enumerate(pairs):
            for name in storage.PACKAGES:
                self.assertEqual((pair / name).exists(), i != 1)
            self.assertTrue((pair / 'results.json').exists())
            self.assertTrue((pair / 'manifest.json').exists())
