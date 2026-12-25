"""Unit tests for scripts/preflight.py."""

import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS_DIR))
import affected  # noqa: E402
import ci  # noqa: E402

SPEC = importlib.util.spec_from_file_location("scripts_preflight", SCRIPTS_DIR / "preflight.py")
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)


class PreflightDiscoveryTests(unittest.TestCase):
    def test_discover_env_preserves_explicit_and_finds_local_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tsc = root / "scripts/lint/node_modules/typescript/lib/tsc.js"
            tsc.parent.mkdir(parents=True)
            tsc.write_text("// tsc")
            venv_ruff = root / ".venv/bin/ruff"
            venv_ruff.parent.mkdir(parents=True)
            venv_ruff.write_text("#!/bin/sh\n")

            def fake_which(name):
                return {"node": "/usr/local/bin/node", "go": "/usr/local/bin/go"}.get(name)

            base = {"PP_NODE": "/custom/missing/node"}
            env, sources = preflight.discover_env(base, root=root, which=fake_which)
            self.assertEqual(env["PP_NODE"], "/custom/missing/node")
            self.assertEqual(env["PP_TSC"], str(tsc))
            self.assertEqual(env["PP_RUFF"], str(venv_ruff))
            self.assertEqual(env["PP_GO"], "/usr/local/bin/go")
            self.assertEqual(sources, {"PP_NODE": "env", "PP_TSC": "auto", "PP_RUFF": "auto", "PP_GO": "auto"})
            self.assertNotIn("PP_TSC", base)

    def test_resolve_default_base_prefers_origin_main_then_main(self):
        with patch.object(preflight.subprocess, "run") as run:
            run.return_value = subprocess.CompletedProcess([], 0)
            self.assertEqual(preflight.resolve_default_base(Path(".")), "origin/main")

            run.side_effect = [subprocess.CompletedProcess([], 1), subprocess.CompletedProcess([], 0)]
            self.assertEqual(preflight.resolve_default_base(Path(".")), "main")

            run.side_effect = [subprocess.CompletedProcess([], 1), subprocess.CompletedProcess([], 1)]
            with self.assertRaisesRegex(RuntimeError, "cannot resolve default base"):
                preflight.resolve_default_base(Path("."))


class PreflightRunTests(unittest.TestCase):
    def _run_main(self, argv, environ=None):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = preflight.main(argv, environ={} if environ is None else environ)
        return code, out.getvalue(), err.getvalue()

    def test_cli_conflicts_and_invalid_strict(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as cm:
            preflight.main(["--base", "main", "--all"], environ={})
        self.assertEqual(cm.exception.code, 2)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as cm:
            preflight.main(["--base", "main", "--with-mutations"], environ={})
        self.assertEqual(cm.exception.code, 2)

        code, _, err = self._run_main(["--all"], environ={"PP_CI_STRICT": "yes"})
        self.assertEqual(code, 2)
        self.assertIn("PP_CI_STRICT must be 0 or 1", err)

    def test_missing_host_tool_returns_2_unless_strict(self):
        plan = {"host": [affected.REPO, ci.PY_LINT], "ui": {}, "manual": []}
        env = {"PP_NODE": "/n", "PP_TSC": "/t", "PP_GO": "/g"}
        sources = {"PP_NODE": "auto", "PP_TSC": "auto", "PP_RUFF": "missing", "PP_GO": "auto"}
        with patch.object(preflight, "discover_env", return_value=(dict(env), sources)), \
                patch.object(preflight.affected, "plan", return_value=plan), \
                patch.object(preflight.ci, "main", return_value=0):
            code, out, _ = self._run_main(["--base", "main"])
            self.assertEqual(code, 2, out)
            self.assertIn("NOT RUN: local preflight incomplete", out)

        with patch.object(preflight, "discover_env", return_value=(dict(env), sources)), \
                patch.object(preflight.affected, "plan", return_value=plan), \
                patch.object(preflight.ci, "main", return_value=1):
            code, out, _ = self._run_main(["--base", "main", "--strict"])
            self.assertEqual(code, 1, out)
            self.assertIn("FAIL: local preflight failed", out)

    def test_affected_ark_lint_outcomes_and_reminders(self):
        plan = {
            "host": [affected.REPO],
            "ui": {"pages": ["N04"]},
            "manual": [affected.ARK_LINT, "real-device network regression"],
        }
        full_env = {"PP_NODE": "/n", "PP_TSC": "/t", "PP_RUFF": "/r", "PP_GO": "/g"}
        sources = {k: "auto" for k in full_env}
        for ark_status, strict, expected_code in (
            ("PASS", False, 0),
            ("NOT RUN", False, 2),
            ("NOT RUN", True, 1),
            ("FAIL", False, 1),
        ):
            with self.subTest(ark_status=ark_status, strict=strict), \
                    patch.object(preflight, "discover_env", return_value=(dict(full_env), sources)), \
                    patch.object(preflight.affected, "plan", return_value=plan), \
                    patch.object(preflight.ci, "main", return_value=0), \
                    patch.object(preflight, "run_ark_lint", return_value=ark_status):
                argv = ["--base", "main"] + (["--strict"] if strict else [])
                code, out, _ = self._run_main(argv)
                self.assertEqual(code, expected_code, out)
                self.assertIn(f"{ark_status}: DevEco ArkTS lint", out)
                self.assertIn("NOT RUN: emulator UI pages (N04)", out)
                self.assertIn("NOT RUN: manual check - real-device network regression", out)
                self.assertNotIn(f"manual check - {affected.ARK_LINT}", out)

    def test_all_and_with_mutations_invoke_expected_checks(self):
        full_env = {"PP_NODE": "/n", "PP_TSC": "/t", "PP_RUFF": "/r", "PP_GO": "/g"}
        sources = {k: "auto" for k in full_env}
        with patch.object(preflight, "discover_env", return_value=(dict(full_env), sources)), \
                patch.object(preflight.ci, "main", return_value=0) as ci_main, \
                patch.object(preflight, "run_ark_lint", return_value="PASS"):
            code, out, _ = self._run_main(["--with-mutations"])
            self.assertEqual(code, 0, out)
            names = [item[0] for item in ci_main.call_args.kwargs["checks"]]
            self.assertEqual(names, [item[0] for item in ci.CHECKS] + ["profile mutations", "session mutations"])
            self.assertTrue(ci_main.call_args.kwargs["require_all"])


if __name__ == "__main__":
    unittest.main()
