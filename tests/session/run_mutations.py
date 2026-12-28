#!/usr/bin/env python3
"""Failure controls for the Extension assembly slice: each mutation removes one guard in a
temporary copy of the tracked tree and must make its targeted test fail. The working tree is never
modified. A mutation whose text is missing is an error, so a refactor cannot silently retire it.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tests'))
from mutation_outcome import check_target, classify_outcome  # noqa: E402
SINGBOX = 'apps/harmony/vpn/singbox/'
CONFIG = 'apps/harmony/vpn/HarmonyVpnConfig.ets'
HOST = 'apps/harmony/vpn/ExtensionHost.ts'
CLIENT = 'modules/contract/ControlSessionClient.ts'
PROTOCOL = 'modules/contract/ControlProtocol.ts'
BUILD = 'apps/harmony/build.py'

# High-risk security and state invariants only (run on demand via --with-mutations).
# (name, file, original text, mutated text, target test or 'build')
SESSION = 'modules/contract/UiSessionController.ts'
SELECTION = 'selection_model.test.cjs'
EXECUTION = 'modules/contract/PolicyExecution.ts'
LIFECYCLE = 'ui_session_lifecycle.test.cjs'
CONTROL = 'apps/harmony/entry/src/main/ets/control/'
MUTATIONS = [
    ('import skips native check', CONTROL + 'HarmonyProfileAccess.ets',
     'bridge.checkConfig(checked.config, filesDir)', 'Promise.resolve()', 'profile_validation.test.cjs'),
    ('preflight uses selection', CONTROL + 'ProfileBinding.ets',
     'checkProfile(await this.store.readBody(ref, PROFILE_FORMAT), policy, this.ports.selfBundle)',
     'checkProfile(await this.store.readBody(this.selectedRef(), PROFILE_FORMAT), policy, this.ports.selfBundle)',
     'profile_validation.test.cjs'),
    ('except allows self bundle', 'modules/contract/TunnelPlan.ts',
     "if (apps.mode === 'except' && apps.bundles.includes(selfBundle)) {\n    return 'unsupported:apps.self_excluded';\n  }",
     '', 'derivation.test.cjs'),
    ('only omits self bundle', 'modules/contract/TunnelPlan.ts',
     'return bundles.concat([selfBundle]);',
     'return bundles.slice();', 'derivation.test.cjs'),
    ('editor accepts self manual', 'modules/contract/UiAppProxyEditor.ts',
     "} else if (item === this.selfBundle) {\n"
     "        rowErrors[i] = tr(mode === 'only' ? 'bundle_self_included' : 'bundle_self_excluded');\n      ",
     '', 'ui_controllers.test.cjs'),
    ('cancelled start publishes profile', SESSION,
     'if (this.disposed || this.lifecycle.cancelled(attempt)) {\n        return false;\n      }\n      this.trackSnapshot(snapshot);',
     'if (this.disposed) {\n        return false;\n      }\n      this.trackSnapshot(snapshot);', LIFECYCLE),
    ('reconnect ignores second stop', SESSION,
     'this.stopBusy || generation !== this.lifecycle.generation ||', 'this.stopBusy ||', LIFECYCLE),
    ('automatic stop loses original owner', 'modules/contract/SessionLifecycle.ts',
     'return this.ports.client.stop(endpoint, rev, expected);',
     'return this.ports.client.stop(endpoint, rev);', 'ui_controllers.test.cjs'),
    ('late cleanup overlaps user stop', 'modules/contract/SessionLifecycle.ts',
     'if (this.pendingStop) await this.pendingStop;', '', LIFECYCLE),
    ('duplicate stop RPC', 'modules/contract/SessionLifecycle.ts',
     'if (this.pendingStop !== undefined) {\n      return this.pendingStop;\n    }', '', LIFECYCLE),
    ('reload trusts replaced session', EXECUTION,
     '} else if (!original) {', '} else if (false) {', 'ui_controllers.test.cjs'),
    ('late rejection triggers reconnect', SESSION,
     'if (!this.sameSession(owner) || !sameTarget())', 'if (!sameTarget())', 'ui_controllers.test.cjs'),
    ('selection ignores epoch', SESSION, 'this.getEpoch() === owner.epoch;', 'true;', SELECTION),
    ('selection ignores revision', SESSION, 'this.runningProfileRef === owner.runningRef &&', '', SELECTION),
    ('selection ignores operation', SESSION, ' && this.getOperationId() === owner.operationId', '', SELECTION),
    ('selection accepts stale reply', SESSION,
     'if (!sameSession()) {', 'if (this.disposed) {', SELECTION),
    ('picker invalidates running selection', SESSION,
     '(): boolean => this.sameSession(captured);', '(): boolean => this.ports.getSelectedProfileRef() === captured.runningRef && this.sameSession(captured);', SELECTION),
    ('mode sent after stop', EXECUTION,
     'if (!current()) return undefined;', '', 'ui_controllers.test.cjs'),
    ('stale read during replay', 'modules/contract/UiNodesController.ts',
     'if (!this.nodesProbeBusy) this.nodesOpGen++;\n    if (sharedGroup', 'if (sharedGroup', 'ui_controllers.test.cjs'),
    ('skip local reload replay', SESSION,
     '    this.replayOwner = replay;', '', 'ui_controllers.test.cjs'),
    ('replay uses previous revision', 'modules/contract/UiSessionController.ts',
     'snapshot.profileRef === ref && this.runningProfileId', 'this.runningProfileId', 'ui_controllers.test.cjs'),
    ('replay overwrites a newer choice', 'modules/contract/UiNodesController.ts',
     'replay.pending.delete(groupId);', '', 'ui_controllers.test.cjs'),
    ('user races replay in flight', 'modules/contract/UiNodesController.ts',
     'return replay.result.then((): boolean => current());', 'return undefined;', 'ui_controllers.test.cjs'),
    ('nodes bypass home reservation', 'modules/contract/UiNodesController.ts',
     'if (!this.ports.canSelectNode() || this.ports.isGlobalSelectionBusy(groupId)) {', 'if (!this.ports.canSelectNode()) {', SELECTION),
    ('profile switch inherits previous outbound', 'modules/contract/OutboundPolicy.ts',
     'globalOutbound: savedMember,', 'globalOutbound: policy.globalOutbound,', 'ui_controllers.test.cjs'),
    ('mixed port range treated as DNS', SINGBOX + 'RouteDerivation.ts',
     'return noRanges && (port === 53', 'return (port === 53', 'profile_variants.test.cjs'),
    ('mixed group accepted after first proxy', SINGBOX + 'OutboundGraph.ts',
     '      if (remaining === 0) {', '      if (remaining >= 0 && !classified.has(parent)) {', 'profile_variants.test.cjs'),
    ('accept a listening inbound', SINGBOX + 'InboundDerivation.ts',
     "if (inbound['type'] !== 'tun') {", 'if (false) {', 'derivation.test.cjs'),
    ('clash_api external_controller leaked to core', SINGBOX + 'ProfileSchema.ts',
     "if (ak === 'default_mode') {",
     "if (ak === 'default_mode' || ak === 'external_controller') {", 'derivation.test.cjs'),
    ('top-level services leaked to core', SINGBOX + 'ProfileSchema.ts',
     'if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0) {',
     "if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0 || key === 'services') {", 'derivation.test.cjs'),
    ('accept interface-bound resolvers', SINGBOX + 'DnsDerivation.ts',
     "const DNS_REFUSED = ['dhcp', 'mdns'];", 'const DNS_REFUSED: string[] = [];', 'derivation.test.cjs'),
    ('skip option name checks', SINGBOX + 'ProfileSchema.ts',
     '  checkOptionNames(parsed);', '', 'derivation.test.cjs'),
    ('accept prototype option', SINGBOX + 'ProfileSchema.ts',
     "key === '__proto__' || ", '', 'derivation.test.cjs'),
    ('allow excess nesting', SINGBOX + 'ProfileSchema.ts',
     'depth > MAX_PROFILE_DEPTH', 'depth > MAX_PROFILE_DEPTH + 1', 'derivation.test.cjs'),
    ('allow Tor outbound', SINGBOX + 'ProfileSchema.ts',
     "outbound['type'] === 'tor'", "outbound['type'] === 'unused'", 'derivation.test.cjs'),
    ('ignore folded collisions', SINGBOX + 'ProfileSchema.ts',
     'seen.has(name) || ', '', 'derivation.test.cjs'),
    ('skip unicode aliases', SINGBOX + 'ProfileSchema.ts',
     r"key.replace(/\u017f/g, 's').replace(/\u212a/g, 'k')", 'key', 'derivation.test.cjs'),
    ('accept socket binding options', SINGBOX + 'ProfileSchema.ts',
     "const DIAL_REFUSED = ['bind_interface',", "const DIAL_REFUSED = ['not_bind_interface',", 'derivation.test.cjs'),
    ('binding options checked only at the top level', SINGBOX + 'ProfileValidation.ts',
     '    checkDial(value[key], childPath);\n', '', 'derivation.test.cjs'),
    ('file paths in rule sets not checked', SINGBOX + 'ProfileValidation.ts',
     "checkFile(ruleSet['path'], `$.route.rule_set[${index}].path`);", '', 'derivation.test.cjs'),
    ('excluded apps mapped to the trusted list', CONFIG,
     '    config.blockedApplications = plan.apps.bundles.slice();', '    config.trustedApplications = plan.apps.bundles.slice();',
     'derivation.test.cjs'),
    ('omit the VPN DNS hijack rule', SINGBOX + 'RouteDerivation.ts',
     "route['rules'] = [hijack as Json].concat(rules);", "route['rules'] = rules;", 'derivation.test.cjs'),
    ('leave interface control to the profile', SINGBOX + 'RouteDerivation.ts',
     "route['auto_detect_interface'] = true;", '', 'derivation.test.cjs'),
    ('accept absolute paths', SINGBOX + 'ProfileValidation.ts',
     "(item.startsWith('/') || item.startsWith('~') ||", '(false ||', 'derivation.test.cjs'),
    ('plan without the IPv6 default route', SINGBOX + 'InboundDerivation.ts',
     "      { address: '::', prefixLength: 0 },\n", '', 'derivation.test.cjs'),
    ('IPv6 not claimed', CONFIG, 'isIPv6Accepted: true,', 'isIPv6Accepted: false,', 'derivation.test.cjs'),
    ('second session in one process', HOST,
     '      if (this.session === undefined) {\n        if (this.idleTimer', '      if (true) {\n        if (this.idleTimer',
     'host.test.cjs'),
    ('no revision check', HOST, 'if (request.rev !== this.options.revision) {', 'if (false) {', 'host.test.cjs'),
    ('no epoch check', HOST, 'if (request.epoch !== this.options.epoch) {', 'if (false) {', 'host.test.cjs'),
    ('close caller before session creation', HOST,
     "if (response.snapshot.phase === 'ending') this.stopReplyClient = client;",
     "if (this.session && response.snapshot.phase === 'ending') this.stopReplyClient = client;", 'host.test.cjs'),
    ('close stop caller immediately', HOST,
     "if (client !== caller) this.endpoint.close(client, 'service_ending');",
     "this.endpoint.close(client, 'service_ending');", 'host.test.cjs'),
    ('exit before closing clients and the endpoint', HOST,
     "    await Promise.resolve();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    await this.drainClients(deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log('control endpoint stop failed', 'warn');\n    }\n    this.ports.record?.('exit_requested');\n    await this.platformExit.end();",
     "    await this.platformExit.end();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    await this.drainClients(deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log('control endpoint stop failed', 'warn');\n    }\n    this.ports.record?.('exit_requested');",
     'host.test.cjs'),
    ('backup Extension accepted', BUILD, '    if "backup" in types:', '    if False:', 'build'),
    ('late reload overwrites newer event', CLIENT,
     'current.session.operationId !== origin.session.operationId ||', '', 'client.test.cjs'),
    ('client sends requests before hello', CLIENT,
     "if (this.handshaking && method !== 'hello')", 'if (false)', 'client.test.cjs'),
    ('client accepts unsolicited reply', CLIENT,
     'if (pending !== undefined) {',
     'if (pending === undefined) { this.adoptSnapshot(message.response.snapshot); } else {', 'client.test.cjs'),
    ('client accepts stale-epoch events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.seq <= this.lastEventSeq) {', 'client.test.cjs'),
    ('client retries after terminal EOF', CLIENT,
     "token === this.opToken && this.status === 'syncing' && !this.transport && !this.handshaking",
     "token === this.opToken && !this.transport && !this.handshaking", 'client.test.cjs'),
    ('host accepts subscribe while ending', HOST,
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (this.isEnding()) {',
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (false) {', 'host.test.cjs'),
    ('client connectWithRetry ignores stopIntent', CLIENT,
     "    this.stopIntent = target ?? 'manual';\n", '', 'client.test.cjs'),
    ('user error echoes raw unknown code', 'modules/contract/UiFormat.ts',
     "  return key ? tr(key) : '';",
     "  return key === 'operation_failed' ? code : (key ? tr(key) : '');", 'ui_contract.test.cjs'),
    ('probe URL accepts http or userinfo', PROTOCOL,
     "  if (/[\\u0000-\\u0020\\u007f]/.test(value) || !value.startsWith('https://') || value.indexOf('#') >= 0) {\n    return false;\n  }",
     '  if (false) { return false; }', 'host.test.cjs'),
    ('host allows node control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)", 'host.test.cjs'),
    ('reload skips pending RPCs', HOST,
     'this.asyncInFlight > 1 || this.networkInFlight', 'this.networkInFlight', 'host.test.cjs'),
    ('reload skips idle cleanup', HOST,
     'this.networkInFlight || this.idleCleanupInFlight', 'this.networkInFlight', 'host.test.cjs'),
    ('mode read enters a reloading core', HOST,
     '} else if (this.reloading) {', "} else if (this.reloading && request.m !== 'get_mode') {", 'host.test.cjs'),
    ('tunnel loss leaves reload waiting', HOST,
     "if (session.state === 'Stopping') this.notifySettled();", '', 'host.test.cjs'),
    ('host allows overlapping probes', HOST,
     '    if (this.probeInFlight) {',
     '    if (false) {', 'host.test.cjs'),
    ('global mode drops safety deny rules', SINGBOX + 'RouteDerivation.ts',
     "  if (action === 'hijack-dns' || action === 'reject' || action === 'sniff' || action === 'resolve') {",
     '  if (false) {', 'derivation.test.cjs'),
    ('direct mode drops safety deny rules', SINGBOX + 'RouteDerivation.ts',
     "  if (typeof outbound === 'string' && blockTags.has(outbound)) {",
     '  if (false) {', 'derivation.test.cjs'),
    ('selector filters out non-proxy members via proxyOnly', SINGBOX + 'RoutingPlan.ts',
     "if (typeof m === 'string' && m.length > 0 && proxyOnly.has(m) && !seen.has(m)) {",
     "if (typeof m === 'string' && m.length > 0 && !seen.has(m)) {", 'derivation.test.cjs'),
    ('host allows mode control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)", 'host.test.cjs'),
    ('network monitor not stopped on session end', HOST,
     'this.ports.network?.stop();', '', 'network.test.cjs'),
    ('late network registration leaks the listener', 'apps/harmony/vpn/HarmonyNetworkMonitor.ets',
     'if (!err) unregister(conn);', '', 'network.test.cjs'),
    ('registration replay resets the network', 'apps/harmony/vpn/HarmonyNetworkMonitor.ets',
     'if (sample.key !== this.appliedKey) {', 'if (true) {', 'network.test.cjs'),
    ('native start races the network seed', 'apps/harmony/vpn/NativeCoreResource.ts',
     'await this.initializeNetwork();', 'void this.initializeNetwork();', 'network.test.cjs'),
    ('startup check races a pending change', HOST,
     'if (this.networkTimer === undefined) void this.refreshNetwork(false);',
     'void this.refreshNetwork(false);', 'network.test.cjs'),
    ('failed network write consumes the key', 'apps/harmony/vpn/HarmonyNetworkMonitor.ets',
     'await this.publish(JSON.stringify(sample.snapshot));',
     'this.appliedKey = sample.key; await this.publish(JSON.stringify(sample.snapshot));', 'network.test.cjs'),
    ('notification leaks unsanitized coreId', 'modules/contract/VpnNotification.ts',
     "  return SAFE_CORE_ID.test(trimmed) ? trimmed : 'vpn';",
     "  return trimmed;", 'ui_contract.test.cjs'),
    ('reconnect skips connect when connectBusy is true', SESSION,
     'if (this.policyRestarting && this.hasExistingVpnSession())',
     'if (this.hasExistingVpnSession())', LIFECYCLE),
    ('online node selection ignores identity change', 'modules/contract/NodeSelection.ts',
     '  if (!canPersistOnlineSelection(options.captured, options.getCurrent())) {\n    return false;\n  }',
     '  if (false) {\n    return false;\n  }', 'ui_contract.test.cjs'),
]


def tracked_tree(destination):
    listing = subprocess.run(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=ROOT,
                             check=True, capture_output=True).stdout.decode().split('\0')
    for name in filter(None, listing):
        source = ROOT / name
        if source.is_file():
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)


def run_step(root, cmd, timeout, *, baseline=None):
    try:
        result = subprocess.run(cmd, cwd=root, capture_output=True, timeout=timeout)
        code, stdout, stderr = result.returncode, result.stdout, result.stderr
        reason = f'exit {code}'
    except subprocess.TimeoutExpired as exc:
        code, stdout, stderr = 124, exc.stdout, exc.stderr
        reason = f'timeout after {timeout}s'
    if code and baseline:
        lines = [f'{baseline} baseline: {reason}']
        for label, data in (('stdout', stdout), ('stderr', stderr)):
            if data:
                lines.append(f'{label} tail: {data[-800:].decode("utf-8", errors="replace")}')
        print('\n'.join(lines), file=sys.stderr)
    return code


def run_single_mutation(worker_queue, node, tsc, item):
    index, name, path, original, mutated, target = item
    worker_dir = worker_queue.get()
    try:
        target_file = worker_dir / path
        text = target_file.read_text(encoding='utf-8')
        target_file.write_text(text.replace(original, mutated), encoding='utf-8')
        compiled_dir = worker_dir / '.compiled-session-mut'
        try:
            if target == 'build':
                passed, message = check_target(worker_dir, [sys.executable, '-B', 'tests/mutation_outcome.py'],
                                               180, name, target, worker_dir / 'tests/session')
                return index, passed, message
            shutil.rmtree(compiled_dir, ignore_errors=True)
            compile_code = run_step(
                worker_dir,
                [sys.executable, 'tests/session/run_tests.py', '--node', node, '--tsc', tsc,
                 '--compile-only', str(compiled_dir)],
                timeout=90,
            )
            if compile_code != 0:
                passed, message = classify_outcome('compile', compile_code, name)
                return index, passed, message
            passed, message = check_target(
                worker_dir,
                [sys.executable, 'tests/session/run_tests.py', '--node', node, '--tsc', tsc,
                 '--compiled-ts', str(compiled_dir), '--only', target],
                90, name, target, worker_dir / 'tests/session',
            )
            return index, passed, message
        finally:
            shutil.rmtree(compiled_dir, ignore_errors=True)
            target_file.write_text(text, encoding='utf-8')
    finally:
        worker_queue.put(worker_dir)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True)
    parser.add_argument('--jobs', type=int, default=None,
                        help='maximum parallel worker trees (default: min(cpu_count, 8, len(MUTATIONS)))')
    args = parser.parse_args()
    if args.jobs is not None and args.jobs < 1:
        print('FAIL: --jobs must be >= 1', file=sys.stderr)
        return 2
    jobs = args.jobs if args.jobs is not None else min(max(1, os.cpu_count() or 1), 8, len(MUTATIONS))

    failures = 0
    results = [None] * len(MUTATIONS)
    t_start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='proxypane-mutations-') as directory:
        base = Path(directory) / 'tree'
        tracked_tree(base)

        t_base0 = time.monotonic()
        with ThreadPoolExecutor(max_workers=2) as baseline_pool:
            baseline_futures = {
                'session': baseline_pool.submit(
                    run_step, base, [sys.executable, 'tests/session/run_tests.py', '--node', args.node, '--tsc', args.tsc],
                    180, baseline='session'
                ),
                'build': baseline_pool.submit(
                    run_step, base, [sys.executable, '-B', '-m', 'unittest', 'scripts.tests.test_build_app'],
                    180, baseline='build'
                ),
            }
            for kind, future in baseline_futures.items():
                if future.result() != 0:
                    print(f'FAIL: unmutated {kind} suite does not pass')
                    return 1
        t_baseline = time.monotonic() - t_base0

        valid_mutations = []
        for index, (name, path, original, mutated, target) in enumerate(MUTATIONS):
            text = (base / path).read_text(encoding='utf-8')
            if text.count(original) != 1:
                results[index] = (False, f'FAIL: mutation "{name}" does not match {path} exactly once')
                failures += 1
            else:
                valid_mutations.append((index, name, path, original, mutated, target))

        t_mut0 = time.monotonic()
        worker_count = 0
        if valid_mutations:
            worker_count = min(jobs, len(valid_mutations))
            worker_queue = queue.Queue()
            if worker_count == 1:
                worker_queue.put(base)
            else:
                for worker_index in range(worker_count):
                    worker_dir = Path(directory) / f'worker-{worker_index}'
                    shutil.copytree(base, worker_dir, symlinks=True)
                    worker_queue.put(worker_dir)

            with ThreadPoolExecutor(max_workers=worker_count) as pool:
                futures = [pool.submit(run_single_mutation, worker_queue, args.node, args.tsc, item)
                           for item in valid_mutations]
                for future in futures:
                    index, passed, message = future.result()
                    results[index] = (passed, message)
                    if not passed:
                        failures += 1
        t_mut = time.monotonic() - t_mut0

        for item in results:
            _, message = item
            print(message)

    t_total = time.monotonic() - t_start
    print(f'Timing: baseline={t_baseline:.2f}s mutations={t_mut:.2f}s total={t_total:.2f}s workers={worker_count}')
    print(f'{"FAIL" if failures else "PASS"}: {len(MUTATIONS) - failures}/{len(MUTATIONS)} mutations rejected')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
