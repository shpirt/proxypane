#!/usr/bin/env python3
"""Build the actual bridge as a Node addon over a fake pp-box-2 core and run the session scenarios.

The bridge sources, including the real sing-box core_adapter.cpp, compile against Node's Node-API
headers (from the given Node installation) and a header generated from the pp-box-2 declarations
in config/cores.json. Each scenario runs in a fresh process because the session latch is
process-wide. Node is not the ArkTS runtime: this proves bridge logic, not HarmonyOS behaviour.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
TESTS = Path(__file__).resolve().parent / "session"
BRIDGE = ROOT / "native/bridge"
sys.path.insert(0, str(ROOT / "tests/session"))
from packages import link_packages  # noqa: E402  (shared with tests/session/run_tests.py)
SCENARIOS = ("single-session", "invalid-input", "start-failure-latches", "start-queue-failure", "uncertain-start", "uncertain-close",
             "stop-waits-for-drain-and-finalize", "drain-timeout-retry", "cancel-wakes-start",
             "env-exit-keeps-delivered", "env-exit-latches-unused-process",
             "runtime-groups-select-probe", "stop-cancels-inflight-probe",
             "reload-happy-and-non-destructive-reject", "reload-suspend-wakes-dials-and-resumes",
             "reload-close-failure-latches", "reload-start-failure-latches", "reload-cancel-during-reload",
             "protect-tsfn-queue-bounded")
RESOURCE_SCENARIOS = ("extension-lifecycle", "uncertain-core-ends-extension", "cancel-during-start")


def build(cxx, node, output):
    include = Path(node).resolve().parent.parent / "include/node"
    if not (include / "node_api.h").is_file():
        sys.exit(f"FAIL: no Node-API headers at {include}")
    shim = output / "shim/napi"
    shim.mkdir(parents=True)
    (shim / "native_api.h").write_bytes((TESTS / "host_napi.h").read_bytes())
    registry = json.loads((ROOT / "config/cores.json").read_text())
    declarations = next(core for core in registry["cores"] if core["id"] == "sing-box")["build"]["abiDeclarations"]
    (output / "libppsingbox.h").write_text("#pragma once\n#include <stdint.h>\n#ifdef __cplusplus\nextern \"C\" {\n"
                                           "#endif\n" + "\n".join(declarations) + "\n#ifdef __cplusplus\n}\n#endif\n")
    darwin = sys.platform == "darwin"
    library = output / ("libppsingbox.dylib" if darwin else "libppsingbox.so")
    flags = [cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror", "-fPIC",
             "-I", str(output / "shim"), "-I", str(include), "-I", str(output), "-I", str(BRIDGE),
             "-I", str(BRIDGE / "control")]
    shared = ["-dynamiclib", "-install_name", "@rpath/" + library.name] if darwin else \
        ["-shared", "-Wl,-soname," + library.name]
    addon = ["-bundle", "-undefined", "dynamic_lookup"] if darwin else ["-shared"]
    link = ["-L", str(output), "-lppsingbox", "-Wl,-rpath," + str(output)]
    subprocess.run(flags + shared + [str(TESTS / "fake_box.cpp"), "-o", str(library)], check=True, timeout=120)
    sources = ["napi_init.cpp", "control/control_server.cpp", "control/control_server_engine.cpp",
               "session/log_ring.cpp", "session/protection_queue.cpp", "session/session_owner.cpp",
               "session/session_napi.cpp"]
    subprocess.run(flags + addon + [str(BRIDGE / name) for name in sources] +
                   [str(ROOT / "native/cores/sing-box/core_adapter.cpp"), "-o", str(output / "proxypane.node")] + link,
                   check=True, timeout=300)
    fault_test = output / "protect-allocation-test"
    subprocess.run(flags + [str(TESTS / "protect_allocation_test.cpp"),
                            str(BRIDGE / "session/session_owner.cpp"), str(BRIDGE / "session/protection_queue.cpp"),
                            str(BRIDGE / "session/log_ring.cpp"), str(ROOT / "native/cores/sing-box/core_adapter.cpp"),
                            "-o", str(fault_test)] + link, check=True, timeout=120)
    subprocess.run(flags + addon + [str(TESTS / "fake_box_napi.cpp"), "-o", str(output / "fakebox.node")] + link,
                   check=True, timeout=120)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node", required=True)
    parser.add_argument("--tsc", required=True, help="existing TypeScript tsc.js")
    parser.add_argument("--cxx", default="clang++")
    parser.add_argument("--compiled-ts", type=Path,
                        help="reuse precompiled read-only session TS output from this directory")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="proxypane-session-native-") as temporary:
        output = Path(temporary)
        build(args.cxx, args.node, output)
        subprocess.run([str(output / "protect-allocation-test")], check=True, timeout=15)
        if args.compiled_ts:
            ts_root = args.compiled_ts.resolve()
        else:
            ts_root = output / "ts"
            subprocess.run([args.node, args.tsc, "--project", "tests/session/tsconfig.json", "--outDir", str(ts_root)],
                           cwd=ROOT, check=True, timeout=120)
            link_packages(ts_root)
        env = dict(os.environ, UV_THREADPOOL_SIZE="16", PP_BRIDGE_ADDON=str(output / "proxypane.node"),
                   PP_FAKE_ADDON=str(output / "fakebox.node"), PP_VPN_MODULE=str(ts_root / "apps/harmony/vpn/Index.js"),
                   PP_TEST_DIR=str(output))
        for script, names in (("scenarios.cjs", SCENARIOS), ("resource.test.cjs", RESOURCE_SCENARIOS)):
            for name in names:
                subprocess.run([args.node, str(TESTS / script), name], env=env, check=True, timeout=60)
    print("PASS: native session host scenarios (Node-API runtime, fake pp-box-2 core); "
          "ArkTS runtime and device NOT RUN")


if __name__ == "__main__":
    main()
