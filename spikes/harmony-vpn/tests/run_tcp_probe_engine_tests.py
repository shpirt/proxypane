#!/usr/bin/env python3
"""Run the TCP probe engine against host loopback listeners."""

import argparse
from pathlib import Path
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cxx", default="clang++")
    args = parser.parse_args()
    tests = Path(__file__).resolve().parent
    native = tests.parent / "entry/src/main/cpp"
    with tempfile.TemporaryDirectory(prefix="proxypane-tcp-probe-") as temporary:
        executable = Path(temporary) / "tcp_probe_engine_test"
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                        "-I", str(native), str(native / "tcp_probe_engine.cpp"),
                        str(tests / "tcp_probe_engine_test.cpp"), "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=20)


if __name__ == "__main__":
    main()
