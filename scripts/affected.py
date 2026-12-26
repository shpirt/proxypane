"""Preview checks for a verified base. Execution and device selection are explicit."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import sys
import subprocess
import uuid

import change_scope
import ci

ROOT = ci.ROOT
sys.path.insert(0, str(ROOT / 'tests/ui'))
import build as ui_build  # noqa: E402
import run as ui_run  # noqa: E402

REPO, SCRIPT, UI = 'repository rules', 'script tests', 'UI runner host tests'
BRIDGE, TCP, TUN = 'native bridge host tests', 'probe TCP engine host tests', 'probe TUN engine host tests'
SESSION, PROFILE = 'session coordinator tests', 'profile store tests'
NATIVE, DEVICE = 'native session tests', 'device fixture tests'
ARK_LINT = 'required before merge: python3 -B scripts/ark_lint.py'
DOCS = ('README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md', 'tests/ui/README.md',
        'native/cores/sing-box/README.md', '.github/PULL_REQUEST_TEMPLATE.md')
ALL = {c[0] for c in ci.CHECKS}


def documentation(path):
    return (path in DOCS or path == 'site/.nojekyll' or
            path.startswith('site/') and path.endswith(('.html', '.css', '.png', '.txt', '.xml')) or
            path.endswith('.md') and path.startswith(('docs/', 'spikes/', 'tests/device-fixtures/')))


def select(paths):
    checks, jobs, manual = {REPO}, set(), set()
    for path in paths:
        name = Path(path).name
        if name.endswith('.py'):
            checks.add(ci.PY_LINT)
        if path.startswith(('apps/harmony/', 'modules/')):
            if name.endswith(('.ets', '.json5', '.d.ts')) or name == 'hvigorfile.ts':
                ignored = name.endswith('.ets') and any(
                    f'/src/{folder}/' in path for folder in ('ohosTest', 'test', 'mock'))
                if not ignored:
                    manual.add(ARK_LINT)
            elif name.endswith('.ts'):
                checks.add(ci.TS_LINT)
        if path.startswith('scripts/lint/') or path in ('tests/session/tsconfig.json', 'tests/profile/tsconfig.json'):
            checks.update((ci.TS_LINT, ci.PY_LINT))
        if path in ('scripts/lint/package.json', 'scripts/lint/package-lock.json'):
            checks.update(label for label, _, tools in ci.CHECKS if 'PP_TSC' in tools)
        if path == 'scripts/ark_lint.py':
            manual.add(ARK_LINT)
        if path in ('tests/profile/run_mutations.py', 'tests/session/run_mutations.py'):
            checks.add(SCRIPT)
        if path.startswith('apps/harmony/vpn/singbox/'):
            jobs.update([('latency', '*'), ('pages', 'N04')])
        if path.startswith('site/'):
            manual.add('review website content and rendering')
        if documentation(path):
            continue
        if path in ('.github/workflows/ci.yml', 'native/cores/sing-box/tests/run_tests.py'):
            checks.update(ALL)
        elif path.startswith(('tests/ui/', 'apps/harmony/entry/src/ohosTest/')):
            checks.add(UI)
            if name == 'Grid.ets':
                jobs.update(('latency', c) for c in ('N01', 'N02', 'N03'))
            elif path.startswith('tests/ui/test_') and name.endswith('.py'):
                continue
            else:
                jobs.update([('pages', '*'), ('latency', '*')])
                if name in ('Visual.ets', 'Monitoring.ets', 'visual.py', 'Adaptive.ets', 'List.test.ets', 'run.py', 'build.py'):
                    manual.add('review V01, V01Logs and V02 visual captures')
        elif path in ('apps/harmony/build.py', 'apps/harmony/sbom.py'):
            checks.update((SCRIPT, UI))
            manual.add('SDK build and package inspection')
        elif path.startswith('scripts/'):
            checks.add(SCRIPT)
            if path in ('scripts/ci.py', 'scripts/affected.py'):
                checks.update(ALL)
        elif path.startswith(('modules/profile-store/', 'tests/profile/')):
            checks.add(PROFILE)
            if not path.startswith('tests/'):
                checks.add(SESSION)
                jobs.update(('latency', case) for case in ('P01', 'P02', 'P03', 'P04', 'P05'))
        elif path.startswith(('tests/session/', 'tests/device-fixtures/')):
            checks.update((SESSION, NATIVE, DEVICE))
        elif path.startswith(('native/', 'apps/harmony/vpn/', 'apps/harmony/entry/src/main/cpp/',
                              'config/', 'spikes/')):
            checks.update(ALL)
            manual.add('native package and real-device VPN checks')
        elif path.startswith(('apps/harmony/', 'modules/contract/')):
            checks.update((SESSION, UI))
            if path.startswith('modules/contract/'):
                checks.update((NATIVE, DEVICE, PROFILE))
                manual.add('real-device network regression')
            if name in ('NodesTab.ets', 'NodeSortSheet.ets', 'GlobalExitSheet.ets', 'UiNodesController.ts'):
                jobs.update([('latency', case) for case in ('N01', 'N02', 'N03', 'N05')])
                jobs.add(('pages', 'N04'))
            elif name.startswith(('Profile', 'AddProfile', 'EditProfile', 'SwitchProfile')):
                checks.add(PROFILE)
                jobs.update(('latency', case) for case in ('P01', 'P02', 'P03', 'P04', 'P05'))
            elif name.startswith('HomeTab'):
                jobs.add(('pages', 'H03'))
                jobs.update(('latency', case) for case in ('H01', 'H02', 'P01', 'P02', 'P03', 'P04', 'P05'))
                manual.add('run V01 (latency) and V02 (pages) and review home visuals')
            elif name in ('PolicyExecution.ts', 'PolicyDecision.ts'):
                jobs.update(('latency', case) for case in ('N01', 'N02', 'N03', 'N05', 'P01', 'P02', 'P03', 'P04', 'P05', 'H01', 'H02'))
            elif name.startswith('PolicySwitch'):
                jobs.update([('latency', 'H01'), ('latency', 'H02')])
            else:
                jobs.update([('pages', '*'), ('latency', '*')])
        else:
            checks.update(ALL)
            manual.add('review SDK and device coverage for unknown paths')
    if not checks <= ALL:
        raise ValueError('Unknown CI checks: ' + str(checks - ALL))
    groups = {}
    for fixture, case in sorted(jobs):
        groups.setdefault(fixture, []).append(case)
    return dict(host=sorted(checks), ui={f: [] if '*' in c else c for f, c in groups.items()},
                manual=sorted(manual))


def plan(base):
    scope = change_scope.report(ROOT, base, 'HEAD')
    paths = sorted(set().union(*scope['paths'].values()))
    selected = select(paths)
    selected['why'] = {path: select([path]) for path in paths}
    selected['base'] = scope['resolved']['baseSha']
    return selected


def resolve_default_base(root=ROOT):
    """Pick origin/main when present, else local main."""
    for ref in ('origin/main', 'main'):
        res = subprocess.run(['git', 'rev-parse', '--verify', '--quiet', ref], cwd=root, capture_output=True)
        if res.returncode == 0:
            return ref
    raise RuntimeError('cannot resolve default base (neither origin/main nor main exists); pass --base <ref>')


def _first_existing(candidates):
    for candidate in candidates:
        if candidate is not None and Path(candidate).is_file():
            return str(candidate)
    return None


def discover_local_env(base_env, root=ROOT, which=shutil.which):
    """Return (env_copy, sources) without mutating base_env or overriding explicit PP_* entries."""
    env = dict(base_env)
    sources = {}
    path_env = env.get('PATH')

    def lookup(cmd):
        return which(cmd, path=path_env) if path_env is not None else which(cmd)

    tsc_path = root / 'scripts/lint/node_modules/typescript/lib/tsc.js'
    candidates = {
        'PP_NODE': lambda: lookup('node'),
        'PP_TSC': lambda: str(tsc_path) if tsc_path.is_file() else None,
        'PP_RUFF': lambda: _first_existing(
            (root / '.venv/bin/ruff', root / '.venv/Scripts/ruff.exe', lookup('ruff'))
        ),
        'PP_GO': lambda: lookup('go'),
    }
    for name, finder in candidates.items():
        if name in env:
            sources[name] = 'env'
            continue
        found = finder()
        if found:
            env[name] = str(found)
            sources[name] = 'auto'
        else:
            sources[name] = 'missing'
    return env, sources


def run_ark_lint(root=ROOT):
    """Run scripts/ark_lint.py and map its exit code to PASS / NOT RUN / FAIL."""
    try:
        result = subprocess.run([sys.executable, '-B', str(root / 'scripts/ark_lint.py')], cwd=root)
    except OSError as error:
        print(f'FAIL: DevEco ArkTS lint ({error})', file=sys.stderr)
        return 'FAIL'
    if result.returncode == 0:
        return 'PASS'
    if result.returncode == 2:
        return 'NOT RUN'
    return 'FAIL'


def host_key(host, committed=False, environ=None):
    """Compare saved files to HEAD, independent of staged state and subsequent local edits."""
    env = os.environ if environ is None else environ
    digest = hashlib.sha256()
    def add(value):
        digest.update(value.encode() + b'\0')

    add(platform.platform())
    add(sys.version)
    if any(n in host for n in (BRIDGE, TCP, TUN, NATIVE)):
        clang = ci.tool_path('clang++', path_env=env.get('PATH'))
        if not clang:
            return None
        add(subprocess.check_output([clang, '--version'], text=True))
    for name, _, tools in ci.CHECKS:
        if name not in host:
            continue
        add(name)
        for tool in tools:
            path = ci.tool_path(env.get(tool, ''), path_env=env.get('PATH'))
            if not path or not Path(path).is_file():
                return None
            add(ui_build.sha(Path(path)))
    if committed:
        listing = change_scope.git(ROOT, 'ls-tree', '-rz', 'HEAD')
        inputs = {os.fsdecode(row.split(b'\t', 1)[1]): row.split(b'\t', 1)[0].split()[2].decode()
                  for row in listing.split(b'\0') if row}
    else:
        names = change_scope.paths(ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '-z')
        inputs = dict.fromkeys(names)
    for name, oid in sorted(inputs.items()):
        if documentation(name):
            continue
        if not committed:
            path = ROOT / name
            if name == 'apps/harmony/build-profile.json5':
                oid = change_scope.git(ROOT, 'rev-parse', 'HEAD:' + name).decode().strip()
            elif path.is_symlink():
                return None
            elif not path.is_file():
                continue
            else:
                raw = path.read_bytes()
                oid = hashlib.sha1(b'blob %d\0' % len(raw) + raw).hexdigest()
        add(name)
        add(oid)
    return digest.hexdigest()


def usable_run(folder, fixture, cases, width):
    """Only accept a complete, ordinary workspace run for the requested coverage."""
    try:
        summary = json.loads((folder / 'summary.json').read_bytes())
        rows = json.loads((folder / 'results.json').read_bytes())
        wanted = [[1, c, ''] for c in ('Home', *(cases or ui_run.cases_for(fixture)), 'Home')]
        if (summary['finished'] is not True or summary['result'] != 'PASS' or summary['plan'] != wanted
                or summary['fixture'] != fixture or summary['width'] != width or summary['api'] != 26
                or summary['device'] not in ('phone', 'tablet') or summary['installed'] is not True
                or not summary['workspace'] or not summary['toolchainKnown'] or not ui_build.toolchain()
                or [[r['round'], r['case'], r['probe']] for r in rows] != wanted
                or any(r['result'] != 'PASS' or r['cleanup'] != 'PASS' for r in rows)):
            return False
        pair = ROOT / 'build/ui/packages' / fixture
        manifest = json.loads((pair / 'manifest.json').read_bytes())
        if (summary['packages'] != manifest['packages'] or summary['buildKey'] != manifest['key']
                or not ui_build.reusable(pair, manifest['key'], fixture)):
            return False
        ui_build.verify_request(pair, manifest)
        return summary['runner'] == {n: ui_build.sha(ROOT / 'tests/ui' / n)
                                     for n in ('run.py', 'preflight.py', 'visual.py')}
    except (ValueError, OSError, KeyError, TypeError, RuntimeError):
        return False


def execute(selection, args):
    root = ROOT / 'build/checks'
    root.mkdir(parents=True, exist_ok=True)
    path = root / (uuid.uuid4().hex + '.json')
    record = dict(plan=selection, base=selection['base'], width=getattr(args, 'width', None),
                  finished=False, host='NOT RUN', ui={}, result='NOT RUN', reused={})
    ui_run.save(path, record)
    print('Batch', path.relative_to(ROOT), flush=True)
    try:
        record['head'] = change_scope.git(ci.ROOT, 'rev-parse', 'HEAD').decode().strip()
        ui_run.save(path, record)
        code = run_checks(selection, args, record)
    except Exception as exc:
        record.update(error=type(exc).__name__, result='FAIL')
        print('FAIL', type(exc).__name__, str(exc) if isinstance(exc, (RuntimeError, ValueError)) else '')
        code = 1
    record['finished'] = True
    ui_run.save(path, record)
    print(record['result'], path.relative_to(ROOT))
    return code


def run_checks(selection, args, record):
    checks = [check for check in ci.CHECKS if check[0] in selection['host']]
    local = getattr(args, 'local', False)
    if local:
        env, sources = discover_local_env(os.environ, root=ROOT)
        print('Tools:', ', '.join(f'{name}={status}' for name, status in sources.items()), flush=True)
    else:
        env = os.environ
    key = host_key(selection['host'], environ=env) if len(checks) > 1 else None
    old = {}
    if args.reuse and env.get('PP_CI_STRICT', '0') == '0':
        old = json.loads(args.reuse.read_bytes())
        if (not isinstance(old, dict) or old.get('finished') is not True or old.get('result') not in ('PASS', 'NOT RUN')
                or not isinstance(old.get('ui'), dict) or not key
                or key != host_key(selection['host'], committed=True, environ=env) or old.get('key') != key):
            old = {}
    if old.get('host') == 'PASS':
        record['reused']['host'] = args.reuse.name
        print('Reusing verified host suites; rerunning repository rules and lint')
        checks = [check for check in checks if check[0] in (REPO, ci.TS_LINT, ci.PY_LINT)]
    failed = ci.main(checks=checks, environ=env)
    missing = any(not env.get(tool) for _, _, tools in checks for tool in tools)
    record.update(key=key, host='FAIL' if failed else 'NOT RUN' if missing else 'PASS')
    ark_status = None
    if local and ARK_LINT in selection['manual']:
        ark_status = 'NOT RUN' if failed else run_ark_lint(ROOT)
        print(f'{ark_status}: DevEco ArkTS lint', flush=True)
        record['arkLint'] = ark_status
        strict = env.get('PP_CI_STRICT', '0') == '1'
        if ark_status == 'FAIL' or (strict and ark_status == 'NOT RUN'):
            failed = 1
    remaining_manual = [item for item in selection['manual'] if not (local and item == ARK_LINT)]
    skipped = missing or (ark_status == 'NOT RUN') or bool(remaining_manual)
    for fixture, cases in selection['ui'].items():
        if failed:
            break
        width = args.width
        prior = old.get('ui', {}).get(fixture) if old.get('width') == args.width else None
        # Selecting a device explicitly always requests a fresh run on that device.
        if (not args.target and isinstance(prior, str) and prior.startswith('run-')
                and Path(prior).name == prior and usable_run(ui_run.RUNS / prior, fixture, cases, width)):
            record['reused'][fixture] = args.reuse.name
            print('Reusing verified UI run', prior)
            record['ui'][fixture] = prior
            continue
        if not args.target or (fixture == 'pages' and not width):
            print('NOT RUN', fixture, 'requires --target and pages requires --width')
            skipped = True
            continue
        request = argparse.Namespace(case=cases, target=args.target, width=width,
                                     hdc=ui_run.HDC, rounds=1, controls=False, run_name=None)
        try:
            request.pair = ui_build.build(None, fixture)
            code = ui_run.run(request)
        finally:
            record['ui'][fixture] = request.run_name
        if code not in (0, 1, 2):
            raise ValueError('Unexpected UI exit code')
        failed = code == 1
        skipped |= code == 2
    if key and key != host_key(selection['host'], environ=env):
        raise ValueError('Inputs changed during validation')
    record['result'] = 'FAIL' if failed else 'NOT RUN' if skipped else 'PASS'
    return 1 if failed else 2 if skipped else 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', default=None, help='verified branch or commit (default: origin/main or main)')
    parser.add_argument('--run', action='store_true')
    parser.add_argument('--local', action='store_true',
                        help='discover local host tools when PP_* is unset and run scripts/ark_lint.py when required (requires --run)')
    parser.add_argument('--target', help='one local emulator')
    parser.add_argument('--width', choices=['sm', 'md', 'lg'])
    parser.add_argument('--reuse', type=Path, help='explicit local checks receipt to compare after committing')
    args = parser.parse_args(argv)
    if args.base is not None and not args.base.strip():
        parser.error('--base must not be empty')
    if args.local and not args.run:
        parser.error('--local requires --run')
    base = args.base if args.base is not None else resolve_default_base(ROOT)
    selection = plan(base)
    print(json.dumps(selection, indent=2, ensure_ascii=False), flush=True)
    return execute(selection, args) if args.run else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (change_scope.ScopeError, ValueError, OSError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit('FAIL ' + str(error))
