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
PROFILE = 'apps/harmony/vpn/SingBoxProfile.ts'
CONFIG = 'apps/harmony/vpn/HarmonyVpnConfig.ets'
PLAN = 'modules/contract/TunnelPlan.ts'
HOST = 'apps/harmony/vpn/ExtensionHost.ts'
PREPARATION = 'apps/harmony/vpn/ProfilePreparation.ts'
COORDINATOR = 'apps/harmony/vpn/SessionCoordinator.ts'
CLIENT = 'modules/contract/ControlSessionClient.ts'
PROTOCOL = 'modules/contract/ControlProtocol.ts'
BUILD = 'apps/harmony/build.py'

# (name, file, original text, mutated text, target test or 'build')
MUTATIONS = [
    ('accept a listening inbound', PROFILE,
     "if (inbound['type'] !== 'tun') {", 'if (false) {', 'derivation.test.cjs'),
    ('drop unsupported tun options silently', PROFILE,
     'notes.push(`ignored:inbounds[${index}].${label}`);', '', 'derivation.test.cjs'),
    ('unknown tun key echoed in diagnostic', PROFILE,
     "const label = TUN_KNOWN_IGNORED.indexOf(key) >= 0 ? key : 'unknown_field';",
     'const label = key;', 'derivation.test.cjs'),
    ('unknown experimental key echoed in diagnostic', PROFILE,
     "const label = EXPERIMENTAL_KNOWN_IGNORED.indexOf(key) >= 0 ? key : 'unknown_field';",
     'const label = key;', 'derivation.test.cjs'),
    ('clash_api external_controller leaked to core', PROFILE,
     "if (ak === 'default_mode') {",
     "if (ak === 'default_mode' || ak === 'external_controller') {", 'derivation.test.cjs'),
    ('top-level services leaked to core', PROFILE,
     'if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0) {',
     "if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0 || key === 'services') {", 'derivation.test.cjs'),
    ('unknown path leaf key echoed in diagnostic', PROFILE,
     "return KNOWN_PATH_LEAF_KEYS.indexOf(key) >= 0 ? key : 'unknown_path';",
     'return key;', 'derivation.test.cjs'),
    ('unknown structural key echoed in diagnostic', PROFILE,
     "return KNOWN_STRUCTURAL_KEYS.indexOf(key) >= 0 ? key : 'unknown_field';",
     'return key;', 'derivation.test.cjs'),
    ('accept interface-bound resolvers', PROFILE,
     "const DNS_REFUSED = ['dhcp', 'mdns'];", 'const DNS_REFUSED: string[] = [];', 'derivation.test.cjs'),
    ('accept socket binding options', PROFILE,
     "const DIAL_REFUSED = ['bind_interface',", "const DIAL_REFUSED = ['not_bind_interface',", 'derivation.test.cjs'),
    ('binding options checked only at the top level', PROFILE,
     '    checkDial(value[key], childPath);\n', '', 'derivation.test.cjs'),
    ('binding options not checked at all', PROFILE, "  checkDial(root, '');\n", '', 'derivation.test.cjs'),
    ('file paths in rule sets not checked', PROFILE,
     "checkFile(ruleSet['path'], `$.route.rule_set[${index}].path`);", '', 'derivation.test.cjs'),
    ('every bare path treated as a file', PROFILE,
     "if (key.endsWith('_path') || key === 'output') {", "if (key === 'path' || key.endsWith('_path') || key === 'output') {",
     'derivation.test.cjs'),
    ('frame limits counted in UTF-16 units', 'modules/contract/Text.ts', '      bytes += 3;', '      bytes += 1;', 'derivation.test.cjs'),
    ('refused first start keeps the Extension', HOST, "        this.endQuietly('start_refused');\n", '', 'host.test.cjs'),
    ('app lists not carried into the plan', PROFILE,
     '  const plan = singBoxTunnelPlan(inbound.apps);', '  const plan = singBoxTunnelPlan();', 'derivation.test.cjs'),
    ('both app lists accepted', PROFILE, "        if (apps.mode !== 'all') {", '        if (false) {', 'derivation.test.cjs'),
    ('bundle names not validated', PROFILE, "if (typeof item !== 'string' || !isBundleName(item)) {",
     "if (typeof item !== 'string') {", 'derivation.test.cjs'),
    ('excluded apps mapped to the trusted list', CONFIG,
     '    config.blockedApplications = plan.apps.bundles.slice();', '    config.trustedApplications = plan.apps.bundles.slice();',
     'derivation.test.cjs'),
    ('plan check accepts any app policy', PLAN, "    fail('apps');", '', 'derivation.test.cjs'),
    ('mdns DNS accepted', PROFILE, "const DNS_REFUSED = ['dhcp', 'mdns'];",
     "const DNS_REFUSED = ['dhcp'];", 'derivation.test.cjs'),
    ('legacy DNS servers accepted', PROFILE, "typeof type !== 'string' || type.length === 0 || type === 'legacy' || ",
     "typeof type === 'string' && ", 'derivation.test.cjs'),
    ('plan check crashes on malformed bundles', PLAN, "typeof bundle === 'string' && isBundleName(bundle)",
     'isBundleName(bundle)', 'derivation.test.cjs'),
    ('omit the VPN DNS hijack rule', PROFILE,
     "route['rules'] = [hijack as Json].concat(rules);", "route['rules'] = rules;", 'derivation.test.cjs'),
    ('leave interface control to the profile', PROFILE,
     "route['auto_detect_interface'] = true;", '', 'derivation.test.cjs'),
    ('accept absolute paths', PROFILE,
     "(item.startsWith('/') || item.startsWith('~') ||", '(false ||', 'derivation.test.cjs'),
    ('plan without the IPv6 default route', PROFILE,
     "      { address: '::', prefixLength: 0 },\n", '', 'derivation.test.cjs'),
    ('plan check without the default routes', PLAN,
     "if (!has('0.0.0.0') || !has('::')) {", 'if (false) {', 'derivation.test.cjs'),
    ("IPv6 routes via '::'", CONFIG,
     "{ address: 'fe80::', family: FAMILY_IPV6 }", "{ address: '::', family: FAMILY_IPV6 }", 'derivation.test.cjs'),
    ('IPv6 not claimed', CONFIG, 'isIPv6Accepted: true,', 'isIPv6Accepted: false,', 'derivation.test.cjs'),
    ('second session in one process', HOST,
     '      if (this.session === undefined) {\n        if (this.idleTimer', '      if (true) {\n        if (this.idleTimer',
     'host.test.cjs'),
    ('no revision check', HOST, 'if (request.rev !== this.options.revision) {', 'if (false) {', 'host.test.cjs'),
    ('no epoch check', HOST, 'if (request.epoch !== this.options.epoch) {', 'if (false) {', 'host.test.cjs'),
    ('no idle bound', HOST, '    this.idleTimer = setTimeout(() => {\n      this.idleTimer = undefined;\n      if',
     '    this.idleTimer = undefined && setTimeout(() => {\n      this.idleTimer = undefined;\n      if', 'host.test.cjs'),
    ('exit before closing clients and the endpoint', HOST,
     '    await Promise.resolve();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    Array.from(this.clients).forEach((client: number) => this.endpoint.close(client, \'service_ending\'));\n    await this.waitUntil(() => this.clients.size === 0, deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log(\'control endpoint stop failed\');\n    }\n    await this.platformExit.end();',
     '    await this.platformExit.end();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    Array.from(this.clients).forEach((client: number) => this.endpoint.close(client, \'service_ending\'));\n    await this.waitUntil(() => this.clients.size === 0, deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log(\'control endpoint stop failed\');\n    }',
     'host.test.cjs'),
    ('released session not reported as ending', HOST,
     "phase: ending ? 'ending' : this.phase,", 'phase: this.phase,', 'host.test.cjs'),
    ('stop before start keeps the Extension', HOST,
     "      this.endQuietly('stopped_waiting');", '', 'host.test.cjs'),
    ('cancellation reported as failure', PREPARATION,
     '    } catch (error) {\n      if (!cancellation.cancelled) {\n        this.record(failureCode',
     '    } catch (error) {\n      if (true) {\n        this.record(failureCode', 'derivation.test.cjs'),
    ("profile refs with ':' refused", COORDINATOR, '[A-Za-z0-9_:-]{1,128}', '[A-Za-z0-9_-]{1,128}', 'coordinator.test.cjs'),
    ('backup Extension accepted', BUILD, '    if "backup" in types:', '    if False:', 'build'),
    ('client accepts unsolicited reply', CLIENT,
     'if (pending !== undefined) {',
     'if (pending === undefined) { this.adoptSnapshot(message.response.snapshot); } else {', 'client.test.cjs'),
    ('client accepts stale-epoch events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.seq <= this.lastEventSeq) {', 'client.test.cjs'),
    ('client accepts out-of-order events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.epoch !== this.epoch) {', 'client.test.cjs'),
    ('client keeps old transport on timeout', CLIENT,
     "        if (method !== 'hello' && !this.handshaking) {\n          this.handleConnectionLoss(`${method} timed out`);\n        }",
     '        if (false) {}', 'client.test.cjs'),
    ('client marks EOF as service_ended without refused', CLIENT,
     "    this.setStatus('syncing', reason);",
     "    this.setStatus('service_ended', reason);", 'client.test.cjs'),
    ('client does not reset seq on new epoch', CLIENT,
     '      if (this.epoch !== hello.epoch) {\n        this.epoch = hello.epoch;\n        this.lastEventSeq = 0;\n      }',
     '      this.epoch = hello.epoch;', 'client.test.cjs'),
    ('client does not re-subscribe on reconnect', CLIENT,
     '      if (this.desiredSubscription !== undefined && !this.stopIntent) {',
     '      if (this.stopIntent && this.desiredSubscription !== undefined) {', 'client.test.cjs'),
    ('host does not remove failing subscriber', HOST,
     '    if (!this.endpoint.send(client, JSON.stringify(payload))) {\n      this.clients.delete(client);\n      this.subscribers.delete(client);',
     '    if (!this.endpoint.send(client, JSON.stringify(payload))) {\n      this.clients.delete(client);', 'host.test.cjs'),
    ('host accepts subscribe while ending', HOST,
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (this.isEnding()) {',
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (false) {', 'host.test.cjs'),
    ('protocol accepts oversize log limit', PROTOCOL,
     '    validId(args.limit, 1) && args.limit <= MAX_LOG_LIMIT;',
     '    validId(args.limit, 1);', 'host.test.cjs'),
    ('protocol accepts event and response together', PROTOCOL,
     '  if (hasEvent === hasResponse) {',
     '  if (!hasEvent && !hasResponse) {', 'client.test.cjs'),
    ('client leaks transport on hello failure', CLIENT,
     "      try {\n        hello = await this.request('hello', revision);\n      } catch (error) {\n        if (this.generation === gen) {\n          await this.dropTransport('hello failed');\n        }",
     "      try {\n        hello = await this.request('hello', revision);\n      } catch (error) {", 'client.test.cjs'),
    ('client enters reconnect on handshake close', CLIENT,
     "        if (this.handshaking) {\n          this.dropTransport(reason).catch(() => {});\n        } else {\n          this.handleConnectionLoss(reason);\n        }",
     '        this.handleConnectionLoss(reason);', 'client.test.cjs'),
    ('client connectWithRetry ignores stopIntent', CLIENT,
     '    const token = ++this.opToken;\n    this.stopIntent = true;\n    this.desiredSubscription = undefined;\n    this.cancelRetrySleep();',
     '    const token = ++this.opToken;\n    this.desiredSubscription = undefined;\n    this.cancelRetrySleep();', 'client.test.cjs'),
    ('tryReconnect without opToken clobbers attach', CLIENT,
     '    } catch (error) {\n      if (this.closed || this.stopIntent || token !== this.opToken) {\n        return;\n      }',
     '    } catch (error) {\n      if (this.closed || this.stopIntent) {\n        return;\n      }', 'client.test.cjs'),
    ('host emits stale traffic sample after resubscribe', HOST,
     '    if (gen !== this.trafficGen || !this.trafficActive || !this.shouldSampleTraffic()) {\n      return;\n    }',
     '    if (!this.trafficActive || !this.shouldSampleTraffic()) {\n      return;\n    }', 'host.test.cjs'),
    ('capability gate ignores linked flag', 'modules/contract/CoreDescriptor.ts',
     '  if (!descriptor.linked) {\n    return false;\n  }',
     '  if (false) {\n    return false;\n  }', 'ui_contract.test.cjs'),
    ('capability gate enables unverified controls', 'modules/contract/CoreDescriptor.ts',
     "  return capabilityOf(descriptor, key).support === 'supported';",
     "  return capabilityOf(descriptor, key).support !== 'unsupported';", 'ui_contract.test.cjs'),
    ('stop button disabled while IPC syncing', 'modules/contract/UiFormat.ts',
     "  if (status === 'connecting' || status === 'syncing' || status === 'connected') {",
     "  if (status === 'connecting' || status === 'connected') {", 'ui_contract.test.cjs'),
    ('user error echoes raw unknown code', 'modules/contract/UiFormat.ts',
     "  return '操作未能完成，请查看脱敏诊断日志';",
     '  return trimmed;', 'ui_contract.test.cjs'),
    ('byte formatter accepts invalid byte string', 'modules/contract/UiFormat.ts',
     "  if (!UINT64_DECIMAL.test(decimalStr)) {\n    return '0 B';\n  }",
     '  if (false) {}', 'ui_contract.test.cjs'),
    ('disconnected status shown as connected', 'modules/contract/UiFormat.ts',
     "  if (status === 'disconnected') {",
     "  if (status === 'disconnected' && snapshot === undefined) { return '已连接'; }\n  if (status === 'disconnected') {", 'ui_contract.test.cjs'),
    ('byte formatter overflows to 1024 KiB', 'modules/contract/UiFormat.ts',
     '  if (scaled >= 102400n && unitIdx < BYTE_UNITS.length - 1) {\n    unitIdx++;\n    scaled = 100n;\n  }',
     '  if (false) {}', 'ui_contract.test.cjs'),
    ('probe URL accepts http or userinfo', PROTOCOL,
     "  if (/[\\u0000-\\u0020\\u007f]/.test(value) || !value.startsWith('https://') || value.indexOf('#') >= 0) {\n    return false;\n  }",
     '  if (false) { return false; }', 'host.test.cjs'),
    ('protocol accepts oversize groups limit', PROTOCOL,
     '    validId(args.limit, 1) && args.limit <= MAX_GROUPS_LIMIT;',
     '    validId(args.limit, 1);', 'host.test.cjs'),
    ('host allows node control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)", 'host.test.cjs'),
    ('host allows overlapping probes', HOST,
     '    if (this.probeInFlight) {',
     '    if (false) {', 'host.test.cjs'),
    ('client uses short timeout for probe', CLIENT,
     '        Math.max(this.requestTimeoutMs, Math.min(20000, probe.timeoutMs * 3 + 3000)) :',
     '        this.requestTimeoutMs :', 'client.test.cjs'),
    ('probe delay formatter treats null as 0 ms', 'modules/contract/UiFormat.ts',
     "  if (delayMs !== null && Number.isFinite(delayMs) && delayMs >= 0) {",
     '  if (delayMs === null) { return \'0 ms\'; }\n  if (Number.isFinite(delayMs) && delayMs >= 0) {', 'ui_contract.test.cjs'),
    ('global mode drops safety deny rules', PROFILE,
     "  if (action === 'hijack-dns' || action === 'reject' || action === 'sniff' || action === 'resolve') {",
     '  if (false) {', 'derivation.test.cjs'),
    ('direct mode drops safety deny rules', PROFILE,
     "  if (typeof outbound === 'string' && blockTags.has(outbound)) {",
     '  if (false) {', 'derivation.test.cjs'),
    ('host allows mode control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)", 'host.test.cjs'),
    ('network monitor not stopped on session end', HOST,
     'this.ports.network?.stop();', '', 'host.test.cjs'),
    ('protocol accepts unsafe mode name', PROTOCOL,
     "return typeof args.mode === 'string' && MODE_NAME.test(args.mode) && Object.keys(value as Object).length === 1;",
     "return typeof args.mode === 'string';", 'host.test.cjs'),
    ('global mode guesses ambiguous proxy outbound', PROFILE,
     "  throw new DerivationError('unsupported:policy.global_ambiguous');",
     '  return globalCandidates[0];', 'derivation.test.cjs'),
    ('dns strategy skips setting dns.strategy', PROFILE,
     "  dns['strategy'] = policy.dnsStrategy;",
     '', 'derivation.test.cjs'),
    ('protocol accepts invalid start policy', PROTOCOL,
     '    (start.policy === undefined || validSessionPolicy(start.policy));',
     '    true;', 'host.test.cjs'),
    ('preparation drops session policy', PREPARATION,
     '      const derived = deriveSingBox(body, policy);',
     '      const derived = deriveSingBox(body);', 'derivation.test.cjs'),
    ('notification leaks unsanitized coreId', 'modules/contract/VpnNotification.ts',
     "  return SAFE_CORE_ID.test(trimmed) ? trimmed : 'vpn';",
     "  return trimmed;", 'ui_contract.test.cjs'),
    ('reconnect skips connect when connectBusy is true', 'modules/contract/UiSessionController.ts',
     '    const flags = this.getFlags();\n    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {\n      return false;\n    }\n    this.setConnectBusy(true);\n    try {\n      const stopped = await disconnect();',
     '    const flags = this.getFlags();\n    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {\n      return false;\n    }\n    this.setConnectBusy(true);\n    try {\n      const stopped = await disconnect();\n      if (this.getFlags().connectBusy) return false;',
     'ui_contract.test.cjs'),
    ('online node selection ignores identity change', 'modules/contract/UiSessionController.ts',
     '  if (!canPersistOnlineSelection(options.captured, options.getCurrent())) {\n    return false;\n  }',
     '  if (false) {\n    return false;\n  }', 'ui_contract.test.cjs'),
    ('notification left active on service_ended', 'modules/contract/VpnNotification.ts',
     "  if (status === 'service_ended') {\n    return { active: false };\n  }",
     "  if (status === 'service_ended') {\n    return { active: true, content: { title: 'ProxyPane VPN', text: 'stale', additionalText: 'vpn' } };\n  }", 'ui_contract.test.cjs'),
    ('stale notification not cancelled on startup', 'modules/contract/VpnNotification.ts',
     '        if (this.lastPublishedKey.length > 0 || !this.hasReconciledCancel) {',
     '        if (this.lastPublishedKey.length > 0) {', 'ui_contract.test.cjs'),
    ('notification published when permission denied', 'modules/contract/VpnNotification.ts',
     "      if (this.permission !== 'enabled') {\n        this.emitState();\n        continue;\n      }",
     "      if (false) {\n        this.emitState();\n        continue;\n      }", 'ui_contract.test.cjs'),
    ('duplicate notification published on unchanged state', 'modules/contract/VpnNotification.ts',
     '      if (key !== this.lastPublishedKey) {',
     '      if (true) {', 'ui_contract.test.cjs'),
    ('slow publish not followed by cancel after disconnect', 'modules/contract/VpnNotification.ts',
     '    while (this.dirty && !this.disposed) {',
     '    for (let once = true; once && this.dirty && !this.disposed; once = false) {', 'ui_contract.test.cjs'),
    ('diagnostic report leaks URL query or credentials', 'modules/contract/DiagnosticReport.ts',
     "  clean = clean.replace(/([a-z][a-z0-9+.-]*:\\/\\/)[^\\s/@]+@/gi, '$1<redacted>@');\n  clean = clean.replace(/([a-z][a-z0-9+.-]*:\\/\\/[^\\s?#]+)[?#][^\\s]*/gi, '$1?<redacted>');",
     '', 'ui_contract.test.cjs'),
    ('diagnostic report leaks key-value secrets', 'modules/contract/DiagnosticReport.ts',
     "  clean = clean.replace(\n    /(\\b(?:token|password|passwd|secret|apikey|api_key|authorization|auth|uuid|key)\\s*[:=]\\s*)(?:\"[^\"]*\"|'[^']*'|[^\\s,;\\]})]+)/gi,\n    '$1<redacted>'\n  );",
     '', 'ui_contract.test.cjs'),
    ('diagnostic report unbounded log lines', 'modules/contract/DiagnosticReport.ts',
     '  const tail = input.logs.slice(-MAX_DIAGNOSTIC_LOG_LINES);',
     '  const tail = input.logs;', 'ui_contract.test.cjs'),
    ('preferences parser fails to bound profiles', 'modules/contract/SessionPreferences.ts',
     '  for (let i = 0; i < profileIds.length && profileCount < MAX_PREF_PROFILES; i++) {',
     '  for (let i = 0; i < profileIds.length; i++) {', 'ui_contract.test.cjs'),
    ('preferences removeProfile leaves stale profile entry', 'modules/contract/SessionPreferences.ts',
     '    if (key === profileId) {\n      continue;\n    }',
     '', 'ui_contract.test.cjs'),
    ('preferences store drops serialized flush loop', 'modules/contract/SessionPreferences.ts',
     '      while (this.dirty) {',
     '      for (let once = true; once && this.dirty; once = false) {', 'ui_contract.test.cjs'),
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


def run_step(root, cmd, timeout):
    try:
        return subprocess.run(cmd, cwd=root, capture_output=True, timeout=timeout).returncode
    except subprocess.TimeoutExpired:
        return 124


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
                    run_step, base, [sys.executable, 'tests/session/run_tests.py', '--node', args.node, '--tsc', args.tsc], 180
                ),
                'build': baseline_pool.submit(
                    run_step, base, [sys.executable, '-B', '-m', 'unittest', 'scripts.tests.test_build_app'], 180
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
