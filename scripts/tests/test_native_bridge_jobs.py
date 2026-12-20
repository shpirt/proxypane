"""Check the bridge host runner's concurrency budget without invoking a real compiler."""

import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import threading
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('native_bridge_runner', ROOT / 'native/bridge/tests/run_tests.py')
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class BridgeJobs(unittest.TestCase):
    def test_default_stops_after_first_compile_failure(self):
        with patch.object(runner.subprocess, 'run', side_effect=OSError('missing compiler')) as run, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(runner.main([]), 1)
        self.assertEqual(run.call_count, 1)
        self.assertIn(runner.TARGETS[0][0] + ' (compile)', err.getvalue())

    def test_invalid_budget_does_not_start_targets(self):
        with patch.object(runner, 'run_target') as target, contextlib.redirect_stderr(io.StringIO()):
            for jobs in ('0', str(len(runner.TARGETS) + 1)):
                with self.assertRaises(SystemExit) as exc:
                    runner.main(['--jobs', jobs])
                self.assertEqual(exc.exception.code, 2)
            target.assert_not_called()

    def test_parallel_compile_overlap_and_test_failure(self):
        # Hold the first two compile calls at a barrier, without timing a real workload.
        both = threading.Barrier(2, timeout=5)
        lock = threading.Lock()
        active = peak = 0
        completed = []

        def invoke(cmd, **kwargs):
            nonlocal active, peak
            if '-o' in cmd:
                with lock:
                    active += 1
                    peak = max(peak, active)
                if Path(cmd[-1]).name in {t[0] for t in runner.TARGETS[:2]}:
                    both.wait()
                with lock:
                    active -= 1
            else:
                name = Path(cmd[0]).name
                with lock:
                    completed.append(name)
                if name == 'control_server_engine_test':
                    raise subprocess.CalledProcessError(1, cmd)

        with patch.object(runner.subprocess, 'run', side_effect=invoke), contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(runner.main(['--jobs', '2']), 1)
        self.assertEqual(peak, 2)
        self.assertCountEqual(completed, [target[0] for target in runner.TARGETS])
        self.assertIn('control_server_engine_test (test)', err.getvalue())


if __name__ == '__main__':
    unittest.main()
