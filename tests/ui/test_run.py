"""Host-only checks for the Hypium result gate. Never connects to a device."""
from pathlib import Path
from types import SimpleNamespace
import json
import tempfile
import unittest
from unittest.mock import patch

from run import BUNDLE, PACKAGES, cases_for, classify, run, sha

PASS = """OHOS_REPORT_SUM: 1
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_STATUS: test=Home
OHOS_REPORT_STATUS_CODE: 1
OHOS_REPORT_STATUS: test=Home
OHOS_REPORT_STATUS_CODE: 0
OHOS_REPORT_RESULT: stream=Tests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0
TestFinished-ResultCode: 0
user test finished.
"""


class ReportTest(unittest.TestCase):
    def test_only_requested_case_counts(self):
        self.assertEqual(classify(PASS, 'Home'), 'passed')
        self.assertNotEqual(classify(PASS, 'N01'), 'passed')
        for output in (PASS + PASS, PASS[:-12], PASS.replace('Ignore: 0', 'Ignore: 1'),
                       PASS.replace('STATUS_CODE: 0', 'STATUS_CODE: -1'),
                       PASS.replace('Pass: 1', 'Pass: 0'), PASS.replace('ProxyPane', 'Other')):
            self.assertNotEqual(classify(output, 'Home'), 'passed')

    def test_empty_selection_is_not_success(self):
        output = PASS.replace('SUM: 1', 'SUM: 0').replace('run: 1', 'run: 0').replace('Pass: 1', 'Pass: 0')
        self.assertEqual(classify(output, 'Absent'), 'undiscovered')

    def test_only_target_failure_counts_as_reproduction(self):
        output = PASS.replace('Home', 'N01').replace('Error: 0, Pass: 1', 'Error: 1, Pass: 0')
        output = output.replace('STATUS_CODE: 0', 'STATUS_CODE: -1')
        self.assertEqual(classify(output + 'Error in N01, No tile\n', 'N01'), 'unexpected failure')
        self.assertEqual(classify(output + 'Error in N01, N01_STALE header=Beryl selected=Atlas\n', 'N01'), 'stale')

    def test_fixture_scope(self):
        self.assertEqual(cases_for('none'), ('N01',))
        self.assertEqual(cases_for('stale'), ('N02',))
        self.assertEqual(set(cases_for('latency')), {'N01', 'N02', 'N03', 'P01', 'H01', 'H02'})
        with self.assertRaises(ValueError):
            cases_for('unknown')

    def test_sorted_selection_requires_the_exact_failure(self):
        output = PASS.replace('Home', 'N02').replace('Error: 0, Pass: 1', 'Error: 1, Pass: 0')
        output = output.replace('STATUS_CODE: 0', 'STATUS_CODE: -1')
        self.assertEqual(classify(output + 'Error in N02, N02_STALE sorted=Beryl selected=Atlas\n', 'N02'),
                         'wrong sorted selection')
        self.assertEqual(classify(output + 'Error in N02, Missing Beryl\n', 'N02'), 'unexpected failure')

    def check_report(self, fixture, screenshot, expected):
        def command(cmd, **kwargs):
            args = cmd[3:]
            if 'param' in args:
                return SimpleNamespace(stdout={'const.product.devicetype': 'phone', 'const.product.model': 'emulator',
                                               'const.ohos.apiversion': '26'}[args[-1]])
            if 'test' in args:
                case = args[args.index('class') + 1].split('#')[1]
                return SimpleNamespace(stdout=PASS.replace('Home', case))
            if args[0] == 'file':
                Path(args[-1]).write_bytes(screenshot)
                return SimpleNamespace(stdout='')
            if args[1].startswith('pidof'):
                return SimpleNamespace(stdout='idle')
            if '-n' in args:
                info = dict(debug=True, appProvisionType='debug', moduleName='entry_test', appId=BUNDLE + '_',
                            updateTime=1)
                return SimpleNamespace(stdout=BUNDLE + ':\n' + json.dumps(info))
            if '-a' in args:
                return SimpleNamespace(stdout='')
            if 'force-stop' in args:
                return SimpleNamespace(stdout='force stop process successfully.')
            self.assertEqual(args[0], 'install')
            return SimpleNamespace(stdout='install bundle successfully\n' * 2)

        with tempfile.TemporaryDirectory() as folder, patch('run.verify_hap'), \
                patch('run.subprocess.run', side_effect=command), patch('builtins.print'):
            pair = Path(folder)
            for name in PACKAGES:
                (pair / name).write_bytes(b'test')
            manifest = dict(packages={name: sha(pair / name) for name in PACKAGES}, fixture=fixture, revision='test')
            (pair / 'manifest.json').write_text(json.dumps(manifest))
            args = SimpleNamespace(pair=pair, target='127.0.0.1:5555', hdc='hdc', rounds=1, controls=False)
            if screenshot == b'invalid':
                with self.assertRaisesRegex(RuntimeError, 'Missing screenshot'):
                    run(args)
            else:
                self.assertEqual(run(args), int(expected == 'FAIL'))
            rows = json.loads(next(pair.glob('*/results.json')).read_text())
            self.assertEqual(rows[1]['result'], expected)

    def test_undetected_mutation_fails_report(self):
        self.check_report('stale', b'', 'FAIL')

    def test_capture_error_fails_report(self):
        self.check_report('none', b'invalid', 'FAIL')

    def test_normal_run_accepts_captured_evidence(self):
        self.check_report('latency', b'\x89PNG\r\n\x1a\n', 'PASS')

    @patch('run.subprocess.run')
    def test_changed_pair_stops_before_device_access(self, command):
        with tempfile.TemporaryDirectory() as folder:
            pair = Path(folder)
            for name in PACKAGES:
                (pair / name).write_bytes(b'original')
            hashes = {name: sha(pair / name) for name in PACKAGES}
            (pair / 'manifest.json').write_text(json.dumps({'packages': hashes}))
            (pair / PACKAGES[1]).write_bytes(b'unrelated')
            with self.assertRaisesRegex(ValueError, 'Mismatched artifacts'):
                run(SimpleNamespace(pair=pair))
            command.assert_not_called()


if __name__ == '__main__':
    unittest.main()
