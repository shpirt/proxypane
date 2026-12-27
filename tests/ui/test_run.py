"""Host-only checks for the Hypium result gate. Never connects to a device."""
from pathlib import Path
from types import SimpleNamespace
import json
import tempfile
import unittest
from unittest.mock import patch

from run import BUNDLE, PACKAGES, cases_for, classify, run, run_locked, sha

# API 26 captures, omitting blank separators and timing fields.
PASS = """OHOS_REPORT_SUM: 1
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_STATUS: current=1
OHOS_REPORT_STATUS: id=JS
OHOS_REPORT_STATUS: numtests=1
OHOS_REPORT_STATUS: stream=
OHOS_REPORT_STATUS: test=Home
OHOS_REPORT_STATUS_CODE: 1
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_STATUS: current=1
OHOS_REPORT_STATUS: id=JS
OHOS_REPORT_STATUS: numtests=1
OHOS_REPORT_STATUS: stream=
OHOS_REPORT_STATUS: test=Home
OHOS_REPORT_STATUS_CODE: 0
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_RESULT: stream=Tests run: 1, Failure: 0, Error: 0, Pass: 1, Ignore: 0
OHOS_REPORT_CODE: 0
TestFinished-ResultCode: 0
TestFinished-ResultMsg: your test finished!!!
user test finished.
"""
EMPTY = """OHOS_REPORT_SUM: 0
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_STATUS: class=ProxyPane
OHOS_REPORT_RESULT: stream=Tests run: 0, Failure: 0, Error: 0, Pass: 0, Ignore: 0
OHOS_REPORT_CODE: 0
TestFinished-ResultCode: 0
TestFinished-ResultMsg: your test finished!!!
user test finished.
"""


def error(case, reason):
    return (PASS.replace('Home', case).replace('Error: 0, Pass: 1', 'Error: 1, Pass: 0')
            .replace('STATUS_CODE: 0', 'STATUS_CODE: -1')
            .replace('stream=\n', f'stream=Error in {case}, {reason}\n', 1))


