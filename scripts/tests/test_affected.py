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
    def test_policy_execution_includes_selection_reload_and_mode(self):
        for name in ('PolicyExecution.ts', 'PolicyDecision.ts'):
            plan = a.select(['modules/contract/' + name])
            self.assertTrue({a.SESSION, a.PROFILE, a.DEVICE} <= set(plan['host']))
            self.assertEqual(plan['ui'], {'latency': ['H01', 'H02', 'N01', 'N02', 'N03', 'N05', 'P01', 'P02', 'P03', 'P04', 'P05']})
            self.assertTrue(plan['manual'])

    def test_lint_is_selected_by_language_and_project_inputs(self):
        for path in ('apps/harmony/entry/src/main/ets/HomeTab.ets', 'apps/harmony/code-linter.json5',
                     'modules/profile-store/harmony/HarmonyStore.ets', 'modules/contract/oh-package.json5',
                     'apps/harmony/entry/hvigorfile.ts', 'scripts/ark_lint.py'):
            self.assertIn(a.ARK_LINT, a.select([path])['manual'], path)
        for path in ('modules/contract/PolicyDecision.ts', 'tests/profile/tsconfig.json',
                     'scripts/lint/package-lock.json'):
            self.assertIn(a.ci.TS_LINT, a.select([path])['host'], path)
        self.assertIn(a.ci.PY_LINT, a.select(['tests/ui/test_runner.py'])['host'])
        self.assertNotIn(a.ARK_LINT, a.select(['modules/contract/Index.ts'])['manual'])

    def test_host_infrastructure_does_not_request_device_runs(self):
        plan = a.select(['.github/workflows/ci.yml', '.github/PULL_REQUEST_TEMPLATE.md',
                         'native/cores/sing-box/tests/run_tests.py'])
        self.assertEqual(set(plan['host']), a.ALL)
        self.assertFalse(plan['manual'] or plan['ui'])
        self.assertEqual(set(a.select(['scripts/preflight.py'])['host']), a.ALL)

    def test_toolchain_consumers_and_docs(self):
        for manifest in ('package.json', 'package-lock.json'):
            checks = a.select(['scripts/lint/' + manifest])['host']
            self.assertTrue({a.SESSION, a.PROFILE, a.NATIVE, a.DEVICE, a.ci.TS_LINT} <= set(checks))
        self.assertEqual(a.select(['CONTRIBUTING.md']), dict(host=[a.REPO], ui={}, manual=[]))
        plan = a.select(['apps/harmony/entry/src/ohosTest/ets/Grid.ets'])
        self.assertNotIn(a.ARK_LINT, plan['manual'])
        self.assertIn(a.UI, plan['host'])
        self.assertTrue(plan['ui'])
        self.assertIn(a.ARK_LINT, a.select(['apps/harmony/entry/src/ohosTest/module.json5'])['manual'])

    def test_guides_and_static_site(self):
        for path in ('SECURITY.md', 'tests/ui/README.md', 'spikes/sing-box/README.md',
                     'tests/device-fixtures/fault-protect.md'):
            self.assertEqual(a.select([path]), dict(host=[a.REPO], ui={}, manual=[]))
        plan = a.select(['site/en/index.html', 'site/styles.css'])
        self.assertEqual(plan['host'], [a.REPO])
        self.assertTrue(plan['manual'])
        self.assertEqual(set(a.select(['site/build.js'])['host']), a.ALL)
        self.assertIn(a.UI, a.select(['tests/ui/run.py', 'tests/ui/README.md'])['host'])

    def test_union_and_unknown(self):
        self.assertEqual(a.select(['README.md'])['host'], [a.REPO])
        plan = a.select(['modules/contract/UiNodesController.ts', 'apps/harmony/vpn/Index.ts'])
        self.assertEqual(plan['ui']['pages'], ['N04'])
        self.assertIn('N03', plan['ui']['latency'])
        self.assertTrue(plan['manual'])
        self.assertEqual(set(a.select(['unknown'])['host']), a.ALL)
        self.assertTrue(a.select(['unknown'])['manual'])

    def test_release_audit_coverage(self):
        home = a.select(['apps/harmony/entry/src/main/ets/components/HomeTab.ets'])
        self.assertEqual(home['ui']['pages'], ['H03'])
        self.assertEqual(home['ui']['latency'], ['H01', 'H02', 'P01', 'P02', 'P03', 'P04', 'P05'])
        for case in ['V01', 'V02']:
            self.assertIn(case, ' '.join(home['manual']))
        routing = a.select(['apps/harmony/vpn/singbox/RoutingPlan.ts'])
        self.assertEqual(routing['ui'], {'latency': [], 'pages': ['N04']})
        for suite in ['session', 'profile']:
            self.assertIn(a.SCRIPT, a.select([f'tests/{suite}/run_mutations.py'])['host'])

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

    def test_transport_timeout_records_failed_batch(self):
        def timeout(request):
            request.run_name = 'run-test'
            raise subprocess.TimeoutExpired('hdc', 90)

        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                patch.object(a.ci, 'main', return_value=0), patch.object(a.ui_build, 'build', return_value='pair'), \
                patch.object(a.ui_run, 'run', side_effect=timeout), contextlib.redirect_stdout(io.StringIO()):
            selection = dict(host=[a.REPO], manual=[], ui={'pages': ['N04']}, base='base')
            args = SimpleNamespace(reuse=None, target='local', width='lg')
            self.assertEqual(a.execute(selection, args), 1)
            record = json.loads(next(Path(tmp).glob('build/checks/*.json')).read_bytes())
            self.assertEqual(record['result'], 'FAIL')
            self.assertEqual(record['error'], 'TimeoutExpired')
            self.assertEqual(record['ui']['pages'], 'run-test')

    def test_real_consumers_and_shared_fixtures(self):
        suite = 'apps/harmony/entry/src/ohosTest/ets/test/'
        grid = a.select([suite + 'Grid.ets'])
        self.assertTrue({'N01', 'N03'} <= set(grid['ui']['latency']))
        self.assertEqual(a.select([suite + 'Profiles.ets'])['ui'], {'latency': [], 'pages': []})
        for path in ('tests/ui/visual.py', suite + 'Monitoring.ets'):
            self.assertTrue(a.select([path])['manual'])
        contract = a.select(['modules/contract/PolicySwitch.ts'])
        self.assertTrue(contract['manual'])
        self.assertIn(a.DEVICE, contract['host'])
        self.assertEqual(contract['ui']['latency'], ['H01', 'H02'])
        store = a.select(['modules/profile-store/ProfileManager.ts'])
        self.assertTrue({a.SESSION, a.PROFILE} <= set(store['host']))

    def test_input_drift_and_native_errors_leave_failed_receipts(self):
        for error in (None, a.ui_build.native_builder().BuildError('invalid')):
            with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                    patch.object(a.ci, 'main', return_value=0), patch.object(a.ui_build, 'build', side_effect=error), \
                    patch.object(a, 'host_key', side_effect=['before', 'after']), contextlib.redirect_stdout(io.StringIO()):
                selection = dict(host=[a.REPO, a.UI], manual=[], ui={'pages': ['N04']} if error else {}, base='base')
                args = SimpleNamespace(reuse=None, target='local', width='lg')
                self.assertEqual(a.execute(selection, args), 1)
                record = json.loads(next(Path(tmp).glob('build/checks/*.json')).read_bytes())
                self.assertEqual(record['result'], 'FAIL')
                self.assertTrue(record['finished'])
                self.assertEqual(record['error'], 'BuildError' if error else 'ValueError')
                self.assertEqual(record['plan'], selection)
                self.assertTrue(record['head'])

    def test_reuse_requires_finished_receipt_and_records_source(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                patch.object(a.ci, 'main', return_value=0) as run, patch.object(a, 'host_key', return_value='same'), \
                patch.dict(a.os.environ, {'PP_CI_STRICT': '0', 'PP_NODE': 'node', 'PP_RUFF': 'ruff'}), \
                contextlib.redirect_stdout(io.StringIO()):
            always = {a.REPO, a.ci.TS_LINT, a.ci.PY_LINT}
            selection = dict(host=sorted(always | {a.UI}), manual=[], ui={}, base='base')
            prior = Path(tmp) / 'prior.json'
            for finished in (True, False):
                prior.write_text(json.dumps(dict(host='PASS', key='same', ui={}, result='PASS', finished=finished)))
                self.assertEqual(a.execute(selection, SimpleNamespace(reuse=prior)), 0)
                self.assertEqual({c[0] for c in run.call_args.kwargs['checks']}, always if finished else always | {a.UI})
                path = next(Path(tmp).glob('build/checks/*.json'))
                self.assertEqual(json.loads(path.read_bytes())['reused'], {'host': prior.name} if finished else {})
                path.unlink()

    def test_latency_only_forwards_requested_width(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                patch.object(a.ci, 'main', return_value=0), patch.object(a.ui_build, 'build', return_value='pair'), \
                patch.object(a.ui_run, 'run', return_value=1) as run, contextlib.redirect_stdout(io.StringIO()):
            selection = dict(host=[a.REPO], manual=[], ui={'latency': ['N01']}, base='base')
            args = SimpleNamespace(reuse=None, target='local', width='lg')
            self.assertEqual(a.execute(selection, args), 1)
            self.assertEqual(run.call_args.args[0].width, 'lg')

    def test_width_change_cannot_reuse_latency_from_other_batch(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(a, 'ROOT', Path(tmp)), \
                patch.object(a.ci, 'main', return_value=0), patch.object(a, 'host_key', return_value='same'), \
                patch.object(a, 'usable_run', return_value=True) as verify, patch.dict(a.os.environ, {'PP_CI_STRICT': '0'}), \
                contextlib.redirect_stdout(io.StringIO()):
            prior = Path(tmp) / 'prior.json'
            prior.write_text(json.dumps(dict(host='PASS', key='same', result='PASS', finished=True,
                                             width='sm', ui={'latency': 'run-phone'})))
            selection = dict(host=[a.REPO, a.UI], manual=[], ui={'latency': ['N01']}, base='base')
            for width, expected in [('sm', 0), ('lg', 2), (None, 2)]:
                args = SimpleNamespace(reuse=prior, target=None, width=width)
                self.assertEqual(a.execute(selection, args), expected)
            verify.assert_called_once_with(a.ui_run.RUNS / 'run-phone', 'latency', ['N01'], 'sm')
