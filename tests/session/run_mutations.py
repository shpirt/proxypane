#!/usr/bin/env python3
"""Failure controls for the Extension assembly slice: each mutation removes one guard in a
temporary copy of the tracked tree and must make its suite fail. The working tree is never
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

ROOT = Path(__file__).resolve().parents[2]
PROFILE = 'apps/harmony/vpn/SingBoxProfile.ts'
CONFIG = 'apps/harmony/vpn/HarmonyVpnConfig.ets'
PLAN = 'modules/contract/TunnelPlan.ts'
HOST = 'apps/harmony/vpn/ExtensionHost.ts'
PREPARATION = 'apps/harmony/vpn/ProfilePreparation.ts'
COORDINATOR = 'apps/harmony/vpn/SessionCoordinator.ts'
CLIENT = 'modules/contract/ControlSessionClient.ts'
PROTOCOL = 'modules/contract/ControlProtocol.ts'
BUILD = 'apps/harmony/build.py'

# (name, file, original text, mutated text, suite)
MUTATIONS = [
    ('accept a listening inbound', PROFILE,
     "if (!isObject(inbound) || inbound['type'] !== 'tun') {", 'if (!isObject(inbound)) {', 'session'),
    ('drop unsupported tun options silently', PROFILE,
     'throw new DerivationError(`unsupported:inbounds[0].${label}`);', "notes.push('dropped');", 'session'),
    ('unknown tun key echoed in diagnostic', PROFILE,
     "const label = TUN_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';",
     'const label = key;', 'session'),
    ('unknown experimental key echoed in diagnostic', PROFILE,
     "const label = EXPERIMENTAL_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';",
     'const label = key;', 'session'),
    ('unknown path leaf key echoed in diagnostic', PROFILE,
     "return KNOWN_PATH_LEAF_KEYS.indexOf(key) >= 0 ? key : 'unknown_path';",
     'return key;', 'session'),
    ('unknown structural key echoed in diagnostic', PROFILE,
     "return KNOWN_STRUCTURAL_KEYS.indexOf(key) >= 0 ? key : 'unknown_field';",
     'return key;', 'session'),
    ('accept interface-bound resolvers', PROFILE,
     "const DNS_REFUSED = ['local', 'dhcp', 'mdns'];", 'const DNS_REFUSED: string[] = [];', 'session'),
    ('accept socket binding options', PROFILE,
     "const DIAL_REFUSED = ['bind_interface',", "const DIAL_REFUSED = ['not_bind_interface',", 'session'),
    ('binding options checked only at the top level', PROFILE,
     '    checkDial(value[key], childPath);\n', '', 'session'),
    ('binding options not checked at all', PROFILE, "  checkDial(root, '');\n", '', 'session'),
    ('file paths in rule sets not checked', PROFILE,
     "checkFile(ruleSet['path'], `$.route.rule_set[${index}].path`);", '', 'session'),
    ('every bare path treated as a file', PROFILE,
     "if (key.endsWith('_path') || key === 'output') {", "if (key === 'path' || key.endsWith('_path') || key === 'output') {",
     'session'),
    ('frame limits counted in UTF-16 units', 'modules/contract/Text.ts', '      bytes += 3;', '      bytes += 1;', 'session'),
    ('refused first start keeps the Extension', HOST, "        this.endQuietly('start_refused');\n", '', 'session'),
    ('app lists not carried into the plan', PROFILE,
     '  const plan = singBoxTunnelPlan(inbound.apps);', '  const plan = singBoxTunnelPlan();', 'session'),
    ('both app lists accepted', PROFILE, "        if (apps.mode !== 'all') {", '        if (false) {', 'session'),
    ('bundle names not validated', PROFILE, "if (typeof item !== 'string' || !isBundleName(item)) {",
     "if (typeof item !== 'string') {", 'session'),
    ('excluded apps mapped to the trusted list', CONFIG,
     '    config.blockedApplications = plan.apps.bundles.slice();', '    config.trustedApplications = plan.apps.bundles.slice();',
     'session'),
    ('plan check accepts any app policy', PLAN, "    fail('apps');", '', 'session'),
    ('local DNS accepted', PROFILE, "const DNS_REFUSED = ['local', 'dhcp', 'mdns'];",
     "const DNS_REFUSED = ['dhcp', 'mdns'];", 'session'),
    ('legacy DNS servers accepted', PROFILE, "typeof type !== 'string' || type.length === 0 || type === 'legacy' || ",
     "typeof type === 'string' && ", 'session'),
    ('plan check crashes on malformed bundles', PLAN, "typeof bundle === 'string' && isBundleName(bundle)",
     'isBundleName(bundle)', 'session'),
    ('omit the VPN DNS hijack rule', PROFILE,
     "route['rules'] = [hijack as Json].concat(rules);", "route['rules'] = rules;", 'session'),
    ('leave interface control to the profile', PROFILE,
     "route['auto_detect_interface'] = true;", '', 'session'),
    ('accept absolute paths', PROFILE,
     "(item.startsWith('/') || item.startsWith('~') ||", '(false ||', 'session'),
    ('plan without the IPv6 default route', PROFILE,
     "      { address: '::', prefixLength: 0 },\n", '', 'session'),
    ('plan check without the default routes', PLAN,
     "if (!has('0.0.0.0') || !has('::')) {", 'if (false) {', 'session'),
    ("IPv6 routes via '::'", CONFIG,
     "{ address: 'fe80::', family: FAMILY_IPV6 }", "{ address: '::', family: FAMILY_IPV6 }", 'session'),
    ('IPv6 not claimed', CONFIG, 'isIPv6Accepted: true,', 'isIPv6Accepted: false,', 'session'),
    ('second session in one process', HOST,
     '      if (this.session === undefined) {\n        if (this.idleTimer', '      if (true) {\n        if (this.idleTimer',
     'session'),
    ('no revision check', HOST, 'if (request.rev !== this.options.revision) {', 'if (false) {', 'session'),
    ('no epoch check', HOST, 'if (request.epoch !== this.options.epoch) {', 'if (false) {', 'session'),
    ('no idle bound', HOST, '    this.idleTimer = setTimeout(() => {\n      this.idleTimer = undefined;\n      if',
     '    this.idleTimer = undefined && setTimeout(() => {\n      this.idleTimer = undefined;\n      if', 'session'),
    ('exit before closing clients and the endpoint', HOST,
     '    await Promise.resolve();\n    const deadline', '    await this.platformExit.end();\n    const deadline', 'session'),
    ('released session not reported as ending', HOST,
     "phase: ending ? 'ending' : this.phase,", 'phase: this.phase,', 'session'),
    ('stop before start keeps the Extension', HOST,
     "      this.endQuietly('stopped_waiting');", '', 'session'),
    ('cancellation reported as failure', PREPARATION,
     '    } catch (error) {\n      if (!cancellation.cancelled) {\n        this.record(failureCode',
     '    } catch (error) {\n      if (true) {\n        this.record(failureCode', 'session'),
    ("profile refs with ':' refused", COORDINATOR, '[A-Za-z0-9_:-]{1,128}', '[A-Za-z0-9_-]{1,128}', 'session'),
    ('backup Extension accepted', BUILD, '    if "backup" in types:', '    if False:', 'build'),
    ('client accepts unsolicited reply', CLIENT,
     'if (pending !== undefined) {',
     'if (pending === undefined) { this.adoptSnapshot(message.response.snapshot); } else {', 'session'),
    ('client accepts stale-epoch events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.seq <= this.lastEventSeq) {', 'session'),
    ('client accepts out-of-order events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.epoch !== this.epoch) {', 'session'),
    ('client keeps old transport on timeout', CLIENT,
     "        if (method !== 'hello' && !this.handshaking) {\n          this.handleConnectionLoss(`${method} timed out`);\n        }",
     '        if (false) {}', 'session'),
    ('client marks EOF as service_ended without refused', CLIENT,
     "    this.setStatus('syncing', reason);",
     "    this.setStatus('service_ended', reason);", 'session'),
    ('client does not reset seq on new epoch', CLIENT,
     '      if (this.epoch !== hello.epoch) {\n        this.epoch = hello.epoch;\n        this.lastEventSeq = 0;\n      }',
     '      this.epoch = hello.epoch;', 'session'),
    ('client does not re-subscribe on reconnect', CLIENT,
     '      if (this.desiredSubscription !== undefined && !this.stopIntent) {',
     '      if (false) {', 'session'),
    ('host does not remove failing subscriber', HOST,
     '    if (!this.endpoint.send(client, JSON.stringify(payload))) {\n      this.clients.delete(client);\n      this.subscribers.delete(client);',
     '    if (!this.endpoint.send(client, JSON.stringify(payload))) {\n      this.clients.delete(client);', 'session'),
    ('host accepts subscribe while ending', HOST,
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (this.isEnding()) {',
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (false) {', 'session'),
    ('protocol accepts oversize log limit', PROTOCOL,
     '    validId(args.limit, 1) && args.limit <= MAX_LOG_LIMIT;',
     '    validId(args.limit, 1);', 'session'),
    ('protocol accepts event and response together', PROTOCOL,
     '  if (hasEvent === hasResponse) {',
     '  if (!hasEvent && !hasResponse) {', 'session'),
    ('client leaks transport on hello failure', CLIENT,
     "      try {\n        hello = await this.request('hello', revision);\n      } catch (error) {\n        if (this.generation === gen) {\n          await this.dropTransport('hello failed');\n        }",
     "      try {\n        hello = await this.request('hello', revision);\n      } catch (error) {", 'session'),
    ('client enters reconnect on handshake close', CLIENT,
     "        if (this.handshaking) {\n          this.dropTransport(reason).catch(() => {});\n        } else {\n          this.handleConnectionLoss(reason);\n        }",
     '        this.handleConnectionLoss(reason);', 'session'),
    ('client connectWithRetry ignores stopIntent', CLIENT,
     '    const token = ++this.opToken;\n    this.stopIntent = true;\n    this.desiredSubscription = undefined;\n    this.cancelRetrySleep();',
     '    this.desiredSubscription = undefined;', 'session'),
    ('tryReconnect without opToken clobbers attach', CLIENT,
     '    } catch (error) {\n      if (this.closed || this.stopIntent || token !== this.opToken) {\n        return;\n      }',
     '    } catch (error) {\n      if (this.closed || this.stopIntent) {\n        return;\n      }', 'session'),
    ('host emits stale traffic sample after resubscribe', HOST,
     '    if (gen !== this.trafficGen || !this.trafficActive || !this.shouldSampleTraffic()) {\n      return;\n    }',
     '    if (!this.trafficActive || !this.shouldSampleTraffic()) {\n      return;\n    }', 'session'),
    ('capability gate ignores linked flag', 'modules/contract/CoreDescriptor.ts',
     '  if (!descriptor.linked) {\n    return false;\n  }',
     '  if (false) {\n    return false;\n  }', 'session'),
    ('capability gate enables unverified controls', 'modules/contract/CoreDescriptor.ts',
     "  return capabilityOf(descriptor, key).support === 'supported';",
     "  return capabilityOf(descriptor, key).support !== 'unsupported';", 'session'),
    ('stop button disabled while IPC syncing', 'modules/contract/UiFormat.ts',
     "  if (status === 'connecting' || status === 'syncing' || status === 'connected') {",
     "  if (status === 'connecting' || status === 'connected') {", 'session'),
    ('user error echoes raw unknown code', 'modules/contract/UiFormat.ts',
     "  return '操作未能完成，请查看脱敏诊断日志';",
     '  return trimmed;', 'session'),
    ('byte formatter accepts invalid byte string', 'modules/contract/UiFormat.ts',
     "  if (!UINT64_DECIMAL.test(decimalStr)) {\n    return '0 B';\n  }",
     '  if (false) {}', 'session'),
    ('disconnected status shown as connected', 'modules/contract/UiFormat.ts',
     "  if (status === 'disconnected') {",
     '  if (false) {', 'session'),
    ('byte formatter overflows to 1024 KiB', 'modules/contract/UiFormat.ts',
     '  if (scaled >= 102400n && unitIdx < BYTE_UNITS.length - 1) {\n    unitIdx++;\n    scaled = 100n;\n  }',
     '  if (false) {}', 'session'),
    ('probe URL accepts http or userinfo', PROTOCOL,
     "  if (/[\\u0000-\\u0020\\u007f]/.test(value) || !value.startsWith('https://') || value.indexOf('#') >= 0) {\n    return false;\n  }",
     '  if (false) { return false; }', 'session'),
    ('protocol accepts oversize groups limit', PROTOCOL,
     '    validId(args.limit, 1) && args.limit <= MAX_GROUPS_LIMIT;',
     '    validId(args.limit, 1);', 'session'),
    ('host allows node control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {",
     '    if (false) {', 'session'),
    ('host allows overlapping probes', HOST,
     '    if (this.probeInFlight) {',
     '    if (false) {', 'session'),
    ('client uses short timeout for probe', CLIENT,
     "      method === 'probe' && probe !== undefined ?",
     '      false ?', 'session'),
    ('probe delay formatter treats null as 0 ms', 'modules/contract/UiFormat.ts',
     "  if (delayMs !== null && Number.isFinite(delayMs) && delayMs >= 0) {",
     '  if (delayMs === null) { return \'0 ms\'; }\n  if (Number.isFinite(delayMs) && delayMs >= 0) {', 'session'),
    ('global mode drops safety deny rules', PROFILE,
     "  if (policy.routingMode === 'global') {\n    const target = resolveGlobalOutbound(route, classes.globalCandidates, policy.globalOutbound);\n    rules = rules.filter((rule: Json) => isPreservedRule(rule, classes.blockTags));",
     "  if (policy.routingMode === 'global') {\n    const target = resolveGlobalOutbound(route, classes.globalCandidates, policy.globalOutbound);\n    rules = [];", 'session'),
    ('direct mode drops safety deny rules', PROFILE,
     "  } else if (policy.routingMode === 'direct') {\n    const target = resolveDirectOutbound(root, classes.directTags, classes.allTags, notes);\n    rules = rules.filter((rule: Json) => isPreservedRule(rule, classes.blockTags));",
     "  } else if (policy.routingMode === 'direct') {\n    const target = resolveDirectOutbound(root, classes.directTags, classes.allTags, notes);\n    rules = [];", 'session'),
    ('global mode guesses ambiguous proxy outbound', PROFILE,
     "  throw new DerivationError('unsupported:policy.global_ambiguous');",
     '  return globalCandidates[0];', 'session'),
    ('dns strategy skips setting dns.strategy', PROFILE,
     "  dns['strategy'] = policy.dnsStrategy;",
     '', 'session'),
    ('protocol accepts invalid start policy', PROTOCOL,
     '    (start.policy === undefined || validSessionPolicy(start.policy));',
     '    true;', 'session'),
    ('preparation drops session policy', PREPARATION,
     '      const derived = deriveSingBox(body, policy);',
     '      const derived = deriveSingBox(body);', 'session'),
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


def suite(root, kind, node, tsc):
    if kind == 'build':
        command = [sys.executable, '-m', 'unittest', 'scripts.tests.test_build_app']
    else:
        command = [sys.executable, 'tests/session/run_tests.py', '--node', node, '--tsc', tsc]
    try:
        return subprocess.run(command, cwd=root, capture_output=True, timeout=180).returncode
    except subprocess.TimeoutExpired:
        return 124


def run_single_mutation(worker_queue, node, tsc, item):
    index, name, path, original, mutated, kind = item
    worker_dir = worker_queue.get()
    try:
        target = worker_dir / path
        text = target.read_text(encoding='utf-8')
        target.write_text(text.replace(original, mutated), encoding='utf-8')
        try:
            code = suite(worker_dir, kind, node, tsc)
        finally:
            target.write_text(text, encoding='utf-8')
        if code == 0:
            return index, False, f'FAIL: mutation survived: {name}'
        return index, True, f'PASS: mutation rejected: {name}'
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
    with tempfile.TemporaryDirectory(prefix='proxypane-mutations-') as directory:
        base = Path(directory) / 'tree'
        tracked_tree(base)

        with ThreadPoolExecutor(max_workers=2) as baseline_pool:
            baseline_futures = {kind: baseline_pool.submit(suite, base, kind, args.node, args.tsc)
                                for kind in ('session', 'build')}
            for kind, future in baseline_futures.items():
                if future.result() != 0:
                    print(f'FAIL: unmutated {kind} suite does not pass')
                    return 1

        valid_mutations = []
        for index, (name, path, original, mutated, kind) in enumerate(MUTATIONS):
            target = base / path
            text = target.read_text(encoding='utf-8')
            if text.count(original) != 1:
                results[index] = (False, f'FAIL: mutation "{name}" does not match {path} exactly once')
                failures += 1
            else:
                valid_mutations.append((index, name, path, original, mutated, kind))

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

        for item in results:
            _, message = item
            print(message)

    print(f'{"FAIL" if failures else "PASS"}: {len(MUTATIONS) - failures}/{len(MUTATIONS)} mutations rejected')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
