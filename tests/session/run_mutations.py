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
HOST = 'apps/harmony/vpn/ExtensionHost.ts'
CLIENT = 'modules/contract/ControlSessionClient.ts'
PROTOCOL = 'modules/contract/ControlProtocol.ts'
BUILD = 'apps/harmony/build.py'

# High-risk security and state invariants only (run on demand via --with-mutations).
# (name, file, original text, mutated text, target test or 'build')
MUTATIONS = [
    ('accept a listening inbound', PROFILE,
     "if (inbound['type'] !== 'tun') {", 'if (false) {', 'derivation.test.cjs'),
    ('clash_api external_controller leaked to core', PROFILE,
     "if (ak === 'default_mode') {",
     "if (ak === 'default_mode' || ak === 'external_controller') {", 'derivation.test.cjs'),
    ('top-level services leaked to core', PROFILE,
     'if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0) {',
     "if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0 || key === 'services') {", 'derivation.test.cjs'),
    ('accept interface-bound resolvers', PROFILE,
     "const DNS_REFUSED = ['dhcp', 'mdns'];", 'const DNS_REFUSED: string[] = [];', 'derivation.test.cjs'),
    ('accept socket binding options', PROFILE,
     "const DIAL_REFUSED = ['bind_interface',", "const DIAL_REFUSED = ['not_bind_interface',", 'derivation.test.cjs'),
    ('binding options checked only at the top level', PROFILE,
     '    checkDial(value[key], childPath);\n', '', 'derivation.test.cjs'),
    ('file paths in rule sets not checked', PROFILE,
     "checkFile(ruleSet['path'], `$.route.rule_set[${index}].path`);", '', 'derivation.test.cjs'),
    ('excluded apps mapped to the trusted list', CONFIG,
     '    config.blockedApplications = plan.apps.bundles.slice();', '    config.trustedApplications = plan.apps.bundles.slice();',
     'derivation.test.cjs'),
    ('omit the VPN DNS hijack rule', PROFILE,
     "route['rules'] = [hijack as Json].concat(rules);", "route['rules'] = rules;", 'derivation.test.cjs'),
    ('leave interface control to the profile', PROFILE,
     "route['auto_detect_interface'] = true;", '', 'derivation.test.cjs'),
    ('accept absolute paths', PROFILE,
     "(item.startsWith('/') || item.startsWith('~') ||", '(false ||', 'derivation.test.cjs'),
    ('plan without the IPv6 default route', PROFILE,
     "      { address: '::', prefixLength: 0 },\n", '', 'derivation.test.cjs'),
    ('IPv6 not claimed', CONFIG, 'isIPv6Accepted: true,', 'isIPv6Accepted: false,', 'derivation.test.cjs'),
    ('second session in one process', HOST,
     '      if (this.session === undefined) {\n        if (this.idleTimer', '      if (true) {\n        if (this.idleTimer',
     'host.test.cjs'),
    ('no revision check', HOST, 'if (request.rev !== this.options.revision) {', 'if (false) {', 'host.test.cjs'),
    ('no epoch check', HOST, 'if (request.epoch !== this.options.epoch) {', 'if (false) {', 'host.test.cjs'),
    ('exit before closing clients and the endpoint', HOST,
     '    await Promise.resolve();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    Array.from(this.clients).forEach((client: number) => this.endpoint.close(client, \'service_ending\'));\n    await this.waitUntil(() => this.clients.size === 0, deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log(\'control endpoint stop failed\');\n    }\n    await this.platformExit.end();',
     '    await this.platformExit.end();\n    const deadline = Date.now() + this.options.flushMs;\n    await this.waitUntil(() => this.inFlight === 0, deadline);\n    this.flushStateEvent();\n    Array.from(this.clients).forEach((client: number) => this.endpoint.close(client, \'service_ending\'));\n    await this.waitUntil(() => this.clients.size === 0, deadline);\n    this.clearTrafficTimer();\n    try {\n      await this.endpoint.stop();\n    } catch (error) {\n      this.log(\'control endpoint stop failed\');\n    }',
     'host.test.cjs'),
    ('backup Extension accepted', BUILD, '    if "backup" in types:', '    if False:', 'build'),
    ('client accepts unsolicited reply', CLIENT,
     'if (pending !== undefined) {',
     'if (pending === undefined) { this.adoptSnapshot(message.response.snapshot); } else {', 'client.test.cjs'),
    ('client accepts stale-epoch events', CLIENT,
     'if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {',
     'if (event.seq <= this.lastEventSeq) {', 'client.test.cjs'),
    ('host accepts subscribe while ending', HOST,
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (this.isEnding()) {',
     '  private subscribe(client: number, id: number, args: SubscribeArgs): void {\n    if (false) {', 'host.test.cjs'),
    ('client connectWithRetry ignores stopIntent', CLIENT,
     '    const token = ++this.opToken;\n    this.stopIntent = true;\n    this.desiredSubscription = undefined;\n    this.cancelRetrySleep();',
     '    const token = ++this.opToken;\n    this.desiredSubscription = undefined;\n    this.cancelRetrySleep();', 'client.test.cjs'),
    ('user error echoes raw unknown code', 'modules/contract/UiFormat.ts',
     "  return '操作未能完成，请查看脱敏诊断日志';",
     '  return trimmed;', 'ui_contract.test.cjs'),
    ('probe URL accepts http or userinfo', PROTOCOL,
     "  if (/[\\u0000-\\u0020\\u007f]/.test(value) || !value.startsWith('https://') || value.indexOf('#') >= 0) {\n    return false;\n  }",
     '  if (false) { return false; }', 'host.test.cjs'),
    ('host allows node control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.nodes === undefined)", 'host.test.cjs'),
    ('host allows overlapping probes', HOST,
     '    if (this.probeInFlight) {',
     '    if (false) {', 'host.test.cjs'),
    ('global mode drops safety deny rules', PROFILE,
     "  if (action === 'hijack-dns' || action === 'reject' || action === 'sniff' || action === 'resolve') {",
     '  if (false) {', 'derivation.test.cjs'),
    ('direct mode drops safety deny rules', PROFILE,
     "  if (typeof outbound === 'string' && blockTags.has(outbound)) {",
     '  if (false) {', 'derivation.test.cjs'),
    ('selector filters out non-proxy members via reachesProxy', PROFILE,
     "if (typeof m === 'string' && m.length > 0 && reachesProxy.has(m)) {",
     "if (typeof m === 'string' && m.length > 0) {", 'derivation.test.cjs'),
    ('host allows mode control while not Connected', HOST,
     "    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)",
     "    if (false) {\n      this.send(client, this.reply(id, false, 'not_running'));\n      return undefined;\n    }\n    if (this.ports.mode === undefined)", 'host.test.cjs'),
    ('network monitor not stopped on session end', HOST,
     'this.ports.network?.stop();', '', 'host.test.cjs'),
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
    ('diagnostic report leaks URL query or credentials', 'modules/contract/DiagnosticReport.ts',
     "  clean = clean.replace(\n"
     "    /([a-z][a-z0-9+.-]*:\\/\\/)([^\\s\"'<>)\\]}]+)/gi,\n"
     "    (_m: string, schemePrefix: string, rest: string) => {\n"
     "      const scheme = schemePrefix.slice(0, -3).toLowerCase();\n"
     "      if (SHARE_URI_SCHEMES.has(scheme)) {\n"
     "        return `${schemePrefix}<redacted>`;\n"
     "      }\n"
     "      const pathIdx = rest.search(/[/?#]/);\n"
     "      const authority = pathIdx === -1 ? rest : rest.slice(0, pathIdx);\n"
     "      const suffix = pathIdx === -1 ? '' : rest.slice(pathIdx);\n"
     "      const atIdx = authority.lastIndexOf('@');\n"
     "      const redactedAuthority = atIdx > 0 ? `<redacted>@${authority.slice(atIdx + 1)}` : authority;\n"
     "      if (suffix.length === 0) {\n"
     "        return `${schemePrefix}${redactedAuthority}`;\n"
     "      }\n"
     "      if (suffix.startsWith('/')) {\n"
     "        const hasNonEmptyPath = suffix.length > 1 && suffix[1] !== '?' && suffix[1] !== '#';\n"
     "        if (hasNonEmptyPath) {\n"
     "          return `${schemePrefix}${redactedAuthority}/<redacted>`;\n"
     "        }\n"
     "        const qIdx = suffix.search(/[?#]/);\n"
     "        return qIdx === -1\n"
     "          ? `${schemePrefix}${redactedAuthority}/`\n"
     "          : `${schemePrefix}${redactedAuthority}/${suffix[qIdx]}<redacted>`;\n"
     "      }\n"
     "      return `${schemePrefix}${redactedAuthority}${suffix[0]}<redacted>`;\n"
     "    }\n"
     "  );",
     '', 'ui_contract.test.cjs'),
    ('diagnostic report leaks key-value secrets', 'modules/contract/DiagnosticReport.ts',
     "  clean = clean.replace(\n"
     "    /((?:^|[^A-Za-z0-9])authorization\\s*[:=]\\s*(?:bearer|basic|digest)\\s+)(?:[^;\\]})]|\"(?:\\\\.|[^\"])*\"|'(?:\\\\.|[^'])*')+/gi,\n"
     "    '$1<redacted>'\n"
     "  );\n"
     "  clean = clean.replace(\n"
     "    /((?:^|[^A-Za-z0-9])(?:token|password|passwd|secret|apikey|api_key|authorization|auth|uuid|key)(?:\\\\?[\"'])?\\s*[:=]\\s*)(?!(?:bearer|basic|digest)\\s+<redacted>)(?:\"[^\"]*\"|'[^']*'|[^\\s,;\\]})]+)/gi,\n"
     "    '$1<redacted>'\n"
     "  );",
     '', 'ui_contract.test.cjs'),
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
