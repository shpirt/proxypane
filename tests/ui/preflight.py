"""Fail closed before touching an API 26 emulator installation."""
import json
from pathlib import Path
import re
import secrets
import tempfile

from build import BUNDLE


def installed(hdc):
    header, _, raw = hdc('shell', 'bm', 'dump', '-n', BUNDLE).partition('\n')
    info = json.loads(raw)
    app = info['applicationInfo']
    if (header.strip() != BUNDLE + ':' or app['debug'] is not True or app['appProvisionType'] != 'debug'
            or info['appId'] != BUNDLE + '_' or not isinstance(info['updateTime'], int)
            or sorted(m['moduleName'] for m in info['hapModuleInfos']) != ['entry', 'entry_test']):
        raise ValueError('Unexpected installation')
    return info['updateTime']


def desktop(hdc):
    remote = '/data/local/tmp/pp-preflight-' + secrets.token_hex(12) + '.json'
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp) / 'window.json'
        try:
            if 'DumpLayout saved to:' not in hdc('shell', 'uitest', 'dumpLayout', '-p', remote):
                return False
            hdc('file', 'recv', remote, dest)
            stack = [json.loads(dest.read_bytes())]
        finally:
            if hdc('shell', f'rm -f {remote} && test ! -e {remote} && echo removed').strip() != 'removed':
                raise RuntimeError('Cannot remove preflight layout')
    home = False
    scene = False
    while stack:
        node = stack.pop()
        stack.extend(node.get('children', []))
        attrs = node['attributes']
        key = attrs.get('id', '')
        if (attrs.get('bundleName') not in ('', None, 'com.ohos.sceneboard')
                or 'lockscreen' in key.lower() or 'screenlock' in key.lower()):
            return False
        scene |= attrs.get('bundleName') == 'com.ohos.sceneboard'
        if key == 'GridSwiper_Stack_Swiper':
            home = True
    return scene and home


def idle(hdc):
    processes = hdc('shell', 'ps -A -o NAME').splitlines()
    return (len(processes) > 1 and processes[0].strip() == 'NAME'
            and any(p.strip() == 'init' for p in processes)
            and not any('uitest' in p.lower() or 'testserver' in p.lower() for p in processes))


def preflight(hdc):
    listing = hdc('shell', 'bm', 'dump', '-a').strip().splitlines()
    if len(listing) < 2 or listing[0] != 'ID: 100:' or any(
            not re.fullmatch(r'\s+[\w.-]+', line) for line in listing[1:]):
        raise ValueError('Invalid bundle list')
    packages = {line.strip() for line in listing[1:]}
    if 'com.ohos.sceneboard' not in packages:
        raise ValueError('Incomplete bundle list')
    before = installed(hdc) if BUNDLE in packages else None
    if not idle(hdc):
        return before, 'test session busy or unknown'
    if not desktop(hdc):
        return before, 'unlocked launcher required'
    # This dedicated emulator has only the standard virtual interfaces.
    lines = hdc('shell', 'ifconfig', '-a').splitlines()
    interfaces = {line.split()[0] for line in lines if line and not line[0].isspace()}
    if 'lo' not in interfaces or interfaces - {'lo', 'eth0', 'wifi_eth', 'sit0', 'wlan0'}:
        return before, 'VPN or unknown network state'
    if not idle(hdc):
        return before, 'test session busy or unknown'
    return before, None
