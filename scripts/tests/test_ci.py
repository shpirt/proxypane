"""scripts/ci.py must never report skipped checks as passing and must reject unusable configuration."""

import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("ci", ROOT / "scripts" / "ci.py")
ci = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci)
GO_TEST_SPEC = importlib.util.spec_from_file_location(
    "go_owner_run_tests", ROOT / "native" / "cores" / "sing-box" / "tests" / "run_tests.py"
)
go_owner_run_tests = importlib.util.module_from_spec(GO_TEST_SPEC)
GO_TEST_SPEC.loader.exec_module(go_owner_run_tests)
OK = ("ok", [sys.executable, "-c", "pass"], ())
BAD = ("bad", [sys.executable, "-c", "raise SystemExit(1)"], ())
NEEDS_TOOL = ("needs tool", ["{PP_TOOL}", "-c", "pass"], ("PP_TOOL",))


def run(checks, environ):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = ci.main(checks, environ)
    return code, out.getvalue().splitlines()[-1] if out.getvalue() else err.getvalue()


class Summary(unittest.TestCase):
    def test_lint_strict_missing_and_bad_paths(self):
        lint = [c for c in ci.CHECKS if c[0] in (ci.PY_LINT, ci.TS_LINT)]
        self.assertEqual(len(lint), 2)
        self.assertEqual(run(lint, {"PP_CI_STRICT": "1"})[0], 1)
        self.assertEqual(run(lint, {"PP_NODE": "/missing/node", "PP_RUFF": "/missing/ruff"})[0], 1)

    def test_lint_keeps_successful_warnings_and_propagates_errors(self):
        for code in (0, 1):
            command = [sys.executable, "-c", f"print('warning from lint'); raise SystemExit({code})"]
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(ci.main([(ci.TS_LINT, command, ())], {}), code)
            self.assertIn("warning from lint", out.getvalue())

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

    def test_combined_gate_keeps_earlier_failure_and_requires_tools(self):
        from unittest.mock import patch
        observed = []

        def simulate(checks, *, require_all):
            observed.extend(name for name, _, _ in checks)
            # Exercise the real aggregation: profile fails, later session check passes.
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return aggregate((BAD, OK), {}, require_all=require_all)

        aggregate = ci.main
        with patch.object(ci, 'main', side_effect=simulate):
            self.assertEqual(ci.cli(['--with-mutations']), 1)
        self.assertEqual(observed, [item[0] for item in ci.CHECKS] + [item[0] for item in ci.MUTATIONS])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(aggregate((NEEDS_TOOL,), {}, require_all=True), 1)

    def test_failure_wins(self):
        code, line = run([BAD, NEEDS_TOOL], {})
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("FAIL:"), line)

    def test_configured_bad_tool_fails_even_when_sibling_tool_is_missing(self):
        two_tools = ("two tools", ["{PP_FIRST}", "{PP_SECOND}"], ("PP_FIRST", "PP_SECOND"))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ci.main([two_tools], {"PP_FIRST": "/missing/first"})
        self.assertEqual(code, 1)
        self.assertIn("FAIL: two tools (PP_FIRST=/missing/first not found)", out.getvalue())

    def test_tool_path_respects_injected_path_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "fake-tool"
            fake.write_text("#!/bin/sh\n")
            fake.chmod(0o755)
            self.assertEqual(ci.tool_path("fake-tool", path_env=tmp), str(fake))
            self.assertIsNone(ci.tool_path("fake-tool", path_env=""))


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

    def test_both_consumers_use_the_only_compile_output(self):
        from unittest.mock import patch
        import subprocess
        tools = ('PP_NODE', 'PP_TSC')
        checks = [(name, [name], tools) for name in sorted(ci.SESSION_TS_CONSUMERS)]
        with patch.object(ci.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '', '')) as spawn:
            code, _ = run(checks, {key: sys.executable for key in tools})
        self.assertEqual(code, 0)
        commands = [entry.args[0] for entry in spawn.call_args_list]
        self.assertEqual(len(commands), len(checks) + 1)
        self.assertEqual(commands[0][-2], '--compile-only')
        shared = commands[0][-1]
        self.assertTrue(Path(shared).is_absolute())
        self.assertEqual(commands[1:], [[name, '--compiled-ts', shared] for name, _, _ in checks])

    def test_shared_session_ts_compile_failure_fails_consumers(self):
        checks = (
            ("session coordinator tests", [sys.executable, "-c", "pass"], ("PP_NODE", "PP_TSC")),
            ("native session tests", [sys.executable, "-c", "pass"], ("PP_NODE", "PP_TSC")),
        )
        orig = ci.prepare_shared_session_ts
        ci.prepare_shared_session_ts = lambda c, e, d: (False, "tsc error", 0.01)
        try:
            code, line = run(checks, {"PP_NODE": sys.executable, "PP_TSC": sys.executable})
        finally:
            ci.prepare_shared_session_ts = orig
        self.assertEqual(code, 1)
        self.assertTrue(line.startswith("FAIL: 0/2 host checks passed"), line)

    def test_go_cache_key_isolates_os_arch_and_version(self):
        a = go_owner_run_tests.scoped_cache_dir("/tmp/cache", "go version go1.26.7 darwin/arm64", "darwin", "arm64")
        b = go_owner_run_tests.scoped_cache_dir("/tmp/cache", "go version go1.26.8 darwin/arm64", "darwin", "arm64")
        c = go_owner_run_tests.scoped_cache_dir("/tmp/cache", "go version go1.26.7 linux/amd64", "linux", "amd64")
        self.assertNotEqual(a, b)
        self.assertNotEqual(a, c)
        self.assertNotEqual(b, c)


if __name__ == "__main__":
    unittest.main()
