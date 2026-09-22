#!/usr/bin/env python3
"""Report host tool discovery without executing tools or reading credentials."""

import argparse
import os
from pathlib import Path
import shutil
import sys


def report(label, status, detail):
    print(f"{status:7} {label}: {detail}")


def main():
    parser = argparse.ArgumentParser(
        description="Read-only host inventory for the HarmonyOS feasibility work. "
        "Reports Python, Go, CMake, Node, hvigorw, hdc, candidate DevEco locations "
        "and SDK environment-variable status; does not execute discovered tools.",
        epilog="No environment dump, credentials, downloads, builds or device "
        "connections. Missing tools are informational and do not change exit "
        "status. Discovery does not establish SDK compatibility or build readiness.",
    )
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent,
                        help="repository directory for hvigorw discovery")
    args = parser.parse_args()
    report("python", "FOUND", sys.version.split()[0] + " (running interpreter)")
    for name in ("go", "cmake", "node", "hdc"):
        report(name, "FOUND" if shutil.which(name) else "MISSING", "PATH lookup")
    wrappers = (args.root / "hvigorw", args.root / "hvigorw.bat")
    wrapper_found = any(path.is_file() for path in wrappers) or bool(shutil.which("hvigorw"))
    report("hvigorw", "FOUND" if wrapper_found else "MISSING", "repository root / PATH lookup")
    candidates = (
        Path("/Applications/DevEco-Studio.app"),
        Path("/Applications/DevEco Studio.app"),
        Path.home() / "Applications/DevEco-Studio.app",
        Path.home() / "Applications/DevEco Studio.app",
        Path("/opt/DevEco-Studio"),
    )
    if os.name == "nt":
        candidates += (Path("C:/Program Files/Huawei/DevEco Studio"),)
    for index, path in enumerate(candidates, 1):
        # Candidate locations are fixed paths, never read from secret files.
        report(f"DevEco candidate {index}", "FOUND" if path.is_dir() else "MISSING", str(path))
    for name in ("DEVECO_SDK_HOME", "HOS_SDK_HOME", "OHOS_SDK_HOME"):
        value = os.environ.get(name)
        if not value:
            report(name, "UNKNOWN", "not set; SDK may be managed by DevEco")
            continue
        exists = Path(value).expanduser().is_dir()
        report(name, "FOUND" if exists else "MISSING",
               "set; directory exists" if exists else "set; directory not found")
    print("UNKNOWN HarmonyOS build/device readiness: requires SDK version and real-device evidence.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
