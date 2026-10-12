#!/usr/bin/env python3
"""Local CI entry: every host-side check, in order, with one PASS/FAIL/NOT RUN line each.

Covers repository rules, script tests, native host tests (bridge and M1 probe) and, when their
toolchains are given, the session coordinator tests and the native session tests (PP_NODE +
PP_TSC: Node with its Node-API headers, and TypeScript's tsc.js) and the sing-box session owner
tests (PP_GO: a Go toolchain). A suite whose tools are not given is reported NOT RUN; with
PP_CI_STRICT=1 (hosted CI) that counts as a failure.
It does not build the HarmonyOS app (apps/harmony/build.py) and proves nothing about devices.
"""

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
CHECKS = (
    ("repository rules", [sys.executable, "scripts/check.py"], ()),
    ("script tests", [sys.executable, "-m", "unittest", "discover", "scripts/tests"], ()),
    ("native bridge host tests", [sys.executable, "native/bridge/tests/run_tests.py"], ()),
    ("probe TCP engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tcp_probe_engine_tests.py"], ()),
    ("probe TUN engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tun_echo_engine_tests.py"], ()),
    ("session coordinator tests",
     [sys.executable, "tests/session/run_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"], ("PP_NODE", "PP_TSC")),
    ("native session tests",
     [sys.executable, "native/bridge/tests/run_session_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"],
     ("PP_NODE", "PP_TSC")),
    ("sing-box session owner tests",
     [sys.executable, "native/cores/sing-box/tests/run_tests.py", "--go", "{PP_GO}"], ("PP_GO",)),
)


def main():
    strict = os.environ.get("PP_CI_STRICT") == "1"
    failed = not_run = 0
    for name, command, tools in CHECKS:
        missing = [tool for tool in tools if not os.environ.get(tool)]
        if missing:
            not_run += 1
            print(f"NOT RUN: {name} (set {', '.join(missing)})")
            continue
        command = [os.path.abspath(os.environ[part[1:-1]]) if part.startswith("{") else part for part in command]
        result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
        print(f"{'PASS' if result.returncode == 0 else 'FAIL'}: {name}")
        if result.returncode != 0:
            failed += 1
            print((result.stdout + result.stderr)[-2000:], file=sys.stderr)
    ran = len(CHECKS) - not_run
    verdict = "FAIL" if failed or (strict and not_run) else "PASS"
    print(f"{verdict}: {ran - failed}/{ran} host checks passed, {not_run} NOT RUN"
          f"{' (strict: NOT RUN fails)' if strict and not_run else ''}; app build and device behaviour NOT RUN")
    return 1 if verdict == "FAIL" else 0


if __name__ == "__main__":
    sys.exit(main())
