"""Install a matched UI test pair on one explicitly selected local emulator."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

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


def run(args):
    manifest = json.loads((args.pair / 'manifest.json').read_text())
    paths = [args.pair / name for name in PACKAGES]
    if {p.name: sha(p) for p in paths} != manifest['packages']:
        raise ValueError('Mismatched artifacts')
    for path, module in zip(paths, ('entry', 'entry_test')):
        verify_hap(path, module)
    if not re.fullmatch(r'127\.0\.0\.1:\d+', args.target):
        raise ValueError('Only a local emulator may be selected')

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
    print(manifest['revision'][:8], out, flush=True)
    results = []

    def release():
        # aa can finish before UITest releases the accessibility connection.
        if 'successfully' not in hdc('shell', 'aa', 'force-stop', BUNDLE):
            raise RuntimeError('Cannot stop isolated test app')
        deadline = time.monotonic() + 10
        while hdc('shell', f'pidof uitest {BUNDLE} || echo idle').strip() != 'idle':
            if time.monotonic() >= deadline:
                raise RuntimeError('UITest did not release its session')
            time.sleep(0.2)

    def test(case, expected='passed', probe=''):
        cmd = ['shell', 'aa', 'test', '-b', BUNDLE, '-m', 'entry_test', '-s', 'unittest',
               'OpenHarmonyTestRunner', '-s', 'class', 'ProxyPane#' + case, '-s', 'timeout', '30000', '-w', '45000']
        if probe:
            cmd.extend(['-s', 'probe', probe])
        start = time.monotonic()
        try:
            actual = classify(hdc(*cmd), case)
        finally:
            release()
        result = 'PASS' if actual == expected else 'FAIL'
        results.append(dict(case=case, probe=probe, actual=actual, expected=expected, result=result,
                            seconds=round(time.monotonic() - start, 2)))
        (out / 'results.json').write_text(json.dumps(results, indent=2) + '\n')
        print(result, case, probe or 'normal', actual, flush=True)
        return actual

    if test('Home') != 'passed':
        return 1
    if args.controls:
        for case, reason, probe in [('Home', 'missing', 'missing'), ('Absent', 'undiscovered', ''),
                                    ('Home', 'assertion', 'assert')]:
            if test(case, reason, probe) != reason:
                return 1
    actual = test('N01')
    if actual not in ('passed', 'stale'):
        return 1
    for step in range(4 if actual == 'passed' else 2):
        name = f'pp-grid-{step}.png'
        hdc('file', 'recv', f'/data/app/el2/100/base/{BUNDLE}/cache/{name}', out / name)
        if not (out / name).read_bytes().startswith(b'\x89PNG\r\n\x1a\n'):
            raise RuntimeError('Missing screenshot')
    clean = test('Home')
    return int(actual != 'passed' or clean != 'passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pair', type=Path)
    parser.add_argument('--target', required=True)
    parser.add_argument('--hdc', default=HDC)
    parser.add_argument('--controls', action='store_true', help='Also verify all three negative controls')
    try:
        sys.exit(run(parser.parse_args()))
    except (RuntimeError, ValueError) as exc:
        sys.exit('FAIL ' + str(exc))
    except (OSError, KeyError, IndexError, subprocess.SubprocessError) as exc:
        sys.exit('FAIL ' + type(exc).__name__)
