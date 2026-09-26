#!/usr/bin/env python3
"""Run production C++ control flow with small host NAPI/Go fault stubs.

Uses the selected SDK's actual public declarations, not replacement API headers.
This does not exercise ArkTS, OHOS scheduling, Go, or environment destruction.
"""

import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def copy_sdk_header(source: Path, sdk: Path, destination: Path, copied: set):
    source = source.resolve()
    relative = source.relative_to(sdk)
    if relative in copied:
        return
    copied.add(relative)
    target = destination / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    for name in re.findall(r'^\s*#\s*include\s*"([^"]+)"', source.read_text(), re.M):
        candidates = (source.parent / name, sdk / name)
        include = next((p for p in candidates if p.is_file()), None)
        if include is None:
            raise ValueError(f"SDK quoted include not found: {name}")
        copy_sdk_header(include, sdk, destination, copied)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk-include", required=True, type=Path,
                        help="Native SDK sysroot/usr/include directory")
    parser.add_argument("--go-header", required=True, type=Path,
                        help="Actual generated libppgoprobe.h for the session ABI")
    parser.add_argument("--cxx", default="clang++")
    args = parser.parse_args()
    sdk = args.sdk_include.resolve()
    fixture = Path(__file__).resolve().parent
    production = fixture.parent / "entry/src/main/cpp/go_session.cpp"
    with tempfile.TemporaryDirectory(prefix="proxypane-go-session-faults-") as temporary:
        work = Path(temporary)
        include = work / "include"
        copy_sdk_header(sdk / "napi/native_api.h", sdk, include, set())
        shutil.copyfile(args.go_header, include / "libppgoprobe.h")
        executable = work / "go_session_faults"
        # Copy only API headers: adding the entire target sysroot to a host build
        # would incorrectly replace host libc and C++ standard library headers.
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra",
                        "-Werror", "-DPP_GO_PROBE_ENABLED=1", "-I", str(include),
                        str(production), str(fixture / "go_session_faults.cpp"),
                        "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=15)


if __name__ == "__main__":
    main()
