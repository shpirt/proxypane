"""Install a matched UI test pair on one explicitly selected local emulator."""
from __future__ import annotations

import argparse
import fcntl
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

from visual import metrics, verdict
from build import BUNDLE, sha, verify_hap

HDC = '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc'
PACKAGES = ('entry-default-unsigned.hap', 'entry-ohosTest-unsigned.hap')
SUMMARY = r'OHOS_REPORT_RESULT: stream=Tests run: (\d+), Failure: (\d+), Error: (\d+), Pass: (\d+), Ignore: (\d+)'


def classify(output, case):
    """aa test returns zero even for failures and empty selections."""
    totals = re.findall(SUMMARY, output)
    if (len(totals) != 1 or 'TestFinished-ResultCode: 0\n' not in output
            or 'user test finished.' not in output):
        return 'incomplete'
    counts = tuple(map(int, totals[0]))
    if counts == (0, 0, 0, 0, 0) and 'OHOS_REPORT_SUM: 0\n' in output:
        return 'undiscovered'
    if (re.findall(r'OHOS_REPORT_STATUS: test=(.*)', output) != [case, case]
            or set(re.findall(r'OHOS_REPORT_STATUS: class=(.*)', output)) != {'ProxyPane'}
            or 'OHOS_REPORT_SUM: 1\n' not in output):
        return 'wrong selection'
    codes = re.findall(r'OHOS_REPORT_STATUS_CODE: (-?\d+)', output)
    if counts == (1, 0, 0, 1, 0) and codes == ['1', '0']:
        return 'passed'
    if counts == (1, 0, 1, 0, 0):
        if f'Error in {case}, Wrong window breakpoint\n' in output:
            return 'wrong window breakpoint'
        if f'Error in {case}, Missing tab nodes\n' in output:
            return 'nodes tab unavailable'
        if case == 'Home' and 'Error in Home, Missing home-import-local-btn\n' in output:
            return 'empty home unavailable'
        if case == 'N04' and 'Error in N04, Missing Beryl in node-1-0\n' in output:
            return 'visible group missing Beryl'
        if 'Error in N02, N02_STALE sorted=Beryl selected=Atlas\n' in output:
            return 'wrong sorted selection'
        if 'Error in N01, N01_STALE header=Beryl selected=Atlas\n' in output:
            return 'stale'
        if 'Error in Home, Missing missing-control\n' in output:
            return 'missing'
    if counts == (1, 1, 0, 0, 0) and 'Error in Home, expect false, actualValue is true' in output:
        return 'assertion'
    if 'RET_ERR_CONNECTION_EXIST' in output:
        return 'UITest connection busy'
    if 'execute timeout' in output:
        return 'case timeout'
    return 'unexpected failure'


def pixel_signature(path):
    # PNG encoders can emit different compressed bytes for identical frames.
    return subprocess.run(['magick', str(path), '-alpha', 'on', '-depth', '8',
                           '-format', '%wx%h:%#', 'info:'], capture_output=True,
                          check=True, timeout=10).stdout


def cases_for(fixture):
    if fixture == 'unclipped':
        return ('C01',)
    if fixture == 'medium':
        return ('C01', 'L02')
    if fixture == 'pages':
        return ('N04', 'S01', 'A01', 'A01Capacity', 'A02', 'C01', 'L01Empty', 'L01Long', 'L02')
    if fixture == 'none':
        return ('N01',)
    if fixture == 'latency':
        return ('N01', 'N02', 'P01', 'H01', 'H02', 'N03')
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


