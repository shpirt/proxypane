"""Host-only checks for the Hypium result gate. Never connects to a device."""
from pathlib import Path
from types import SimpleNamespace
import json
import tempfile
import unittest
from unittest.mock import patch

from run import PACKAGES, classify, run, sha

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
