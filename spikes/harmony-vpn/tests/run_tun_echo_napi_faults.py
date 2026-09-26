#!/usr/bin/env python3
"""Run real tun_echo.cpp with host NAPI faults and a resource-state engine stub.

Uses actual selected Native SDK declarations. This does not verify TUN packets,
real descriptors, ArkTS scheduling, HarmonyOS devices, or environment teardown.
"""

import argparse
from pathlib import Path
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from run_go_session_faults import copy_sdk_header


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk-include", required=True, type=Path,
                        help="Native SDK sysroot/usr/include directory")
    parser.add_argument("--cxx", default="clang++")
    parser.add_argument("--bridge-source", type=Path,
                        help="Optional mutated bridge source for a negative control")
    parser.add_argument("--check-negative-controls", action="store_true",
                        help="Also require three unsafe bridge variants to fail")
    args = parser.parse_args()
    if args.bridge_source and args.check_negative_controls:
        parser.error("--check-negative-controls requires the production bridge source")
    fixture = Path(__file__).resolve().parent
    production = fixture.parent / "entry/src/main/cpp"
    source = args.bridge_source.resolve() if args.bridge_source else production / "tun_echo.cpp"
    sdk = args.sdk_include.resolve()
    with tempfile.TemporaryDirectory(prefix="proxypane-tun-napi-faults-") as temporary:
        work = Path(temporary)
        include = work / "include"
        copy_sdk_header(sdk / "napi/native_api.h", sdk, include, set())

        def compile_fixture(bridge: Path, executable: Path):
            # Copy only public API headers, never put target libc on a host include path.
            subprocess.run([args.cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra",
                            "-Werror", "-I", str(include), "-I", str(production),
                            str(bridge), str(fixture / "tun_echo_napi_fault_test.cpp"),
                            "-o", str(executable)], check=True)

        executable = work / "tun_echo_napi_fault_test"
        compile_fixture(source, executable)
        subprocess.run([str(executable)], check=True, timeout=15)
        if args.check_negative_controls:
            original = source.read_text()
            controls = [
                ("missing undefined fallback", "if (!value) napi_get_undefined(env, &value);", "",
                 "result text failure rejects the Promise instead of abandoning it"),
                ("missing release confirmation", " && work->session->Released()", "",
                 "unconfirmed lifecycle blocks new Start"),
                ("missing Start settlement guard",
                 "owner->closing || owner->settling || owner->deliveryUnknown || !owner->stopped",
                 "owner->closing || owner->deliveryUnknown || !owner->stopped",
                 "unconfirmed lifecycle blocks new Start"),
            ]
            for index, (name, before, after, failure) in enumerate(controls):
                if original.count(before) != 1:
                    raise RuntimeError(f"Negative control no longer matches production source: {name}")
                mutated = work / f"negative-{index}.cpp"
                mutated.write_text(original.replace(before, after))
                invalid = work / f"negative-{index}"
                compile_fixture(mutated, invalid)
                result = subprocess.run([str(invalid)], text=True, capture_output=True, timeout=15)
                if result.returncode == 0 or f"FAIL: {failure}" not in result.stderr:
                    raise RuntimeError(f"Negative control did not fail at expected assertion: {name}")
                print(f"PASS negative control: {name} rejected at expected assertion", flush=True)


if __name__ == "__main__":
    main()
