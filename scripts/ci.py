#!/usr/bin/env python3
"""Local CI entry: every host-side check, in order, with one PASS/FAIL/NOT RUN line each.

Covers repository rules, TypeScript (PP_NODE + npm ci in scripts/lint), Ruff (PP_RUFF), script tests,
native host tests (bridge and M1 probe) and, when their
toolchains are given, the session coordinator, profile store and native session tests (PP_NODE +
PP_TSC: Node with its Node-API headers, and TypeScript's tsc.js) and the sing-box session owner
tests (PP_GO: a Go toolchain). A suite whose tools are not given is reported NOT RUN; with
PP_CI_STRICT=1 (hosted CI) that counts as a failure.
It does not build the HarmonyOS app (apps/harmony/build.py) and proves nothing about devices.
"""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
TS_LINT = "TypeScript lint"
PY_LINT = "Python lint"
CHECKS = (
    ("repository rules", [sys.executable, "scripts/check.py"], ()),
    (TS_LINT, ["{PP_NODE}", "scripts/lint/typescript.cjs"], ("PP_NODE",)),
    (PY_LINT, [sys.executable, "scripts/lint/ruff_check.py", "{PP_RUFF}"], ("PP_RUFF",)),
    ("script tests", [sys.executable, "-m", "unittest", "discover", "scripts/tests"], ()),
    ("UI runner host tests", [sys.executable, "-m", "unittest", "discover", "-s", "tests/ui"], ()),
    ("native bridge host tests", [sys.executable, "native/bridge/tests/run_tests.py"], ()),
    ("probe TCP engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tcp_probe_engine_tests.py"], ()),
    ("probe TUN engine host tests", [sys.executable, "spikes/harmony-vpn/tests/run_tun_echo_engine_tests.py"], ()),
    ("session coordinator tests",
     [sys.executable, "tests/session/run_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"], ("PP_NODE", "PP_TSC")),
    ("profile store tests",
     [sys.executable, "tests/profile/run_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"], ("PP_NODE", "PP_TSC")),
    ("native session tests",
     [sys.executable, "native/bridge/tests/run_session_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"],
     ("PP_NODE", "PP_TSC")),
    ("sing-box session owner tests",
     [sys.executable, "native/cores/sing-box/tests/run_tests.py", "--go", "{PP_GO}"], ("PP_GO",)),
    ("device fixture tests",
     [sys.executable, "tests/device-fixtures/run_tests.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"],
     ("PP_NODE", "PP_TSC")),
)
SESSION_TS_CONSUMERS = {"session coordinator tests", "native session tests", "device fixture tests"}
MUTATIONS = tuple(
    (
        f"{group} mutations",
        [sys.executable, f"tests/{group}/run_mutations.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"],
        ("PP_NODE", "PP_TSC"),
    )
    for group in ("profile", "session")
)


def tool_path(value, path_env=None):
    """An explicit path is made absolute; a bare name is looked up on PATH (None when not found)."""
    if os.sep in value or (os.altsep and os.altsep in value):
        return os.path.abspath(value)
    return shutil.which(value, path=path_env) if path_env is not None else shutil.which(value)


def prepare_shared_session_ts(checks, environ, out_dir):
    """Compile session TS once when both session TS consumers are runnable."""
    names = {name for name, _, _ in checks}
    if not SESSION_TS_CONSUMERS.issubset(names):
        return None
    node_raw, tsc_raw = environ.get("PP_NODE"), environ.get("PP_TSC")
    if not node_raw or not tsc_raw:
        return None
    path_env = environ.get("PATH")
    node, tsc = tool_path(node_raw, path_env=path_env), tool_path(tsc_raw, path_env=path_env)
    if node is None or tsc is None:
        return None
    t0 = time.monotonic()
    res = subprocess.run(
        [sys.executable, "tests/session/run_tests.py", "--node", node, "--tsc", tsc, "--compile-only", str(out_dir)],
        cwd=ROOT, capture_output=True, text=True,
    )
    elapsed = time.monotonic() - t0
    if res.returncode != 0:
        return False, (res.stdout + res.stderr)[-2000:], elapsed
    return True, "", elapsed