def run_locked(args):
    manifest = json.loads((args.pair / 'manifest.json').read_text())
    paths = [args.pair / name for name in PACKAGES]
    if {p.name: sha(p) for p in paths} != manifest['packages']:
        raise ValueError('Mismatched artifacts')
    for path, module in zip(paths, ('entry', 'entry_test')):
        verify_hap(path, module)
    fixture = manifest.get('fixture', 'none')
    cases = cases_for(fixture)
    if getattr(args, 'case', None):
        allowed = (*cases, 'V01') if fixture == 'latency' else cases
        if fixture == 'pages':
            allowed = (*cases, 'V01Logs', 'V02')
        if not set(args.case).issubset(allowed):
            raise ValueError('Case outside fixture')
        cases = args.case
    width = getattr(args, 'width', None)
    if fixture == 'medium' and width != 'md':
        raise ValueError('Medium layout requires --width md')
    if fixture == 'unclipped' and width not in ('md', 'lg'):
        raise ValueError('Unclipped control needs a dual-column window')
    if fixture == 'pages' and not width:
        raise ValueError('Select the expected window breakpoint with --width')
    if width and fixture not in ('pages', 'unclipped', 'medium'):
        raise ValueError('Width checks need the pages fixture')
    if args.rounds < 1 or args.rounds > 5:
        raise ValueError('Expected 1 to 5 rounds')
    if not re.fullmatch(r'127\.0\.0\.1:\d+', args.target):
        raise ValueError('Only a local emulator may be selected')
    if not shutil.which(args.hdc) or (set(cases) & {'C01', 'V01'} and not shutil.which('magick')):
        print('NOT RUN missing HDC or required image tool')
        return 2
    targets = subprocess.run([args.hdc, 'list', 'targets'], capture_output=True, text=True,
                             timeout=15, check=True).stdout.splitlines()
    if args.target not in targets:
        print('NOT RUN selected emulator unavailable')
        return 2

    def hdc(*params):
        cmd = [args.hdc, '-t', args.target, *map(str, params)]
        return subprocess.run(cmd, capture_output=True, text=True, timeout=90, check=True).stdout

    def param(name):
        return hdc('shell', 'param', 'get', name).strip()

    def installed():
        raw = hdc('shell', 'bm', 'dump', '-n', BUNDLE)
        info = json.loads(raw.split('\n', 1)[1])
        if ('"debug": true' not in raw or '"appProvisionType": "debug"' not in raw
                or '"moduleName": "entry_test"' not in raw or info['appId'] != BUNDLE + '_'):
            raise ValueError('Unexpected installation')
        return info['updateTime']

    kind = param('const.product.devicetype')
    if (param('const.product.model') != 'emulator' or kind not in ('tablet', 'phone')
            or param('const.ohos.apiversion') != '26'):
        raise ValueError('Expected API 26 phone/tablet emulator')
    before = installed() if BUNDLE in hdc('shell', 'bm', 'dump', '-a').split() else None
    if hdc('install', '-r', *paths).count('install bundle successfully') != 2 or installed() == before:
        raise RuntimeError('Installation not confirmed')

    out = Path(tempfile.mkdtemp(prefix=kind + '-', dir=args.pair))
    print(kind, out.name, flush=True)
    results = []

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

    def capture(name):
        dest = out / f'{iteration}-{name}'
        hdc('file', 'recv', f'/data/app/el2/100/base/{BUNDLE}/cache/{name}', dest)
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
        start = time.monotonic()
        actual = 'test execution or session release failed'
        try:
            try:
                # Device output may contain local paths, credentials or config text.
                outcome = classify(hdc(*cmd), case)
            finally:
                release()
            if fixture == 'stale' and case == 'N02' and outcome == 'passed':
                outcome = 'injected stale selection escaped detection'
            if case == 'N01' and outcome in ('passed', 'stale'):
                actual = 'screenshot collection failed'
                for step in range(4 if outcome == 'passed' else 2):
                    capture(f'pp-grid-{step}.png')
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
            result = 'PASS' if actual == expected else 'FAIL'
            if actual in ('insufficient sampling', 'unstable baseline', 'ambiguous transition'):
                result = 'NOT RUN'
            results.append(dict(round=iteration, width=width, case=case, probe=probe, actual=actual, expected=expected, result=result,
                                seconds=round(time.monotonic() - start, 2)))
            if case in ('V02', 'V01Logs'):
                # Capturing a sequence is not a visual verdict on its contents.
                results[-1]['visualReview'] = 'NOT RUN'
            (out / 'results.json').write_text(json.dumps(results, indent=2) + '\n')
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
            actual = test(case)
            if actual != 'passed':
                if actual in ('stale', 'wrong sorted selection'):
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
    parser.add_argument('--controls', action='store_true', help='Also verify all three negative controls')
    try:
        sys.exit(run(parser.parse_args()))
    except (RuntimeError, ValueError) as exc:
        sys.exit('FAIL ' + str(exc))
    except (OSError, KeyError, IndexError, subprocess.SubprocessError) as exc:
        sys.exit('FAIL ' + type(exc).__name__)
