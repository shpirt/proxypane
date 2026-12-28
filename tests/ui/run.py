"""Install a matched UI test pair on one explicitly selected local emulator."""
from __future__ import annotations

import argparse
import fcntl
import json
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

from preflight import installed, preflight
from visual import metrics, verdict
from build import BUNDLE, sha, verify_hap, verify_request

HDC = '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc'
RUNS = Path(__file__).resolve().parents[2] / 'build/ui/runs'
PACKAGES = ('entry-default-unsigned.hap', 'entry-ohosTest-unsigned.hap')
FEEDBACK_CAPTURES = {
    'H03': ('home-starting', 'home-mismatch', 'home-confirming', 'home-stopping'),
    'N05': ('nodes-unselected', 'nodes-read-error', 'nodes-refresh-error'),
    'P01': ('add-url-error',),
    'P02': ('edit-url-error',),
    'P04': ('catalog-empty', 'catalog-toast', 'catalog-retained', 'catalog-recovered', 'catalog-empty-dark'),
    'S01': ('notify-read-error', 'notify-enabled', 'probe-url-error'),
    'A01': ('bundle-empty',),
    'A01Capacity': ('bundle-error',),
    'A02': ('bundle-two-rows', 'bundle-correction', 'bundle-reason'),
    'C01': ('connections-read-error', 'connections-refresh-error', 'connections-delay-text', 'connections-keyboard'),
    'L02': ('process-read-error', 'process-refresh-error', 'logs-empty-search'),
    'L03': ('logs-read-error', 'logs-partial', 'logs-partial-filter', 'logs-partial-search',
            'logs-refresh-error', 'logs-keyboard'),
}
SUMMARY = r'OHOS_REPORT_RESULT: stream=Tests run: (\d+), Failure: (\d+), Error: (\d+), Pass: (\d+), Ignore: (\d+)'