def main(checks=CHECKS, environ=os.environ, *, require_all=False):
    strict_value = environ.get("PP_CI_STRICT", "0")
    if strict_value not in ("0", "1"):
        print(f"FAIL: PP_CI_STRICT must be 0 or 1, not {strict_value!r}", file=sys.stderr)
        return 2
    strict = require_all or strict_value == "1"
    failed = not_run = 0
    with tempfile.TemporaryDirectory(prefix="proxypane-ci-session-ts-") as shared_dir:
        shared_ts = prepare_shared_session_ts(checks, environ, shared_dir)
        if shared_ts is not None and shared_ts[0]:
            print(f"PASS: shared session TS compile ({shared_ts[2]:.2f}s)")
        path_env = environ.get("PATH")
        for name, command, tools in checks:
            configured = {tool: environ[tool] for tool in tools if environ.get(tool)}
            resolved = {tool: tool_path(value, path_env=path_env) for tool, value in configured.items()}
            unresolved = [
                f"{tool}={configured[tool]}" for tool, path in resolved.items()
                if path is None or not Path(path).is_file()
            ]
            if unresolved:
                # A configured but unusable tool is a failure, not a skipped check.
                failed += 1
                print(f"FAIL: {name} ({', '.join(unresolved)} not found)")
                continue
            missing = [tool for tool in tools if tool not in configured]
            if missing:
                not_run += 1
                print(f"NOT RUN: {name} (set {', '.join(missing)})")
                continue
            if name in SESSION_TS_CONSUMERS and shared_ts is not None and not shared_ts[0]:
                failed += 1
                print(f"FAIL: {name} (shared session TS compile failed, {shared_ts[2]:.2f}s)")
                if shared_ts[1]:
                    print(shared_ts[1], file=sys.stderr)
                continue
            cmd = [resolved[part[1:-1]] if part.startswith("{") else part for part in command]
            if name in SESSION_TS_CONSUMERS and shared_ts is not None and shared_ts[0]:
                cmd.extend(["--compiled-ts", shared_dir])
            t0 = time.monotonic()
            try:
                result = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
            except OSError as error:
                failed += 1
                print(f"FAIL: {name} ({error})")
                continue
            elapsed = time.monotonic() - t0
            print(f"{'PASS' if result.returncode == 0 else 'FAIL'}: {name} ({elapsed:.2f}s)")
            if name in ('profile mutations', 'session mutations'):
                lines = result.stdout.splitlines()
                for detail in lines[:-1]:
                    if detail.startswith('FAIL:'):
                        print(detail, file=sys.stderr)
                if lines:
                    print(lines[-1])
            if result.returncode != 0:
                failed += 1
            if name in (TS_LINT, PY_LINT, "sing-box session owner tests"):
                print(result.stdout, end="")
                print(result.stderr, end="", file=sys.stderr)
            elif result.returncode != 0:
                print((result.stdout + result.stderr)[-2000:], file=sys.stderr)
    ran = len(checks) - not_run
    # Skipped checks never count as passing: without failures the overall result is NOT RUN.
    verdict = "FAIL" if failed or (strict and not_run) else "NOT RUN" if not_run else "PASS"
    print(f"{verdict}: {ran - failed}/{ran} host checks passed, {not_run} NOT RUN"
          f"{' (strict: NOT RUN fails)' if strict and not_run else ''}; app build and device behaviour NOT RUN")
    return 1 if verdict == "FAIL" else 0


def cli(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--with-mutations', action='store_true',
                        help='require all host checks plus both targeted mutation suites')
    args = parser.parse_args(argv)
    if not args.with_mutations:
        return main()
    return main(CHECKS + MUTATIONS, require_all=True)


if __name__ == "__main__":
    sys.exit(cli())
