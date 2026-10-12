"""scripts/ci.py must never report skipped checks as passing and must reject unusable configuration."""

import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("ci", ROOT / "scripts" / "ci.py")
ci = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci)
OK = ("ok", [sys.executable, "-c", "pass"], ())
BAD = ("bad", [sys.executable, "-c", "raise SystemExit(1)"], ())
NEEDS_TOOL = ("needs tool", ["{PP_TOOL}", "-c", "pass"], ("PP_TOOL",))


def run(checks, environ):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = ci.main(checks, environ)
    return code, out.getvalue().splitlines()[-1] if out.getvalue() else err.getvalue()


class Summary(unittest.TestCase):
    def test_all_pass(self):
        self.assertEqual(run([OK], {}), (0, "PASS: 1/1 host checks passed, 0 NOT RUN; app build and device "
                                            "behaviour NOT RUN"))

    def test_skipped_check_is_not_a_pass(self):
        code, line = run([OK, NEEDS_TOOL], {})
        self.assertEqual(code, 0)
        self.assertTrue(line.startswith("NOT RUN: 1/1 host checks passed, 1 NOT RUN"), line)

    def test_strict_mode_fails_on_not_run(self):
        code, line = run([OK, NEEDS_TOOL], {"PP_CI_STRICT": "1"})
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("FAIL:"), line)

    def test_strict_mode_accepts_only_0_or_1(self):
        for value in ("true", "yes", ""):
            code, message = run([OK], {"PP_CI_STRICT": value})
            self.assertEqual(code, 2, value)
            self.assertIn("PP_CI_STRICT must be 0 or 1", message)

    def test_failure_wins(self):
        code, line = run([BAD, NEEDS_TOOL], {})
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("FAIL:"), line)


class Tools(unittest.TestCase):
    def test_bare_name_is_found_on_path(self):
        name = Path(sys.executable).name
        self.assertEqual(ci.tool_path(name) is not None, ci.shutil.which(name) is not None)
        code, line = run([NEEDS_TOOL], {"PP_TOOL": sys.executable})
        self.assertEqual(code, 0, line)

    def test_unusable_tool_fails_instead_of_being_skipped(self):
        code, line = run([NEEDS_TOOL], {"PP_TOOL": "no-such-tool-for-proxypane-ci"})
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("FAIL:"), line)


if __name__ == "__main__":
    unittest.main()
