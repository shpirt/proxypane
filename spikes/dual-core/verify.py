"""Verify the staged signed probe, independent of device observations."""
import hashlib
import json
import sys
import zipfile

from stage import ROOT, HOST, pinned_inputs

sys.path.insert(0, str(ROOT / 'apps/harmony'))
import build


def verify():
    hap = HOST / 'entry/build/default/outputs/default/entry-default-signed.hap'
    inputs = {path.name: path for path in pinned_inputs()}
    with zipfile.ZipFile(hap) as package:
        app = json.loads(package.read('module.json'))['app']
        if app['bundleName'] != 'com.example.proxypane.vpnspike' or not app['debug']:
            raise ValueError('Not the isolated debug bundle')
        expected = set(inputs) | {'libnativeprobe.so', 'libc++_shared.so'}
        libs = sorted(name for name in package.namelist() if name.endswith('.so'))
        if libs != sorted('libs/arm64-v8a/' + name for name in expected):
            raise ValueError('Unexpected libraries')
        for name in sorted(expected):
            data = package.read('libs/arm64-v8a/' + name)
            soname, needed = build.elf_dynamic(data)
            if set(inputs).intersection(needed):
                raise ValueError(f'{name} links a core')
            if name in inputs:
                if soname != name or build.load_digest(data) != build.load_digest(inputs[name].read_bytes()):
                    raise ValueError(f'Wrong payload: {name}')
            elif build.sbom.MAGIC in data:
                raise ValueError('Unexpected Go runtime')
            print(name, soname, sorted(needed))
    print('PASS', hashlib.sha256(hap.read_bytes()).hexdigest())


if __name__ == '__main__':
    verify()
