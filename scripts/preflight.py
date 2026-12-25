#!/usr/bin/env python3
"""Local pre-PR preflight: auto-discover host tools, run affected host checks and ArkTS lint."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

import affected
import change_scope
import ci

ROOT = ci.ROOT


def _first_existing(candidates):
    for candidate in candidates:
        if candidate is not None and Path(candidate).is_file():
            return str(candidate)
    return None


def discover_env(base_env, root=ROOT, which=shutil.which):
    """Return (env_copy, sources) without mutating os.environ or overriding explicit PP_* values."""
    env = dict(base_env)
    sources = {}
    tsc_path = root / "scripts/lint/node_modules/typescript/lib/tsc.js"
    candidates = {
        "PP_NODE": lambda: which("node"),
        "PP_TSC": lambda: str(tsc_path) if tsc_path.is_file() else None,
        "PP_RUFF": lambda: _first_existing(
            (root / ".venv/bin/ruff", root / ".venv/Scripts/ruff.exe", which("ruff"))
        ),
        "PP_GO": lambda: which("go"),
    }
    for name, finder in candidates.items():
        explicit = env.get(name)
        if explicit:
            sources[name] = "env"
            continue
        found = finder()
        if found:
            env[name] = found
            sources[name] = "auto"
        else:
            sources[name] = "missing"
    return env, sources


def resolve_default_base(root=ROOT):
    """Pick origin/main when present, else local main."""
    for ref in ("origin/main", "main"):
        res = subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet", ref],
            cwd=root,
            capture_output=True,
        )
        if res.returncode == 0:
            return ref
    raise RuntimeError("cannot resolve default base (neither origin/main nor main exists); pass --base <ref>")


def run_ark_lint(root=ROOT):
    """Run scripts/ark_lint.py and map its exit status to PASS / NOT RUN / FAIL."""
    try:
        result = subprocess.run([sys.executable, "-B", str(root / "scripts/ark_lint.py")], cwd=root)
    except OSError as error:
        print(f"FAIL: DevEco ArkTS lint ({error})", file=sys.stderr)
        return "FAIL"
    if result.returncode == 0:
        return "PASS"
    if result.returncode == 2:
        return "NOT RUN"
    return "FAIL"


def main(argv=None, environ=None):
    base_env = os.environ if environ is None else environ
    strict_value = base_env.get("PP_CI_STRICT", "0")
    if strict_value not in ("0", "1"):
        print(f"FAIL: PP_CI_STRICT must be 0 or 1, not {strict_value!r}", file=sys.stderr)
        return 2

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="verified base branch or commit (default: origin/main or main)")
    parser.add_argument("--all", action="store_true", help="run all host checks and DevEco ArkTS lint")
    parser.add_argument("--with-mutations", action="store_true",
                        help="run all host checks, targeted mutation suites, and DevEco ArkTS lint (implies --strict)")
    parser.add_argument("--strict", action="store_true",
                        help="fail if any selected automated check or DevEco ArkTS lint is NOT RUN")
    args = parser.parse_args(argv)
    if args.base and (args.all or args.with_mutations):
        parser.error("--base cannot be combined with --all or --with-mutations")

    strict = args.strict or args.with_mutations or strict_value == "1"
    try:
        env, sources = discover_env(base_env, root=ROOT)
        env["PP_CI_STRICT"] = "1" if strict else "0"
        print("Tools:", ", ".join(f"{name}={status}" for name, status in sources.items()))

        if args.all or args.with_mutations:
            mutations = tuple(
                (f"{group} mutations",
                 [sys.executable, f"tests/{group}/run_mutations.py", "--node", "{PP_NODE}", "--tsc", "{PP_TSC}"],
                 ("PP_NODE", "PP_TSC"))
                for group in ("profile", "session")
            )
            selected_checks = ci.CHECKS + mutations if args.with_mutations else ci.CHECKS
            need_ark_lint = True
            ui_jobs = {}
            remaining_manual = []
        else:
            base = args.base or resolve_default_base(ROOT)
            selection = affected.plan(base)
            selected_checks = tuple(c for c in ci.CHECKS if c[0] in selection["host"])
            need_ark_lint = affected.ARK_LINT in selection["manual"]
            ui_jobs = selection["ui"]
            remaining_manual = [item for item in selection["manual"] if item != affected.ARK_LINT]

        host_not_run = any(not env.get(tool) for _, _, tools in selected_checks for tool in tools)
        host_code = ci.main(checks=selected_checks, environ=env, require_all=strict)
        host_status = "FAIL" if host_code != 0 else "NOT RUN" if host_not_run else "PASS"

        if need_ark_lint:
            ark_status = run_ark_lint(ROOT)
            print(f"{ark_status}: DevEco ArkTS lint")
        else:
            ark_status = None
            print("INFO: DevEco ArkTS lint not affected by diff")

        for fixture, cases in ui_jobs.items():
            target = ", ".join(cases) if cases else "all cases"
            print(f"NOT RUN: emulator UI {fixture} ({target})")
        for item in remaining_manual:
            print(f"NOT RUN: manual check - {item}")

        statuses = [host_status] + ([ark_status] if ark_status is not None else [])
        if "FAIL" in statuses or (strict and "NOT RUN" in statuses):
            print("FAIL: local preflight failed; resolve failures or missing strict tools before PR")
            return 1
        if "NOT RUN" in statuses:
            print("NOT RUN: local preflight incomplete (missing local tool(s)); install tools or run hosted CI")
            return 2
        print("PASS: local host/lint preflight passed; app build, emulator UI and device behaviour NOT RUN")
        return 0
    except (change_scope.ScopeError, ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