def classify(output, case):
    """aa test returns zero even for failures and empty selections."""
    lines = output.splitlines()

    def fields(prefix):
        return [line[len(prefix):].strip() for line in lines if line.startswith(prefix)]

    totals = [line for line in lines if line.startswith('OHOS_REPORT_RESULT: stream=Tests run:')]
    match = re.fullmatch(SUMMARY, totals[0]) if len(totals) == 1 else None
    if (not match or fields('TestFinished-ResultCode:') != ['0']
            or lines.count('user test finished.') != 1 or lines[-1].strip() != 'user test finished.'):
        return 'incomplete'
    counts = tuple(map(int, match.groups()))
    # API 26 reports -1 for assertion failures but 0 for thrown errors.
    if fields('OHOS_REPORT_CODE:') != (['-1'] if counts[1] else ['0']):
        return 'incomplete'
    sums = fields('OHOS_REPORT_SUM:')
    classes = fields('OHOS_REPORT_STATUS: class=')
    events = [line for line in lines if line.startswith(('OHOS_REPORT_STATUS: test=', 'OHOS_REPORT_STATUS_CODE:'))]
    if counts == (0, 0, 0, 0, 0):
        if (sums == ['0'] and classes == ['ProxyPane'] * 2 and not events
                and not fields('OHOS_REPORT_STATUS: stream=') and not fields('OHOS_REPORT_STATUS: id=')
                and not fields('OHOS_REPORT_STATUS: current=') and not fields('OHOS_REPORT_STATUS: numtests=')):
            return 'undiscovered'
        return 'wrong selection'
    if sums != ['1'] or classes != ['ProxyPane'] * 4 or fields('OHOS_REPORT_STATUS: id=') != ['JS', 'JS']:
        return 'wrong selection'
    if fields('OHOS_REPORT_STATUS: current=') != ['1', '1'] or fields('OHOS_REPORT_STATUS: numtests=') != ['1', '1']:
        return 'wrong selection'
    end = {(1, 0, 0, 1, 0): '0', (1, 0, 1, 0, 0): '-1', (1, 1, 0, 0, 0): '-2'}.get(counts)
    event = 'OHOS_REPORT_STATUS: test=' + case
    if end is None or events != [event, 'OHOS_REPORT_STATUS_CODE: 1', event, 'OHOS_REPORT_STATUS_CODE: ' + end]:
        return 'wrong selection'
    errors = fields('OHOS_REPORT_STATUS: stream=Error in ')
    if end == '0':
        return 'incomplete' if errors else 'passed'
    prefix = case + ', '
    if len(errors) != 1 or not errors[0].startswith(prefix):
        return 'unexpected failure'
    message = errors[0][len(prefix):]
    if end == '-2':
        if case == 'Home' and message == 'expect false, actualValue is true':
            return 'assertion'
        return 'unexpected failure'
    known = {
        'Wrong window breakpoint': 'wrong window breakpoint',
        'Missing tab nodes': 'nodes tab unavailable',
        'Missing home-import-local-btn': 'empty home unavailable',
        'Entry destruction timed out': 'entry destruction timed out',
    }
    if message in known:
        return known[message]
    warning_steps = ('BUNDLE_WARNING_LAYOUT', 'BUNDLE_WARNING_REASON', 'BUNDLE_WARNING_DISMISS')
    steps = {
        'N04': ('N04_EXPAND_MISSING_BERYL', 'N04_SEARCH_MISSING_BERYL'),
        'N01': ('N01_LAYOUT_UNAVAILABLE', 'N01_WIDTH_UNAVAILABLE', 'N01_GRID_REGRESSION'),
        'A01': ('A01_STALE_MODE', 'A01_BYPASS_WRITE', 'BUNDLE_SHEET_INSET'),
        'A01Capacity': warning_steps,
        'A02': (*warning_steps, 'BUNDLE_SHEET_INSET', 'A02_NO_FOCUS', 'A02_ACTION_COVERED', 'A02_INPUT_FAILED', 'A02_CARET_COVERED',
                'A02_UNSTABLE', 'A02_TEXT_INSET', 'A02_SINGLE_ROW_SIZE', 'A02_TWO_ROW_SIZE', 'A02_CONTINUE_ROW',
                'A02_NEW_ROW', 'A02_EMPTY_SUBMIT', 'A02_EARLY_VALIDATION', 'A02_DOT_CARET', 'A02_INVALID_FOCUS',
                'A02_CORRECTION_COVERED', 'A02_PARTIAL_SAVE',
                'A02_WRONG_REMOVAL', 'A02_ACTION_MOVED', 'A02_WRONG_BATCH')
    }
    if message in steps.get(case, ()):
        return message
    if case == 'N02' and message == 'N02_STALE sorted=Beryl selected=Atlas':
        return 'wrong sorted selection'
    if case == 'N01' and message == 'N01_STALE header=Beryl selected=Atlas':
        return 'stale'
    if case == 'Home' and message == 'Missing missing-control':
        return 'missing'
    if 'RET_ERR_CONNECTION_EXIST' in output:
        return 'UITest connection busy'
    if 'execute timeout' in output:
        return 'case timeout'
    return 'unexpected failure'


def scenario_result(output, case):
    """Keep the first assertion separate from fixture restoration on the device."""
    prefix = 'OHOS_REPORT_STATUS: stream=Error in ' + case + ', '
    messages = [line[len(prefix):] for line in output.splitlines() if line.startswith(prefix)]
    if len(messages) == 1:
        marker, sep, message = messages[0].partition('|')
        if sep and marker in ('FIXTURE_OK', 'FIXTURE_FAILED'):
            normalized = output.replace(prefix + messages[0], prefix + message, 1)
            outcome = classify(normalized, case)
            if outcome in ('incomplete', 'wrong selection', 'passed', 'undiscovered'):
                return 'invalid fixture receipt', 'FAIL'
            if marker == 'FIXTURE_FAILED' and message == 'SCENARIO_PASSED':
                return 'passed', 'FAIL'
            return outcome, 'PASS' if marker == 'FIXTURE_OK' else 'FAIL'
        if messages[0] in ('Preference cleanup failed', 'Cleanup failed'):
            return 'original assertion unavailable', 'FAIL'
    result = classify(output, case)
    return result, 'PASS' if result == 'passed' and case != 'Home' else 'NOT RUN'