class ReportTest(unittest.TestCase):
    @patch('run.run_locked')
    @patch('run.fcntl.flock', side_effect=BlockingIOError)
    def test_busy_emulator_stops_before_install(self, lock, execute):
        with self.assertRaisesRegex(RuntimeError, 'Another emulator'):
            run(SimpleNamespace())
        lock.assert_called_once()
        execute.assert_not_called()

    def test_only_requested_case_counts(self):
        self.assertEqual(classify(PASS, 'Home'), 'passed')
        self.assertNotEqual(classify(PASS, 'N01'), 'passed')
        for output in (PASS + PASS, PASS[:-12], PASS.replace('Ignore: 0', 'Ignore: 1'),
                       PASS.replace('STATUS_CODE: 0', 'STATUS_CODE: -1'),
                       PASS.replace('Pass: 1', 'Pass: 0'), PASS.replace('ProxyPane', 'Other')):
            self.assertNotEqual(classify(output, 'Home'), 'passed')

    def test_empty_selection_is_not_success(self):
        self.assertEqual(classify(EMPTY, 'Absent'), 'undiscovered')
        for line in ['OHOS_REPORT_STATUS: test=Home', 'OHOS_REPORT_STATUS_CODE: 1', 'OHOS_REPORT_SUM: 1']:
            self.assertNotEqual(classify(line + '\n' + EMPTY, 'Absent'), 'undiscovered')

    def test_conflicting_receipts_never_pass(self):
        for line in ['OHOS_REPORT_SUM: 0', 'TestFinished-ResultCode: 1', 'OHOS_REPORT_CODE: 1',
                     'OHOS_REPORT_STATUS_CODE: -1', 'user test finished.']:
            self.assertNotEqual(classify(line + '\n' + PASS, 'Home'), 'passed')

    def test_assertion_requires_matching_report_and_event_codes(self):
        output = (error('Home', 'expect false, actualValue is true')
                  .replace('Failure: 0, Error: 1', 'Failure: 1, Error: 0')
                  .replace('STATUS_CODE: -1', 'STATUS_CODE: -2'))
        self.assertNotEqual(classify(output, 'Home'), 'assertion')
        self.assertEqual(classify(output.replace('REPORT_CODE: 0', 'REPORT_CODE: -1'), 'Home'), 'assertion')

    def test_only_target_failure_counts_as_reproduction(self):
        self.assertEqual(classify(error('N01', 'No tile'), 'N01'), 'unexpected failure')
        self.assertEqual(classify(error('N01', 'N01_STALE header=Beryl selected=Atlas'), 'N01'), 'stale')

    def test_fixture_scope(self):
        self.assertEqual(cases_for('none'), ('N01',))
        self.assertEqual(cases_for('stale'), ('N02',))
        self.assertEqual(set(cases_for('latency')), {'N01', 'N02', 'N03', 'N05', 'P01', 'P02', 'P03', 'P04', 'P05', 'H01', 'H02'})
        with self.assertRaises(ValueError):
            cases_for('unknown')

    def test_sorted_selection_requires_the_exact_failure(self):
        self.assertEqual(classify(error('N02', 'N02_STALE sorted=Beryl selected=Atlas'), 'N02'),
                         'wrong sorted selection')
        self.assertEqual(classify(error('N02', 'Missing Beryl'), 'N02'), 'unexpected failure')

    def test_missing_tab_is_not_a_node_regression(self):
        self.assertEqual(classify(error('N01', 'Missing tab nodes'), 'N01'), 'nodes tab unavailable')

    def test_expansion_and_search_are_distinct(self):
        for step in ('N04_EXPAND_MISSING_BERYL', 'N04_SEARCH_MISSING_BERYL'):
            self.assertEqual(classify(error('N04', step), 'N04'), step)
        self.assertEqual(classify(error('N04', 'Wrong window breakpoint'), 'N04'), 'wrong window breakpoint')

    def test_page_scope_and_isolated_keyboard_cases(self):
        self.assertEqual(cases_for('medium'), ('C01', 'L02', 'L03'))
        self.assertEqual(cases_for('unclipped'), ('C01',))
        self.assertEqual(cases_for('pages'), ('N04', 'H03', 'S01', 'A01', 'A01Capacity', 'A02', 'C01', 'C02', 'L01Empty', 'L01Long', 'L02', 'L03'))

    def test_manual_batch_failures_are_distinct_and_never_report_input(self):
        for step in ('A01_STALE_MODE', 'A01_BYPASS_WRITE', 'BUNDLE_SHEET_INSET'):
            self.assertEqual(classify(error('A01', step), 'A01'), step)
        for case in ('A01Capacity', 'A02'):
            for step in ('BUNDLE_WARNING_LAYOUT', 'BUNDLE_WARNING_REASON', 'BUNDLE_WARNING_DISMISS'):
                self.assertEqual(classify(error(case, step), case), step)
            self.assertEqual(classify(error(case, 'BUNDLE_WARNING_REASON org.example'), case), 'unexpected failure')
        for step in ('A02_NEW_ROW', 'A02_EMPTY_SUBMIT', 'A02_EARLY_VALIDATION', 'A02_DOT_CARET', 'A02_INVALID_FOCUS',
                     'A02_CORRECTION_COVERED', 'A02_PARTIAL_SAVE', 'A02_TEXT_INSET', 'A02_SINGLE_ROW_SIZE', 'A02_TWO_ROW_SIZE',
                     'A02_WRONG_REMOVAL', 'A02_ACTION_MOVED', 'A02_WRONG_BATCH', 'A02_CONTINUE_ROW', 'BUNDLE_SHEET_INSET'):
            self.assertEqual(classify(error('A02', step), 'A02'), step)
        self.assertEqual(classify(error('A02', 'A02_WRONG_BATCH org.example'), 'A02'), 'unexpected failure')

    def test_adjacent_card_regression_fails_report(self):
        self.check_report('pages', b'\x89PNG\r\n\x1a\n', 'FAIL', changed=True)

    def test_unclipped_control_cannot_pass_with_identical_pixels(self):
        self.check_report('unclipped', b'\x89PNG\r\n\x1a\n', 'FAIL')

    def test_static_neighbour_passes(self):
        self.check_report('pages', b'\x89PNG\r\n\x1a\n', 'PASS')

    def test_missing_device_skips_before_install(self):
        self.check_report('latency', b'', 'NOT RUN', missing=True)

    def test_missing_visual_tool_stops_before_device_access(self):
        self.check_report('pages', b'', 'NOT RUN', no_magick=True)

    def test_visual_failure_releases_session_without_recording_raw_output(self):
        self.check_report('latency', b'', 'FAIL', fail_visual=True)

    def test_cleanup_failure_overrides_pass_and_stops_suite(self):
        self.check_report('latency', b'', 'FAIL', fail_release=True)

    def check_report(self, fixture, screenshot, expected, changed=False, *, missing=False,
                     fail_visual=False, fail_release=False, no_magick=False, width=None):
        calls = []
        private = 'PRIVATE_FIXTURE_VALUE'

        def command(cmd, **kwargs):
            calls.append(cmd)
            if cmd[1:] == ['list', 'targets']:
                return SimpleNamespace(stdout=private if missing else '127.0.0.1:5555\n')
            if cmd[0] == 'magick':
                return SimpleNamespace(stdout=Path(cmd[1]).read_bytes())
            args = cmd[3:]
            if 'ps -A -o NAME' in args:
                return SimpleNamespace(stdout='NAME\ninit\n')
            if 'ifconfig' in args:
                return SimpleNamespace(stdout='lo Link encap\nwlan0 Link encap')
            if 'dumpLayout' in args:
                return SimpleNamespace(stdout='DumpLayout saved to:' + args[-1])
            if args[1].startswith('rm -f '):
                return SimpleNamespace(stdout='removed')
            if 'param' in args:
                return SimpleNamespace(stdout={'const.product.devicetype': 'phone', 'const.product.model': 'emulator',
                                               'const.ohos.apiversion': '26'}[args[-1]])
            if 'test' in args:
                case = args[args.index('class') + 1].split('#')[1]
                if width and case != 'Home':
                    self.assertIn(['-s', 'width', width], [args[i:i + 3] for i in range(len(args))])
                    if width != 'sm':
                        return SimpleNamespace(stdout=error(case, 'Wrong window breakpoint'))
                if case == 'V01' and fail_visual:
                    return SimpleNamespace(stdout='incomplete ' + private)
                return SimpleNamespace(stdout=PASS.replace('Home', case))
            if args[0] == 'file' and 'pp-preflight-' in args[-2]:
                Path(args[-1]).write_text(json.dumps(dict(attributes=dict(
                    bundleName='com.ohos.sceneboard', id='GridSwiper_Stack_Swiper'))))
                return SimpleNamespace(stdout='')
            if args[0] == 'file':
                Path(args[-1]).write_bytes(screenshot + (b'changed' if changed and 'after' in str(args[-1]) else b''))
                return SimpleNamespace(stdout='')
            if args[1].startswith('pidof'):
                return SimpleNamespace(stdout='idle')
            if '-n' in args:
                info = dict(applicationInfo=dict(debug=True, appProvisionType='debug'), appId=BUNDLE + '_',
                            hapModuleInfos=[dict(moduleName='entry'), dict(moduleName='entry_test')],
                            updateTime=1)
                return SimpleNamespace(stdout=BUNDLE + ':\n' + json.dumps(info))
            if '-a' in args:
                return SimpleNamespace(stdout='ID: 100:\n\tcom.ohos.sceneboard')
            if 'force-stop' in args:
                if fail_release:
                    return SimpleNamespace(stdout='force stop process unsuccessfully.')
                return SimpleNamespace(stdout='force stop process successfully.')
            self.assertEqual(args[0], 'install')
            return SimpleNamespace(stdout='install bundle successfully\n' * 2)

        def tool(name):
            return None if no_magick and name == 'magick' else name

        with tempfile.TemporaryDirectory() as folder, patch('run.verify_hap'), patch('run.shutil.which', side_effect=tool), \
                patch('run.subprocess.run', side_effect=command), patch('builtins.print') as output:
            pair = Path(folder).resolve()
            for mocker in (patch('run.RUNS', pair), patch('run.verify_request')):
                mocker.start()
                self.addCleanup(mocker.stop)
            for name in PACKAGES:
                (pair / name).write_bytes(b'test')
            manifest = dict(packages={name: sha(pair / name) for name in PACKAGES}, fixture=fixture, revision='test')
            (pair / 'manifest.json').write_text(json.dumps(manifest))
            args = SimpleNamespace(pair=pair, target='127.0.0.1:5555', hdc='hdc', rounds=1, controls=False)
            if width:
                args.width = width
                args.case = ['N01']
            if fixture in ('pages', 'unclipped'):
                args.width = 'lg'
                args.case = ['C01']
            if fail_visual:
                args.case = ['V01']
            if missing or no_magick:
                self.assertEqual(run_locked(args), 2)
                self.assertEqual(calls, [] if no_magick else [['hdc', 'list', 'targets']])
                self.assertNotIn(private, str(output.call_args_list))
                return
            if fail_release:
                with self.assertRaisesRegex(RuntimeError, 'Cannot stop'):
                    run_locked(args)
                rows = json.loads(next(pair.glob('*/results.json')).read_text())
                self.assertEqual([row['result'] for row in rows], ['FAIL'])
                self.assertEqual(sum('test' in cmd for cmd in calls), 1)
                return
            if screenshot == b'invalid':
                with self.assertRaisesRegex(RuntimeError, 'Missing screenshot'):
                    run_locked(args)
            else:
                self.assertEqual(run_locked(args), int(expected == 'FAIL'))
            rows = json.loads(next(pair.glob('*/results.json')).read_text())
            self.assertEqual(rows[1]['result'], expected)
            if width:
                self.assertEqual(rows[1]['actual'], 'passed' if width == 'sm' else 'wrong window breakpoint')
                self.assertEqual(rows[1]['width'], width)
                self.assertEqual(json.loads(next(pair.glob('*/summary.json')).read_text())['width'], width)
            if fail_visual:
                self.assertEqual(rows[1]['actual'], 'incomplete')
                self.assertEqual(sum('force-stop' in cmd for cmd in calls), 2)
                self.assertNotIn(private, str(output.call_args_list))
                self.assertNotIn(folder, str(output.call_args_list))
                for path in pair.glob('*/*'):
                    self.assertNotIn(private.encode(), path.read_bytes())
            if fixture == 'unclipped':
                self.assertEqual(rows[1]['actual'], 'unclipped control escaped detection')
            if changed:
                self.assertEqual(rows[1]['actual'], 'adjacent card changed during swipe')

    def test_undetected_mutation_fails_report(self):
        self.check_report('stale', b'', 'FAIL')

    def test_capture_error_fails_report(self):
        self.check_report('none', b'invalid', 'FAIL')

    def test_latency_width_is_checked_and_recorded(self):
        for width, expected in [('lg', 'FAIL'), ('sm', 'PASS')]:
            with self.subTest(width=width):
                self.check_report('latency', b'\x89PNG\r\n\x1a\n', expected, width=width)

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
                run_locked(SimpleNamespace(pair=pair))
            command.assert_not_called()


if __name__ == '__main__':
    unittest.main()
