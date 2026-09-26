#!/usr/bin/env python3
"""Run the TUN engine against host datagram carriers and an explicit test wake pipe."""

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
    with tempfile.TemporaryDirectory(prefix="proxypane-tun-echo-") as temporary:
        executable = Path(temporary) / "tun_echo_engine_test"
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                        "-DPP_TUN_ECHO_HOST_TEST=1", "-I", str(native),
                        str(native / "tun_echo_engine.cpp"), str(tests / "tun_echo_engine_test.cpp"),
                        "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=25)


if __name__ == "__main__":
    main()
