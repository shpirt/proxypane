"""Change selection, skipped suites and commit equivalence."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import affected as a


class AffectedTests(unittest.TestCase):
    def test_union_and_unknown(self):
        self.assertEqual(a.select(['README.md'])['host'], [a.REPO])
        plan = a.select(['modules/contract/UiNodesController.ts', 'apps/harmony/vpn/Index.ts'])
        self.assertEqual(plan['ui']['pages'], ['N04'])
        self.assertIn('N03', plan['ui']['latency'])
        self.assertTrue(plan['manual'])
        self.assertEqual(set(a.select(['unknown'])['host']), a.ALL)
        self.assertTrue(a.select(['unknown'])['manual'])

    def test_committed_and_saved_inputs_are_distinct(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)):
            def git(*args):
                subprocess.run(['git', *args], cwd=tmp, capture_output=True, check=True)
            git('init', '-q')
            path = Path(tmp) / 'file.ts'
            path.write_text('one')
            git('add', '.')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
            key = a.host_key([a.UI], committed=True)
            self.assertEqual(a.host_key([a.UI]), key)
            (Path(tmp) / 'README.md').touch()
            self.assertEqual(a.host_key([a.UI]), key)
            path.rename(Path(tmp) / 'new.ts')
            self.assertNotEqual(a.host_key([a.UI]), key)
            plan = a.plan('HEAD')
            self.assertEqual(set(plan['why']), {'README.md', 'file.ts', 'new.ts'})
            git('add', '-A')
            self.assertNotEqual(a.host_key([a.UI]), key)

    def test_incomplete_or_unavailable_runs_cannot_be_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'summary.json').write_text('{"finished":false,"result":"PASS"}')
            (root / 'results.json').write_text('[]')
            self.assertFalse(a.usable_run(root, 'pages', ['N04'], 'sm'))

    def test_skipped_suite_is_not_success(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                patch.object(a, 'host_key', return_value=None), patch.object(a.ci, 'main', return_value=0), \
                patch.dict(a.os.environ, {}, clear=True), contextlib.redirect_stdout(io.StringIO()):
            selection = dict(host=[a.SESSION], manual=[], ui={}, base='base')
            self.assertEqual(a.execute(selection, SimpleNamespace(reuse=None)), 2)
            receipt = next(Path(tmp).glob('build/checks/*.json'))
            self.assertEqual(json.loads(receipt.read_text())['host'], 'NOT RUN')
