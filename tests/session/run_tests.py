#!/usr/bin/env python3
"""Type-check the platform-independent coordinator, then run controlled lifecycle faults.

Uses an existing Node/TypeScript installation, for example the project's DevEco tools;
never downloads a compiler. This is not an ArkTS or device validation.
Exit codes: 0=pass, 1=test failure, 2=bad arguments, 3=TypeScript/transpile compile failure,
4=runner error, 124=timeout.
"""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import traceback

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from packages import link_packages  # noqa: E402  (sibling module)

ADAPTERS = ('HarmonyLog', 'HarmonyNetworkMonitor', 'HarmonyScreenMonitor', 'HarmonyTunnel', 'HarmonyExtensionExit',
            'HarmonyVpnConfig', 'HarmonyExtensionAssembly')
TRACE_TESTS = ('selection_model.test.cjs', 'session_interleavings.test.cjs', 'session_exploration.test.cjs')
TESTS = (
    'coordinator.test.cjs', 'resources.test.cjs', 'platform.test.cjs', 'network.test.cjs', 'extension.test.cjs',
    'derivation.test.cjs', 'profile_variants.test.cjs', 'host.test.cjs', 'client.test.cjs', 'connections.test.cjs', 'ui_contract.test.cjs', 'ui_controllers.test.cjs',
    'core_runtime_model.test.cjs', 'core_binding.test.cjs', 'core_handoff.test.cjs', *TRACE_TESTS, 'ui_session_lifecycle.test.cjs', 'entry_lifecycle.test.cjs', 'entry_runtime.test.cjs', 'profile_binding.test.cjs', 'presentation.test.cjs', 'notification.test.cjs',
    'profile_validation.test.cjs', 'local_socket.test.cjs', 'node_list.test.cjs', 'preferences.test.cjs', 'display_preferences.test.cjs', 'localization.test.cjs', 'subscription_paste.test.cjs',
    'app_catalog.test.cjs', 'subscription_fixture.test.cjs', 'process_history.test.cjs', 'log_stream.test.cjs', 'app_log.test.cjs', 'diagnostic_export.test.cjs',
)


def compile_succeeded(result):
    if result.returncode == 124:
        raise TimeoutError(f'compiler exited with timeout status: {result.args}')
    if result.returncode < 0:
        raise RuntimeError(f'compiler terminated by signal {-result.returncode}: {result.args}')
    return result.returncode == 0


def compile_ts(node, tsc, output):
    """Compile session TypeScript and transpile Harmony .ets adapters into output."""
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(
        [node, tsc, '--project', 'tests/session/tsconfig.json', '--outDir', str(output)],
        cwd=ROOT, timeout=60,
    )
    if not compile_succeeded(res):
        return False
    link_packages(output)
    ts_api = str(Path(tsc).resolve().with_name('typescript.js'))
    cmd = [node, str(ROOT / 'tests/session/transpile_platform.cjs'), ts_api]
    for adapter in ADAPTERS:
        cmd.extend([str(ROOT / f'apps/harmony/vpn/{adapter}.ets'),
                    str(output / f'apps/harmony/vpn/{adapter}.js')])
    cmd.extend([str(ROOT / 'apps/harmony/entry/src/main/ets/vpnability/VpnAbility.ets'),
                str(output / 'apps/harmony/vpn/VpnAbility.js')])
    for adapter in ('ControlRevision', 'CoreHandoff', 'Language', 'LifecycleLog', 'VpnAuthObserver', 'LogListSource', 'DiagnosticExport', 'SubscriptionPaste',
                    'DisplayPreferences', 'HarmonyPreferencesStorage', 'LocalSocketTransport', 'HarmonyControlAdapters', 'EntryRuntime', 'SessionPresentation', 'ProfileCatalog', 'ProfileBinding', 'HarmonyProfileAccess',
                    'ProfileCompatibility'):
        cmd.extend([str(ROOT / f'apps/harmony/entry/src/main/ets/control/{adapter}.ets'),
                    str(output / f'apps/harmony/vpn/{adapter}.js')])
    for component in ('HarmonyAppCatalog', 'ProfileFormat'):
        cmd.extend([str(ROOT / f'apps/harmony/entry/src/main/ets/components/{component}.ets'),
                    str(output / f'apps/harmony/vpn/{component}.js')])
    return compile_succeeded(subprocess.run(cmd, timeout=15 * len(ADAPTERS)))


def run_selected_tests(node, output, selected, tsc, trace):
    coord = str(Path(output) / 'apps/harmony/vpn/SessionCoordinator.js')
    ts_api = str(Path(tsc).resolve().with_name('typescript.js'))
    for test in selected:
        res = subprocess.run([node, str(ROOT / 'tests/session' / test), coord, ts_api] + ([trace] if trace else []), timeout=15)
        if res.returncode == 1:
            return 1
        if res.returncode != 0:
            print(f'FAIL: {test} exited with {res.returncode}', file=sys.stderr)
            return 124 if res.returncode == 124 else 4
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True, help='existing TypeScript tsc.js')
    parser.add_argument('--compile-only', type=Path, help='compile TS and adapters into this directory and exit')
    parser.add_argument('--compiled-ts', type=Path, help='reuse precompiled read-only TS output from this directory')
    parser.add_argument('--only', choices=TESTS, help='run only this single test script')
    parser.add_argument('--trace', help='replay one comma-separated model trace')
    args = parser.parse_args()
    if args.trace is not None and (not args.trace or args.only not in TRACE_TESTS or args.compile_only):
        parser.error(f'--trace requires --only {" or ".join(TRACE_TESTS)} and a nonempty trace')
    if args.compile_only and args.compiled_ts:
        parser.error('--compile-only and --compiled-ts are mutually exclusive')

    if args.compile_only:
        return 0 if compile_ts(args.node, args.tsc, args.compile_only) else 3

    selected = (args.only,) if args.only else TESTS
    if args.compiled_ts:
        return run_selected_tests(args.node, args.compiled_ts, selected, args.tsc, args.trace)

    with tempfile.TemporaryDirectory(prefix='proxypane-session-') as output:
        if not compile_ts(args.node, args.tsc, output):
            return 3
        return run_selected_tests(args.node, output, selected, args.tsc, args.trace)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (subprocess.TimeoutExpired, TimeoutError) as exc:
        print(f'FAIL: runner timed out: {exc}', file=sys.stderr)
        sys.exit(124)
    except Exception:
        # Do not let Python's default unhandled-exception exit (1) count as a test failure.
        traceback.print_exc()
        sys.exit(4)
