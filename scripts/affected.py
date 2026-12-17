"""Preview checks for a verified base. Execution and device selection are explicit."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import sys
import subprocess
import tempfile

import change_scope
import ci

ROOT = ci.ROOT
sys.path.insert(0, str(ROOT / 'tests/ui'))
import build as ui_build  # noqa: E402
import run as ui_run  # noqa: E402

REPO, SCRIPT, UI, BRIDGE, TCP, TUN, SESSION, PROFILE, NATIVE, OWNER, DEVICE = [c[0] for c in ci.CHECKS]
ALL = {c[0] for c in ci.CHECKS}


def select(paths):
    checks, jobs, manual = {REPO}, set(), set()
    for path in paths:
        name = Path(path).name
        if path.startswith('docs/') and path.endswith('.md') or path in ('README.md', 'AGENTS.md'):
            continue
        if path.startswith(('tests/ui/', 'apps/harmony/entry/src/ohosTest/')):
            checks.add(UI)
            jobs.add(('pages', 'N04'))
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
                jobs.add(('latency', 'P01'))
        elif path.startswith(('tests/session/', 'tests/device-fixtures/')):
            checks.update((SESSION, NATIVE, DEVICE))
        elif path.startswith(('native/', 'apps/harmony/vpn/', 'apps/harmony/entry/src/main/cpp/',
                              'config/', 'spikes/')):
            checks.update(ALL)
            manual.add('native package and real-device VPN checks')
        elif path.startswith(('apps/harmony/', 'modules/contract/')):
            checks.update((SESSION, UI))
            if name in ('NodesTab.ets', 'NodeSortSheet.ets', 'UiNodesController.ts'):
                jobs.update([('latency', case) for case in ('N01', 'N02', 'N03')])
                jobs.add(('pages', 'N04'))
            elif name.startswith(('Profile', 'AddProfile', 'EditProfile')):
                checks.add(PROFILE)
                jobs.add(('latency', 'P01'))
            elif name.startswith(('HomeTab', 'PolicySwitch')):
                jobs.update([('latency', 'H01'), ('latency', 'H02')])
            else:
                jobs.update([('pages', '*'), ('latency', '*')])
                if path.startswith('modules/contract/'):
                    checks.update((NATIVE, DEVICE, PROFILE))
                    manual.add('real-device network regression')
        else:
            checks.update(ALL)
            manual.add('review SDK and device coverage for unknown paths')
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


def host_key(host, committed=False):
    """Compare saved files to HEAD, independent of staged state and subsequent local edits."""
    digest = hashlib.sha256()
    def add(value):
        digest.update(value.encode() + b'\0')

    add(platform.platform())
    add(sys.version)
    if any(n in host for n in (BRIDGE, TCP, TUN, NATIVE)):
        clang = ci.tool_path('clang++')
        if not clang:
            return None
        add(subprocess.check_output([clang, '--version'], text=True))
    for name, _, tools in ci.CHECKS:
        if name not in host:
            continue
        add(name)
        for tool in tools:
            path = ci.tool_path(os.environ.get(tool, ''))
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
        if name.startswith('docs/') and name.endswith('.md') or name in ('README.md', 'AGENTS.md'):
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
    checks = [check for check in ci.CHECKS if check[0] in selection['host']]
    key = host_key(selection['host']) if len(checks) > 1 else None
    old = {}
    if args.reuse and os.getenv('PP_CI_STRICT', '0') == '0':
        old = json.loads(args.reuse.read_bytes())
        if (not isinstance(old, dict) or not isinstance(old.get('ui'), dict) or not key
                or key != host_key(selection['host'], committed=True) or old.get('key') != key):
            old = {}
    if old.get('host') == 'PASS':
        print('Reusing verified host suites; checking repository rules again')
        checks = [check for check in checks if check[0] == REPO]
    failed = ci.main(checks=checks)
    missing = any(not os.environ.get(tool) for _, _, tools in checks for tool in tools)
    record = dict(key=key, host='FAIL' if failed else 'NOT RUN' if missing else 'PASS',
                  ui={}, manual=selection['manual'], base=selection['base'])
    skipped = missing or bool(selection['manual'])
    for fixture, cases in selection['ui'].items():
        if failed:
            break
        width = args.width if fixture == 'pages' else None
        prior = old.get('ui', {}).get(fixture)
        # Selecting a device explicitly always requests a fresh run on that device.
        if (not args.target and isinstance(prior, str) and prior.startswith('run-')
                and Path(prior).name == prior and usable_run(ui_run.RUNS / prior, fixture, cases, width)):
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
        except (RuntimeError, ValueError, OSError, KeyError, IndexError, subprocess.SubprocessError) as exc:
            record['error'] = type(exc).__name__
            print('FAIL', fixture, str(exc) if isinstance(exc, (RuntimeError, ValueError)) else type(exc).__name__)
            code = 1
        record['ui'][fixture] = request.run_name
        failed = code == 1
        skipped |= code == 2
    if key and key != host_key(selection['host']):
        raise ValueError('Inputs changed during validation')
    root = ROOT / 'build/checks'
    root.mkdir(parents=True, exist_ok=True)
    record['result'] = 'FAIL' if failed else 'NOT RUN' if skipped else 'PASS'
    with tempfile.NamedTemporaryFile(dir=root, suffix='.json', mode='w', delete=False) as file:
        json.dump(record, file, indent=2)
        print(record['result'], Path(file.name).relative_to(ROOT))
    return 1 if failed else 2 if skipped else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True, help='verified branch or commit')
    parser.add_argument('--run', action='store_true')
    parser.add_argument('--target', help='one local emulator')
    parser.add_argument('--width', choices=['sm', 'md', 'lg'])
    parser.add_argument('--reuse', type=Path, help='explicit local checks receipt to compare after committing')
    args = parser.parse_args()
    selection = plan(args.base)
    print(json.dumps(selection, indent=2, ensure_ascii=False), flush=True)
    return execute(selection, args) if args.run else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (change_scope.ScopeError, ValueError, OSError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit('FAIL ' + str(error))
