"""scripts/lint/ruff_check.py must enforce F401/F841 and fail if its self-check stops reporting them."""

import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("ruff_check", ROOT / "scripts" / "lint" / "ruff_check.py")
ruff_check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ruff_check)

FULL_PROBE_OUTPUT = (
    "probe.py:1:8: F401 [*] `os` imported but unused\n"
    "probe.py:3:5: F841 Local variable `x` is assigned to but never used\n"
    "probe.py:4:12: F821 Undefined name `y`\n"
)


class RuffRuleCheck(unittest.TestCase):
    def test_rules_include_unused_imports_and_variables(self):
        self.assertEqual(ruff_check.RULES, "E9,F63,F7,F82,F401,F841")

    def test_verify_rules_accepts_expected_probe_diagnostics(self):
        result = subprocess.CompletedProcess([], 1, FULL_PROBE_OUTPUT, "")
        with patch.object(ruff_check.subprocess, "run", return_value=result) as spawn:
            ruff_check.verify_rules("ruff")
        self.assertEqual(spawn.call_args.kwargs["input"], ruff_check.PROBE_SOURCE)

    def test_verify_rules_fails_when_probe_passes(self):
        result = subprocess.CompletedProcess([], 0, "", "")
        with patch.object(ruff_check.subprocess, "run", return_value=result):
            with self.assertRaisesRegex(SystemExit, "exited 0"):
                ruff_check.verify_rules("ruff")

    def test_verify_rules_fails_when_f401_or_f841_missing(self):
        for rule in ("F401", "F841"):
            filtered = "\n".join(line for line in FULL_PROBE_OUTPUT.splitlines() if f": {rule} " not in line)
            result = subprocess.CompletedProcess([], 1, filtered, "")
            with patch.object(ruff_check.subprocess, "run", return_value=result):
                with self.assertRaisesRegex(SystemExit, rule):
                    ruff_check.verify_rules("ruff")


if __name__ == "__main__":
    unittest.main()
