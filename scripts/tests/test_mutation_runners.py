"""Mutation runners must only accept targeted test failures; compile errors, timeouts, and survivors must fail."""

from contextlib import redirect_stderr
import io
import importlib.util
import subprocess
from unittest.mock import patch
from pathlib import Path
import os
import shutil
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


def load_module(name, rel_path):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


session_mut = load_module("session_run_mutations", "tests/session/run_mutations.py")
profile_mut = load_module("profile_run_mutations", "tests/profile/run_mutations.py")


class BaselineDiagnosticsTests(unittest.TestCase):
    def test_only_failed_baselines_emit_bounded_tails(self):
        command = [sys.executable, '-c', "import sys; print('prefix' + 'x'*1000 + 'end'); sys.exit('problem')"]
        output = io.StringIO()
        with redirect_stderr(output):
            self.assertEqual(session_mut.run_step(ROOT, command, 10), 1)
            self.assertEqual(session_mut.run_step(ROOT, command[:2] + ['print(1)'], 10, baseline='build'), 0)
            self.assertEqual(output.getvalue(), '')
            self.assertEqual(session_mut.run_step(ROOT, command, 10, baseline='session'), 1)
        self.assertNotIn('prefix', output.getvalue())
        for part in ['session baseline: exit 1', 'end', 'stderr tail: problem']:
            self.assertIn(part, output.getvalue())

    def test_timeout_retains_partial_output(self):
        output = io.StringIO()
        error = subprocess.TimeoutExpired(['test'], 5, output=b'partial', stderr=None)
        with patch.object(session_mut.subprocess, 'run', side_effect=error), redirect_stderr(output):
            self.assertEqual(session_mut.run_step(ROOT, ['test'], 5, baseline='build'), 124)
        self.assertIn('timeout after 5s', output.getvalue())
        self.assertIn('partial', output.getvalue())


class ClassifyOutcomeTests(unittest.TestCase):
    def check_runner(self, mod):
        # A bare exit 1 proves nothing about which assertion (if any) ran.
        self.assertFalse(mod.classify_outcome('test', 1, 'guard-removed')[0])
        passed, msg = mod.classify_outcome('test', 1, 'guard-removed', witnessed=True)
        self.assertTrue(passed, msg)
        self.assertTrue(msg.startswith("PASS: mutation rejected:"), msg)

        # 2. Mutation survived (exit 0) -> FAIL
        passed, msg = mod.classify_outcome("test", 0, "guard-removed")
        self.assertFalse(passed, msg)
        self.assertTrue(msg.startswith("FAIL: mutation survived:"), msg)

        # 3. Compile failure (stage=compile or exit 3) -> FAIL
        for stage, code in (("compile", 3), ("compile", 1), ("test", 3)):
            passed, msg = mod.classify_outcome(stage, code, "guard-removed")
            self.assertFalse(passed, (stage, code, msg))
            self.assertTrue(msg.startswith("FAIL: mutation compile error:"), msg)

        # 4. Timeout (exit 124) -> FAIL
        for stage in ("compile", "test"):
            passed, msg = mod.classify_outcome(stage, 124, "guard-removed")
            self.assertFalse(passed, (stage, msg))
            self.assertTrue(msg.startswith("FAIL: mutation timed out:"), msg)

        # 5. Unexpected runner error (e.g. bad args exit 2 or segfault) -> FAIL
        for code in (2, 139, -11):
            passed, msg = mod.classify_outcome("test", code, "guard-removed")
            self.assertFalse(passed, (code, msg))
            self.assertTrue(msg.startswith("FAIL: mutation runner error"), msg)

    def test_session_mutation_classifier(self):
        self.check_runner(session_mut)

    def test_profile_mutation_classifier(self):
        self.check_runner(profile_mut)


class WitnessTests(unittest.TestCase):
    def test_every_node_mutation_named_once_in_its_actual_test(self):
        for mod in (profile_mut, session_mut):
            for name, _, _, _, target in mod.MUTATIONS:
                if target == 'build':
                    continue
                lines = (Path(mod.__file__).parent / target).read_text().splitlines()
                sites = [line for line in lines if name in line.partition('// rejects: ')[2].strip().split(' | ')]
                self.assertEqual(len(sites), 1, name)

    def test_missing_evidence_never_passes(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            ok, reason = session_mut.check_target(root, [sys.executable, '-c', 'raise SystemExit(1)'],
                                                  5, 'guard', 'target.cjs', root)
            self.assertFalse(ok, reason)

    def test_only_build_backup_subtest_is_accepted(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            pkg = root / 'scripts/tests'
            pkg.mkdir(parents=True)
            for d in (pkg.parent, pkg):
                (d / '__init__.py').touch()
            entry = pkg / 'test_build_app.py'
            cmd = [sys.executable, '-B', str(ROOT / 'tests/mutation_outcome.py')]
            for message, body, expected in [('backup Extension', 'self.fail()', True),
                                            ('another case', 'self.fail()', False),
                                            ('backup Extension', 'raise RuntimeError()', False)]:
                with self.subTest(message=message, body=body):
                    entry.write_text('import unittest\nclass Package(unittest.TestCase):\n'
                                     ' def test_module_config(self):\n'
                                     f'  with self.subTest({message!r}): {body}\n')
                    ok, reason = session_mut.check_target(root, cmd, 5, 'backup Extension accepted', 'build', root)
                    self.assertEqual(ok, expected, reason)

    @unittest.skipUnless(os.environ.get('PP_NODE') or shutil.which('node'), 'requires Node for end-to-end witness control')
    def test_only_the_named_assertion_can_reject(self):
        helper = ROOT / 'tests' / 'mutation_failure.cjs'
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            script = root / 'target.cjs'
            for statement, expected in [
                ("assert.fail('different case')", False),
                ("assert.fail('different case') // rejects: elsewhere", False),
                ("require('./absent') // rejects: guard", False),
                ("throw new TypeError('unexpected') // rejects: guard", False),
                ("process.exit(1) // rejects: guard", False),
                ("assert.fail('detected regression') // rejects: guard", True),
            ]:
                with self.subTest(statement=statement):
                    # A shifted line number still identifies the same case.
                    script.write_text("const assert = require('node:assert/strict');\n\nasync function main() {\n" +
                                      statement + "\n}\nmain().catch(require(process.argv[2]));\n")
                    cmd = [os.environ.get('PP_NODE') or shutil.which('node'), str(script), str(helper)]
                    ok, reason = session_mut.check_target(root, cmd, 5, 'guard', script.name, root)
                    self.assertEqual(ok, expected, reason)


if __name__ == "__main__":
    unittest.main()
