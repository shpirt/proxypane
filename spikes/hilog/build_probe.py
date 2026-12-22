"""Build the isolated API 26 HiLog experiment. Never install or change device settings."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / 'apps/harmony'))
import build

BUNDLE = 'com.example.proxypane.qacheck'


def replace(path, anchor, replacement):
    text = path.read_text()
    if text.count(anchor) != 1:
        raise ValueError(f'Unexpected probe template: {path.name}')
    path.write_text(text.replace(anchor, replacement))


def inject(root):
    app = root / 'apps/harmony'
    main = app / 'entry/src/main'
    replace(app / 'AppScope/app.json5', '"com.shpirt.proxypane"', f'"{BUNDLE}"')
    # The tester must find this app without hdc after leaving developer mode.
    for base in (app / 'AppScope/resources', main / 'resources'):
        for strings in base.glob('*/element/string.json'):
            replace(strings, '"value": "ProxyPane"', '"value": "PP Log Probe"')
    shutil.copyfile(HERE / 'Probe.ets', main / 'ets/pages/Index.ets')
    (main / 'ets/entryability/EntryAbility.ets').write_text("""import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/Index');
  }
}
""")
    bridge = root / 'native/bridge/napi_init.cpp'
    replace(bridge, '#include "napi/native_api.h"', '#include "napi/native_api.h"\n#include <hilog/log.h>')
    method = 'napi_value Init(napi_env env, napi_value exports)'
    replace(bridge, method, (HERE / 'probe.cpp.fixture').read_text() + '\n' + method)
    anchor = '    napi_property_descriptor properties[] = {'
    replace(bridge, anchor, anchor + '\n        {"logProbe", nullptr, LogProbe, nullptr, nullptr, nullptr, napi_default, nullptr},')
    with (main / 'cpp/types/libproxypane/Index.d.ts').open('a') as types:
        types.write('\nexport const logProbe: (code: string) => string;\n')
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core-artifacts', required=True, type=Path)
    parser.add_argument('--module-cache', default=ROOT / 'build/cache/go-mod', type=Path)
    parser.add_argument('--release-mode', action='store_true',
                        help='Use Release compilation with the same isolated debug signing profile')
    args = parser.parse_args()
    parent = ROOT / 'build/tmp/hilog'
    parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        root = Path(temp)
        build.export_candidate(root, 'HEAD')
        app = inject(root)
        subprocess.run(['devecocli', 'signature', 'generate'], cwd=app, check=True, timeout=120)
        command = [sys.executable, '-B', str(app / 'build.py')]
        inputs = ['--core', 'sing-box', '--core-artifacts', str(args.core_artifacts.resolve())]
        outputs = app / 'entry/build/default/outputs/default'
        signed = outputs / 'entry-default-signed.hap'
        if args.release_mode:
            subprocess.run(command + ['prepare'] + inputs, cwd=root, check=True)
            subprocess.run(['devecocli', 'build', '--modules', 'entry', '--build-mode', 'release'],
                           cwd=app, check=True)
            unsigned = outputs / 'entry-default-unsigned.hap'
            registry = build.validate_registry(json.loads((root / 'config/cores.json').read_text()))
            _, pin = build.select_core(registry, 'sing-box', root)
            payloads, _ = build.validate_artifacts(pin, args.core_artifacts.resolve(), False, 'sing-box', root)
            build.check_package(unsigned, registry, 'sing-box', pin, payloads[pin['library']])
        else:
            subprocess.run(command + ['debug'] + inputs + ['--module-cache', str(args.module_cache.resolve())],
                           cwd=root, check=True)
            unsigned = root / 'build/debug/entry-default-unsigned.hap'
        with zipfile.ZipFile(signed) as hap, zipfile.ZipFile(unsigned) as checked:
            meta = json.loads(hap.read('module.json'))['app']
            expected_debug = not args.release_mode
            if meta['bundleName'] != BUNDLE or meta.get('debug') is not expected_debug:
                raise ValueError('Unexpected signing target')
            for name in checked.namelist():
                if name.endswith(('.abc', '.so')) and hap.read(name) != checked.read(name):
                    raise ValueError('Signed code differs from the validated application')
        digest = hashlib.sha256(signed.read_bytes()).hexdigest()
        mode = 'release' if args.release_mode else 'debug'
        out = parent / f'probe-{mode}-{digest[:12]}.hap'
        shutil.copyfile(signed, out)
        print(f'PASS: isolated debug-signed probe {out.name} SHA-256 {digest}. Device NOT RUN.')


if __name__ == '__main__':
    main()
