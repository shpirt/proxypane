"""Overlay only a disposable copy exported from spikes/harmony-vpn."""
import hashlib
import json
from pathlib import Path
import shutil

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WORK = ROOT / 'build/tmp/m4a'
HOST = WORK / 'host'


def pinned_inputs():
    registry = json.loads((ROOT / 'config/cores.json').read_bytes())
    box = next(row['build'] for row in registry['cores'] if row['id'] == 'sing-box')
    lib = ROOT / 'apps/harmony/.core-inputs' / box['library']
    if hashlib.sha256(lib.read_bytes()).hexdigest() != box['artifactSha256']:
        raise ValueError('Unexpected sing-box input')
    candidate = WORK / 'libppmihomo.so'
    if not candidate.exists():
        candidate = ROOT / 'build/cache/m4-001/libppmihomo.so'
    if hashlib.sha256(candidate.read_bytes()).hexdigest() != '9d0a86cbf1990e8ac7ead2e441be1ee4b2342d0d182d1923a0db96a983e7d2e9':
        raise ValueError('Unexpected mihomo probe build; review the changed inputs before retesting')
    return lib, candidate


def stage():
    lib, candidate = pinned_inputs()
    if HOST.resolve() != HOST or 'com.example.proxypane.vpnspike' not in (HOST / 'AppScope/app.json5').read_text():
        raise ValueError('Expected isolated probe host')
    dst = HOST / 'entry/libs/arm64-v8a'
    dst.mkdir(parents=True, exist_ok=True)
    for path in (lib, candidate):
        shutil.copyfile(path, dst / path.name)
    src = HOST / 'entry/src/main'
    for sub in ('cpp/CMakeLists.txt', 'cpp/napi_init.cpp', 'ets/entryability/EntryAbility.ets',
                'ets/pages/Index.ets', 'ets/vpn/ProbeVpnAbility.ets'):
        shutil.copyfile(HERE / Path(sub).name, src / sub)
    (src / 'cpp/types/libnativeprobe/Index.d.ts').write_text('export const run: (scenario: number) => boolean;\n')


if __name__ == '__main__':
    stage()
