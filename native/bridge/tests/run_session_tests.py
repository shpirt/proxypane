#!/usr/bin/env python3
"""Build the actual bridge as a Node addon over a fake pp-box-8 core and run the session scenarios.

The bridge sources, including the real sing-box core_adapter.cpp, compile against Node's Node-API
headers (from the given Node installation) and a header generated from the pp-box-8 declarations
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
SCENARIOS = ("tunnel-state", "single-session", "invalid-input", "start-failure-latches", "uncertain-start", "uncertain-close",
             "stop-waits-for-drain-and-finalize", "drain-timeout-retry", "drain-during-finalize", "cancel-wakes-start",
             "env-exit-keeps-delivered", "env-exit-latches-unused-process", "control-dispatch", "control-owner-exit",
             "network-snapshot", "runtime-groups-select-probe", "stop-cancels-inflight-probe",
             "reload-happy-and-non-destructive-reject", "reload-suspend-wakes-dials-and-resumes",
             "reload-close-failure-latches", "reload-start-failure-latches", "reload-cancel-during-reload",
             "protect-tsfn-queue-bounded")
RESOURCE_SCENARIOS = ("extension-lifecycle", "uncertain-core-ends-extension", "cancel-during-network-init",
                      "cancel-during-start")


def build(cxx, node, output):
    include = Path(node).resolve().parent.parent / "include/node"
    if not (include / "node_api.h").is_file():
        sys.exit(f"FAIL: no Node-API headers at {include}")
    shim = output / "shim/napi"
    shim.mkdir(parents=True)
    (shim / "native_api.h").write_text("""#pragma once
#include <node_api.h>

// Model a HarmonyOS environment where another module already owns the generic env key.
// A duplicate key can appear to succeed but does not register the new callback.
inline napi_status AddCleanupHook(napi_env env, napi_cleanup_hook hook, void *key)
{
    return key == env ? napi_ok : napi_add_env_cleanup_hook(env, hook, key);
}
#define napi_add_env_cleanup_hook AddCleanupHook
""")
    hilog = shim.parent / "hilog"
    hilog.mkdir()
    (hilog / "log.h").write_bytes((TESTS / "hilog_stub.h").read_bytes())
    registry = json.loads((ROOT / "config/cores.json").read_text())
    declarations = next(core for core in registry["cores"] if core["id"] == "sing-box")["build"]["abiDeclarations"]
    (output / "libppsingbox.h").write_text("#pragma once\n#include <stdint.h>\n#ifdef __cplusplus\nextern \"C\" {\n"
                                           "#endif\n" + "\n".join(declarations) + "\n#ifdef __cplusplus\n}\n#endif\n")
    darwin = sys.platform == "darwin"
    library = output / ("libppsingbox.dylib" if darwin else "libppsingbox.so")
    flags = [cxx, "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror", "-fPIC",
             "-I", str(output / "shim"), "-I", str(include), "-I", str(output), "-I", str(BRIDGE),
             "-I", str(BRIDGE / "control")]
    gate = output / "tsfn_gate_test"
    subprocess.run(flags + [str(TESTS / 'tsfn_gate_test.cpp'), '-o', str(gate)], check=True, timeout=60)
    subprocess.run([str(gate)], check=True, timeout=10)
    shared = ["-dynamiclib", "-install_name", "@rpath/" + library.name] if darwin else \
        ["-shared", "-Wl,-soname," + library.name]
    addon = ["-bundle", "-undefined", "dynamic_lookup"] if darwin else ["-shared"]
    link = ["-L", str(output), "-lppsingbox", "-Wl,-rpath," + str(output)]
    sources = ["napi_init.cpp", "tests/session/restricted_handoff.cpp", "control/control_server.cpp", "control/control_server_engine.cpp",
               "session/log_ring.cpp", "session/protection_queue.cpp", "session/session_owner.cpp",
               "session/session_napi.cpp"]
    loader = ["-D__OHOS__", f'-DPP_CORE_LIBRARY="{library}"']
    subprocess.run(flags + addon + loader + [str(BRIDGE / name) for name in sources] +
                   [str(ROOT / "native/cores/sing-box/core_adapter.cpp"), "-o", str(output / "proxypane.node")] + ([] if darwin else ["-ldl"]),
                   check=True, timeout=300)
    # Fresh processes distinguish a missing library from a partial ABI and a valid first use.
    for scenario, hidden in (('missing', ''), ('partial', 'PpBoxCloseIdleConnections'),
                             ('missing-network-update', 'PpBoxUpdateNetwork'), ('ready', '')):
        if scenario != 'missing':
            hide = [f'-D{hidden}=MissingSymbol'] if hidden else []
            subprocess.run(flags + shared + hide + [str(TESTS / "fake_box.cpp"), "-o", str(library)],
                           check=True, timeout=120)
        subprocess.run([node, str(TESTS / 'loader.cjs'), scenario], check=True, timeout=20,
                       env=dict(os.environ, PP_BRIDGE_ADDON=str(output / 'proxypane.node')))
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
        subprocess.run([args.node, str(TESTS / "handoff.cjs")], env=env, check=True, timeout=30)
        for script, names in (("scenarios.cjs", SCENARIOS), ("resource.test.cjs", RESOURCE_SCENARIOS)):
            for name in names:
                subprocess.run([args.node, str(TESTS / script), name], env=env, check=True, timeout=60)
    print("PASS: native session host scenarios (Node-API runtime, fake pp-box-8 core); "
          "ArkTS runtime and device NOT RUN")


if __name__ == "__main__":
    main()
