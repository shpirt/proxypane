"""Stage or verify a dedicated permission-free E probe in a fresh template."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
WORK = ROOT / 'build/tmp/m4e'
HOST = WORK / 'app'
LIB = WORK / 'libppvalidate.so'
BUNDLE = 'com.example.proxypane.vpnspike'


def stage():
    if HOST.resolve() != HOST or BUNDLE not in (HOST / 'AppScope/app.json5').read_text():
        raise ValueError('Expected isolated probe template')
    src = HOST / 'entry/src/main'
    manifest = src / 'module.json5'
    data = json.loads(manifest.read_text())
    for key in ('extensionAbilities', 'requestPermissions'):
        data['module'].pop(key, None)
    manifest.write_text(json.dumps(data, indent=2))
    dst = HOST / 'entry/libs/arm64-v8a'
    dst.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(LIB, dst / LIB.name)
    for path in ('ets/entryability/EntryAbility.ets', 'cpp/CMakeLists.txt'):
        shutil.copyfile(HERE.parent / Path(path).name, src / path)
    shutil.copyfile(HERE / 'Index.ets', src / 'ets/pages/Index.ets')
    shutil.copyfile(HERE / 'napi_init.cpp', src / 'cpp/napi_init.cpp')
    (src / 'cpp/types/libnativeprobe/Index.d.ts').write_text('export const run: (dir: string) => string;\n')


def verify():
    sys.path.insert(0, str(ROOT / 'apps/harmony'))
    import build
    hap = HOST / 'entry/build/default/outputs/default/entry-default-signed.hap'
    with zipfile.ZipFile(hap) as z:
        data = json.loads(z.read('module.json'))
        if data['app']['bundleName'] != BUNDLE or not data['app']['debug']:
            raise ValueError('Wrong package')
        if any(data['module'].get(key) for key in ('extensionAbilities', 'requestPermissions')):
            raise ValueError('Unexpected extension or permissions')
        libs = sorted(p for p in z.namelist() if p.endswith('.so'))
        if libs != sorted('libs/arm64-v8a/' + name for name in (LIB.name, 'libnativeprobe.so', 'libc++_shared.so')):
            raise ValueError('Unexpected libraries')
        for path in libs:
            elf = z.read(path)
            soname, needed = build.elf_dynamic(elf)
            if LIB.name in needed or soname != Path(path).name:
                raise ValueError('Unexpected dependency or SONAME')
            if soname == LIB.name and build.load_digest(elf) != build.load_digest(LIB.read_bytes()):
                raise ValueError('Mismatched payload')
    print('PASS', hashlib.sha256(hap.read_bytes()).hexdigest())


if __name__ == '__main__':
    {'stage': stage, 'verify': verify}[sys.argv[1]]()