def pixel_signature(path):
    # PNG encoders can emit different compressed bytes for identical frames.
    return subprocess.run(['magick', str(path), '-alpha', 'on', '-depth', '8',
                           '-format', '%wx%h:%#', 'info:'], capture_output=True,
                          check=True, timeout=10).stdout


def cases_for(fixture):
    if fixture == 'unclipped':
        return ('C01',)
    if fixture == 'medium':
        return ('C01', 'L02', 'L03')
    if fixture == 'pages':
        return ('N04', 'H03', 'S01', 'A01', 'A01Capacity', 'A02', 'C01', 'C02', 'L01Empty', 'L01Long', 'L02', 'L03')
    if fixture == 'none':
        return ('N01',)
    if fixture == 'latency':
        return ('N01', 'N02', 'P01', 'P02', 'P03', 'P04', 'P05', 'H01', 'H02', 'N03', 'N05')
    if fixture == 'stale':
        return ('N02',)
    raise ValueError('Unknown test fixture')


def run(args):
    # Both HAP pairs and diagnostic reruns share one emulator installation.
    # Keep the lock across preflight, installation, tests and final release.
    directory = Path(__file__).resolve().parents[2] / 'build'
    directory.mkdir(exist_ok=True)
    with (directory / '.ui-run.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError('Another emulator suite is running') from exc
        return run_locked(args)


def save(path, value):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value, indent=2) + '\n')
    tmp.replace(path)


def run_locked(args):
    manifest = json.loads((args.pair / 'manifest.json').read_text())
    paths = [args.pair / name for name in PACKAGES]
    if args.pair.is_symlink() or any(p.is_symlink() for p in [*paths, args.pair / 'manifest.json']):
        raise ValueError('Linked UI artifacts')
    if {p.name: sha(p) for p in paths} != manifest['packages']:
        raise ValueError('Mismatched artifacts')
    for path, module in zip(paths, ('entry', 'entry_test')):
        verify_hap(path, module)
    fixture = manifest.get('fixture', 'none')
    cases = cases_for(fixture)
    if getattr(args, 'case', None):
        if len(set(args.case)) != len(args.case):
            raise ValueError('Duplicate case, use --rounds')
        allowed = (*cases, 'V01') if fixture == 'latency' else cases
        if fixture == 'pages':
            allowed = (*cases, 'V01Logs', 'V02')
        if not set(args.case).issubset(allowed):
            raise ValueError('Case outside fixture')
        cases = args.case
    cleanup_probe = getattr(args, 'probe_cleanup', False)
    if cleanup_probe and (list(cases) != ['N04'] or args.controls):
        raise ValueError('Cleanup fault control requires only --case N04')
    width = getattr(args, 'width', None)
    if fixture == 'medium' and width != 'md':
        raise ValueError('Medium layout requires --width md')
    if fixture == 'unclipped' and width not in ('md', 'lg'):
        raise ValueError('Unclipped control needs a dual-column window')
    if fixture == 'pages' and not width:
        raise ValueError('Select the expected window breakpoint with --width')
    if width and fixture not in ('pages', 'latency', 'unclipped', 'medium'):
        raise ValueError('This fixture does not check window width')
    if args.rounds < 1 or args.rounds > 5:
        raise ValueError('Expected 1 to 5 rounds')
    if not re.fullmatch(r'127\.0\.0\.1:\d+', args.target):
        raise ValueError('Only a local emulator may be selected')
    verify_request(args.pair, manifest)
    if RUNS.resolve() != RUNS:
        raise ValueError('Linked run directory')
    RUNS.mkdir(parents=True, exist_ok=True, mode=0o700)
    out = Path(tempfile.mkdtemp(prefix='run-', dir=RUNS))
    args.run_name = out.name
    print('UI run', out.name, flush=True)
    plan = []
    for iteration in range(1, args.rounds + 1):
        plan.append([iteration, 'Home', ''])
        if args.controls and iteration == 1:
            plan.extend([[iteration, 'Home', 'missing'], [iteration, 'Absent', ''], [iteration, 'Home', 'assert']])
        plan.extend([iteration, case, 'cleanup' if cleanup_probe else ''] for case in cases)
        plan.append([iteration, 'Home', ''])
    record = dict(plan=plan, width=width, fixture=fixture, packages=manifest['packages'],
                  buildKey=manifest.get('key'), revision=manifest.get('revision'),
                  source=manifest.get('source'), workspace=manifest.get('workspace'),
                  toolchainKnown=manifest.get('toolchainKnown'), core=manifest.get('core'),
                  runner={n: sha(Path(__file__).with_name(n)) for n in ('run.py', 'preflight.py', 'visual.py')},
                  finished=False, result='NOT RUN')
    save(out / 'summary.json', record)
    results = []
    try:
        code = execute(args, cases, width, paths, fixture, cleanup_probe, out, record, results)
    except Exception as exc:
        record.update(result='FAIL', error=type(exc).__name__)
        save(out / 'summary.json', record)
        raise
    actual = [[row['round'], row['case'], row['probe']] for row in results]
    if code == 0 and actual == plan and all(row['result'] == 'PASS' for row in results):
        result = 'PASS'
    elif code == 2 or (results and results[-1]['result'] == 'NOT RUN'):
        result = 'NOT RUN'
    else:
        result = 'FAIL'
    if any(row.get('visualReview') == 'NOT RUN' for row in results):
        record.update(automation=result, visualReview='NOT RUN')
        if result == 'PASS':
            result = 'NOT RUN'
    record.update(finished=True, result=result)
    save(out / 'summary.json', record)
    return {'PASS': 0, 'FAIL': 1, 'NOT RUN': 2}[result]


