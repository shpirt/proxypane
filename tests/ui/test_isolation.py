"""Installation barriers and per-case reporting using only synthetic responses."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

from run import BUNDLE, PACKAGES, run_locked, sha
from test_run import PASS, error


class IsolationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in PACKAGES:
            (self.root / name).touch()
        self.args = SimpleNamespace(pair=self.root, target='127.0.0.1:5555', hdc='hdc', rounds=1, controls=False)
        self.calls = []
        self.fault = ''
        self.step = ''
        self.current = ''
        self.release_error = False

    def respond(self, cmd):
        self.calls.append(cmd)
        if cmd[1:] == ['list', 'targets']:
            return self.args.target
        args = cmd[3:]
        if 'param' in args:
            return {'const.product.devicetype': 'phone', 'const.product.model': 'emulator',
                    'const.ohos.apiversion': '26'}[args[-1]]
        if 'bm' in args:
            if '-a' in args:
                if self.fault == 'bad-list':
                    return 'error'
                return 'ID: 100:\n\tcom.ohos.sceneboard' + ('\n\t' + BUNDLE if self.fault == 'identity' else '')
            return BUNDLE + ':\n' + json.dumps(dict(appId=BUNDLE + '_', updateTime=1,
                applicationInfo=dict(debug=self.fault != 'identity', appProvisionType='debug'),
                hapModuleInfos=[dict(moduleName='entry'), dict(moduleName='entry_test')]))
        if 'ps -A -o NAME' in args:
            return 'NAME\ninit\n' + ('uitest\n' if self.fault == 'busy' else '')
        if 'dumpLayout' in args:
            return 'DumpLayout saved to:' + args[-1]
        if args[0] == 'file':
            if 'pp-preflight-' in args[-2]:
                attrs = dict(id='GridSwiper_Stack_Swiper', bundleName='com.ohos.sceneboard')
                if self.fault == 'locked':
                    attrs['id'] = 'ScreenLockRootComponent'
                if self.fault == 'foreign':
                    attrs['bundleName'] = 'other'
                Path(args[-1]).write_text(json.dumps(dict(attributes=attrs)))
            else:
                Path(args[-1]).write_bytes(b'\x89PNG\r\n\x1a\n')
            return ''
        if args[1].startswith('rm -f '):
            return 'removed'
        if 'ifconfig' in args:
            return 'lo Link encap\neth0 Link encap\n' + ('vpn-tun Link encap' if self.fault == 'vpn' else '')
        if args[0] == 'install':
            return 'install bundle successfully\n' * 2
        if 'test' in args:
            self.current = args[args.index('class') + 1].split('#')[1]
            return PASS if self.current == 'Home' else error(self.current, self.step)
        if 'force-stop' in args:
            return 'failure' if self.release_error and self.current != 'Home' else 'force stop process successfully.'
        if args[1].startswith('pidof'):
            return 'idle'
        self.fail('Unexpected device access')

    def execute(self, *cases):
        fixture = 'pages' if cases[0] == 'N04' else 'latency'
        self.args.case = cases
        self.args.width = 'sm' if fixture == 'pages' else None
        (self.root / 'manifest.json').write_text(json.dumps(dict(fixture=fixture,
            packages={name: sha(self.root / name) for name in PACKAGES})))
        with patch('run.verify_hap'), patch('run.shutil.which', return_value='tool'), redirect_stdout(io.StringIO()), \
                patch('run.subprocess.run', side_effect=lambda cmd, **kw: SimpleNamespace(stdout=self.respond(cmd))):
            return run_locked(self.args)

    def test_unconfirmed_device_never_installs_or_stops(self):
        for self.fault in ('busy', 'locked', 'foreign', 'vpn', 'bad-list', 'identity'):
            with self.subTest(fault=self.fault):
                if self.fault in ('bad-list', 'identity'):
                    with self.assertRaises(ValueError):
                        self.execute('N01')
                else:
                    self.assertEqual(self.execute('N01'), 2)
                self.assertFalse(any('install' in c or 'force-stop' in c for c in self.calls))

    def test_duplicate_cases_rejected_before_device_access(self):
        for case in ('V01', 'N01'):
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                self.execute(case, case)
        self.assertFalse(self.calls)

    def test_simultaneous_failures_preserve_step_and_unique_evidence(self):
        self.release_error = True
        self.step = 'N04_SEARCH_MISSING_BERYL'
        with self.assertRaisesRegex(RuntimeError, 'Cannot stop'):
            self.execute('N04')
        result = next(self.root.glob('*/results.json'))
        row = json.loads(result.read_text())[-1]
        self.assertEqual((row['scenario'], row['cleanup'], row['result']), (self.step, 'FAIL', 'FAIL'))
        self.assertTrue((result.parent / row['failureCapture']).is_file())
        token = next(c[c.index('evidence')+1] for c in self.calls if 'ProxyPane#N04' in c)
        self.assertIn(token, row['failureCapture'])

    def test_device_cleanup_is_independent_of_host_release(self):
        for self.step in ['Preference cleanup failed', 'Cleanup failed',
                          'FIXTURE_FAILED|N04_EXPAND_MISSING_BERYL', 'FIXTURE_FAILED|SCENARIO_PASSED']:
            self.assertEqual(self.execute('N04'), 1)
        rows = [json.loads(p.read_text())[-1] for p in self.root.glob('*/results.json')]
        self.assertCountEqual([row['scenario'] for row in rows],
                              ['original assertion unavailable'] * 2 + ['N04_EXPAND_MISSING_BERYL', 'passed'])
        for row in rows:
            self.assertEqual(row['deviceCleanup'], 'FAIL')
            self.assertEqual(row['hostRelease'], 'PASS')
            self.assertEqual(row['cleanup'], 'FAIL')
            self.assertEqual(row['result'], 'FAIL')

    def test_failed_assertion_can_have_successful_restoration(self):
        self.step = 'FIXTURE_OK|N04_SEARCH_MISSING_BERYL'
        self.assertEqual(self.execute('N04'), 1)
        row = json.loads(next(self.root.glob('*/results.json')).read_text())[-1]
        self.assertEqual((row['scenario'], row['cleanup'], row['result']),
                         ('N04_SEARCH_MISSING_BERYL', 'PASS', 'FAIL'))

    def test_grid_conditions_distinct_from_regression(self):
        for self.step in ('N01_LAYOUT_UNAVAILABLE', 'N01_WIDTH_UNAVAILABLE', 'N01_GRID_REGRESSION'):
            self.assertNotEqual(self.execute('N01'), 0)
        rows = [json.loads(path.read_text())[-1] for path in self.root.glob('*/results.json')]
        self.assertEqual({row['scenario']: row['result'] for row in rows},
                         dict(N01_LAYOUT_UNAVAILABLE='NOT RUN', N01_WIDTH_UNAVAILABLE='NOT RUN', N01_GRID_REGRESSION='FAIL'))
