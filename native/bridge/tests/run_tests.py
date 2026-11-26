#!/usr/bin/env python3
"""Build and run the native bridge host tests (control and protection engines) with the host compiler."""

import argparse
from pathlib import Path
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cxx", default="clang++")
    args = parser.parse_args()
    tests = Path(__file__).resolve().parent
    control = tests.parent / "control"
    with tempfile.TemporaryDirectory(prefix="proxypane-bridge-") as temporary:
        executable = Path(temporary) / "control_server_engine_test"
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                        "-I", str(control), str(control / "control_server_engine.cpp"),
                        str(tests / "control_server_engine_test.cpp"), "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=30)
        executable = Path(temporary) / "protection_queue_test"
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                        str(tests.parent / "session/protection_queue.cpp"),
                        str(tests / "protection_queue_test.cpp"), "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=15)
        executable = Path(temporary) / "log_ring_test"
        subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                        "-I", str(tests.parent), "-I", str(tests.parent / "session"),
                        str(tests.parent / "session/log_ring.cpp"),
                        str(tests / "log_ring_test.cpp"), "-o", str(executable)], check=True)
        subprocess.run([str(executable)], check=True, timeout=15)


if __name__ == "__main__":
    main()