def execute(args, cases, width, paths, fixture, cleanup_probe, out, record, results):
    if not shutil.which(args.hdc) or (set(cases) & {'C01', 'V01'} and not shutil.which('magick')):
        record['reason'] = 'missing HDC or image tool'
        print('NOT RUN missing HDC or required image tool')
        return 2
    targets = subprocess.run([args.hdc, 'list', 'targets'], capture_output=True, text=True,
                             timeout=15, check=True).stdout.splitlines()
    if args.target not in targets:
        record['reason'] = 'emulator unavailable'
        print('NOT RUN selected emulator unavailable')
        return 2

    def hdc(*params):
        cmd = [args.hdc, '-t', args.target, *map(str, params)]
        return subprocess.run(cmd, capture_output=True, text=True, timeout=90, check=True).stdout

    def param(name):
        return hdc('shell', 'param', 'get', name).strip()

    kind = param('const.product.devicetype')
    if (param('const.product.model') != 'emulator' or kind not in ('tablet', 'phone')
            or param('const.ohos.apiversion') != '26'):
        raise ValueError('Expected API 26 phone/tablet emulator')
    record.update(device=kind, api=26)
    before, reason = preflight(hdc)
    if reason:
        record['reason'] = reason
        print('NOT RUN', reason)
        return 2
    if hdc('install', '-r', *paths).count('install bundle successfully') != 2 or installed(hdc) == before:
        raise RuntimeError('Installation not confirmed')

    record.update(installed=True)
    save(out / 'summary.json', record)

    def release():
        # aa can finish before UITest releases the accessibility connection.
        reply = hdc('shell', 'aa', 'force-stop', BUNDLE).strip()
        if not re.fullmatch(r'force stop process successfully\.?', reply):
            raise RuntimeError('Cannot stop isolated test app')
        deadline = time.monotonic() + 10
        while hdc('shell', f'pidof uitest {BUNDLE} || echo idle').strip() != 'idle':
            if time.monotonic() >= deadline:
                raise RuntimeError('UITest did not release its session')
            time.sleep(0.2)

    def capture(name, prefix=''):
        dest = out / f'{iteration}-{name}'
        hdc('file', 'recv', f'/data/app/el2/100/base/{BUNDLE}/cache/{prefix}{name}', dest)
        if not dest.read_bytes().startswith(b'\x89PNG\r\n\x1a\n'):
            raise RuntimeError('Missing screenshot')
        return dest

    def test(case, expected='passed', probe=''):
        cmd = ['shell', 'aa', 'test', '-b', BUNDLE, '-m', 'entry_test', '-s', 'unittest',
               'OpenHarmonyTestRunner', '-s', 'class', 'ProxyPane#' + case, '-s', 'timeout', '60000', '-w', '75000']
        if width:
            cmd.extend(['-s', 'width', width])
        if probe:
            cmd.extend(['-s', 'probe', probe])
        token = secrets.token_hex(12)
        cmd.extend(['-s', 'evidence', token])
        device_cleanup = 'NOT RUN'
        host_release = 'NOT RUN'
        evidence = 'NOT RUN'
        outcome = 'execution failed'
        start = time.monotonic()
        actual = 'test execution or session release failed'
        try:
            try:
                # Device output may contain local paths, credentials or config text.
                outcome, device_cleanup = scenario_result(hdc(*cmd), case)
            finally:
                host_release = 'FAIL'
                try:
                    release()
                    host_release = 'PASS'
                finally:
                    if outcome not in ('passed', 'undiscovered') or 'FAIL' in (device_cleanup, host_release):
                        name = f'{iteration}-{case}-{probe or "normal"}-{token}.png'
                        dest = out / name
                        remote = f'/data/app/el2/100/base/{BUNDLE}/cache/failure-{token}.png'
                        evidence = 'FAIL'
                        try:
                            hdc('file', 'recv', remote, dest)
                            if dest.read_bytes().startswith(b'\x89PNG\r\n\x1a\n'):
                                evidence = name
                        except (OSError, subprocess.SubprocessError):
                            pass  # The separate evidence field records retrieval failure.
            if device_cleanup == 'FAIL':
                actual = 'device fixture cleanup failed'
                return actual
            if cleanup_probe and probe == 'cleanup':
                actual = 'cleanup fault control escaped detection'
                return actual
            if fixture == 'stale' and case == 'N02' and outcome == 'passed':
                outcome = 'injected stale selection escaped detection'
            if case == 'N01' and outcome in ('passed', 'stale'):
                actual = 'screenshot collection failed'
                for step in range(4 if outcome == 'passed' else 2):
                    capture(f'pp-grid-{step}.png')
            if case in FEEDBACK_CAPTURES and outcome == 'passed':
                actual = 'missing feedback evidence'
                for stage in FEEDBACK_CAPTURES[case]:
                    capture(f'{stage}.png', token + '-')
            if case == 'P03' and outcome == 'passed':
                actual = 'missing profile evidence'
                for phase in ('normal', 'switching', 'reconnecting', 'pending', 'restored', 'failed', 'before', 'during', 'after'):
                    capture(f'profile-{phase}.png')
            if case == 'P04' and outcome == 'passed':
                actual = 'missing subscription evidence'
                for phase in ('subscriptions', 'large-dark', 'large-dark-selected', 'selected',
                              'url-switching', 'url-failed'):
                    capture(f'profile-{phase}.png')
            if case == 'V02' and outcome == 'passed':
                actual = 'missing layout evidence'
                for language in ('zh-Hans', 'zh-Hant', 'en'):
                    for stage in ('home', 'routing', 'sheet'):
                        capture(f'{language}-{stage}.png')
                capture('en-rotated.png')
                if width == 'sm':
                    capture('en-cards.png')
            if case == 'V01Logs' and outcome == 'passed':
                actual = 'missing motion evidence'
                trace = out / f'{iteration}-motion.json'
                hdc('file', 'recv', f'/data/app/el2/100/base/{BUNDLE}/cache/motion.json', trace)
                times = json.loads(trace.read_bytes())
                count = 14 if width == 'sm' else 26
                if len(times) != count or any(b <= a for a, b in zip(times, times[1:])):
                    outcome = 'insufficient sampling'
                for index in range(min(len(times), count)):
                    capture(f'motion-{index}.png')
            if case == 'V01' and outcome == 'passed':
                actual = 'visual trace collection failed'
                trace = out / f'{iteration}-visual.json'
                hdc('file', 'recv', f'/data/app/el2/100/base/{BUNDLE}/cache/visual.json', trace)
                frames = [capture(f'visual-{index}.png') for index in range(12)]
                report = metrics(trace, frames)
                outcome = verdict(report)
                report['outcome'] = outcome
                (out / f'{iteration}-metrics.json').write_text(json.dumps(report, indent=2) + '\n')
                if outcome == 'passed':
                    for frame in frames:
                        frame.unlink()
            if case == 'C01' and outcome == 'passed':
                actual = 'missing left lane evidence'
                captures = [pixel_signature(capture(f'left-{phase}.png')) for phase in ('before', 'after')]
                if not all(captures):
                    raise RuntimeError('Unable to decode screenshots')
                if captures[0] != captures[1]:
                    outcome = 'adjacent card changed during swipe'
                elif fixture == 'unclipped':
                    outcome = 'unclipped control escaped detection'
            actual = outcome
        finally:
            cleanup = host_release if case in ('Home', 'Absent') else device_cleanup
            if 'FAIL' in (host_release, device_cleanup):
                cleanup = 'FAIL'
            result = 'PASS' if actual == expected and cleanup == 'PASS' else 'FAIL'
            if actual in ('N01_LAYOUT_UNAVAILABLE', 'N01_WIDTH_UNAVAILABLE', 'insufficient sampling',
                          'unstable baseline', 'ambiguous transition'):
                result = 'NOT RUN'
            results.append(dict(round=iteration, width=width, case=case, probe=probe, scenario=outcome,
                                deviceCleanup=device_cleanup, hostRelease=host_release,
                                cleanup=cleanup, failureCapture=evidence, actual=actual, expected=expected, result=result,
                                seconds=round(time.monotonic() - start, 2)))
            if case in ('V02', 'V01Logs'):
                # Capturing a sequence is not a visual verdict on its contents.
                results[-1]['visualReview'] = 'NOT RUN'
            save(out / 'results.json', results)
            print(kind, iteration, result, case, probe or 'normal', actual, flush=True)
        return actual

    for iteration in range(1, args.rounds + 1):
        if test('Home') != 'passed':
            return 1
        if args.controls and iteration == 1:
            for case, reason, probe in [('Home', 'missing', 'missing'), ('Absent', 'undiscovered', ''),
                                        ('Home', 'assertion', 'assert')]:
                if test(case, reason, probe) != reason:
                    return 1
        for case in cases:
            actual = test(case, probe='cleanup' if cleanup_probe else '')
            if actual != 'passed':
                if actual in ('stale', 'wrong sorted selection') and results[-1]['cleanup'] == 'PASS':
                    test('Home')
                return 1
        if test('Home') != 'passed':
            return 1
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pair', type=Path)
    parser.add_argument('--target', required=True)
    parser.add_argument('--hdc', default=HDC)
    parser.add_argument('--rounds', type=int, default=1)
    parser.add_argument('--width', choices=('sm', 'md', 'lg'))
    parser.add_argument('--case', action='append', help='Run only these cases, retaining Home guards')
    parser.add_argument('--probe-cleanup', action='store_true', help='N04 only: simulate a failed fixture readback')
    parser.add_argument('--controls', action='store_true', help='Also verify all three negative controls')
    try:
        sys.exit(run(parser.parse_args()))
    except (RuntimeError, ValueError) as exc:
        sys.exit('FAIL ' + str(exc))
    except (OSError, KeyError, IndexError, subprocess.SubprocessError) as exc:
        sys.exit('FAIL ' + type(exc).__name__)
