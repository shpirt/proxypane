#!/usr/bin/env python3
"""Local CI entry: every host-side check, in order, with one PASS/FAIL line each.

Covers repository rules, script tests, the native bridge host tests and the M1 probe host tests.
It does not build the HarmonyOS app (that needs DevEco and the pinned core artifacts:
apps/harmony/build.py) and proves nothing about devices.
"""

from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
CHECKS = (
    ("repository rules", [sys.executable, "scripts/check.py"]),
    ("script tests", [sys.executable, "-m", "unittest", "discover", "scripts/tests"]),
    ("native bridge host tests", [sys.executable, "native/bridge/tests/run_tests.py"]),
    ("probe TCP engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tcp_probe_engine_tests.py"]),
    ("probe TUN engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tun_echo_engine_tests.py"]),
)


def main():
    failed = 0
    for name, command in CHECKS:
        result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
        print(f"{'PASS' if result.returncode == 0 else 'FAIL'}: {name}")
        if result.returncode != 0:
            failed += 1
            print((result.stdout + result.stderr)[-2000:], file=sys.stderr)
    print(f"{'FAIL' if failed else 'PASS'}: {len(CHECKS) - failed}/{len(CHECKS)} host checks; "
          "app build and device behaviour NOT RUN")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
