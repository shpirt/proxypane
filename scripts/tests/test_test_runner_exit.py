"""Exercise the CLI exit codes that a parent mutation runner actually observes."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SUITES = {'profile': 'manager.test.cjs', 'session': 'client.test.cjs'}
# Shorten only the inner subprocess budget: exercise an actual child timeout, not the outer watchdog.
SHORT_TIMEOUT = """import runpy, subprocess, sys
original = subprocess.run
def quick(*args, **kwargs):
    kwargs['timeout'] = 0.1
    return original(*args, **kwargs)
subprocess.run = quick
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
"""


class TestRunnerExit(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)
        self.node = self.work / 'fake-node'
        self.node.write_text(f'#!{sys.executable}\n'
                             'import os, signal, sys, time\n'
                             "mode = os.environ['PP_FAKE_NODE']\n"
                             "if mode == 'sleep': time.sleep(10)\n"
                             "if mode == 'signal': os.kill(os.getpid(), signal.SIGTERM)\n"
                             'sys.exit(int(mode))\n')
        self.node.chmod(0o755)

    def invoke(self, suite, mode, *, compile_only=False):
        runner = ROOT / 'tests' / suite / 'run_tests.py'
        command = [sys.executable]
        if mode == 'sleep':
            command += ['-c', SHORT_TIMEOUT]
        node = self.work / 'absent' if mode == 'missing' else self.node
        command += [str(runner), '--node', str(node), '--tsc', 'fake-tsc',
                    '--compile-only' if compile_only else '--compiled-ts', str(self.work)]
        if not compile_only:
            command += ['--only', SUITES[suite]]
        return subprocess.run(command, capture_output=True, text=True, timeout=5,
                              env={**os.environ, 'PP_FAKE_NODE': mode})

    def test_only_exit_one_from_test_is_an_expected_failure(self):
        for suite in SUITES:
            for mode, expected in [('0', 0), ('1', 1), ('2', 4), ('3', 4), ('signal', 4),
                                   ('missing', 4), ('124', 124), ('sleep', 124)]:
                with self.subTest(suite=suite, mode=mode):
                    result = self.invoke(suite, mode)
                    self.assertEqual(result.returncode, expected, result.stderr)
                    if mode == 'signal':
                        self.assertIn(str(-signal.SIGTERM), result.stderr)

    def test_compile_diagnostics_timeout_and_runner_error(self):
        for suite in SUITES:
            for mode, expected in [('1', 3), ('2', 3), ('signal', 4), ('missing', 4),
                                   ('124', 124), ('sleep', 124)]:
                with self.subTest(suite=suite, mode=mode):
                    result = self.invoke(suite, mode, compile_only=True)
                    self.assertEqual(result.returncode, expected, result.stderr)


if __name__ == '__main__':
    unittest.main()
