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
    parser.add_argument('--module-cache', required=True, type=Path)
    args = parser.parse_args()
    parent = ROOT / 'build/tmp/hilog'
    parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        root = Path(temp)
        build.export_candidate(root, 'HEAD')
        app = inject(root)
        subprocess.run(['devecocli', 'signature', 'generate'], cwd=app, check=True, timeout=120)
        subprocess.run([sys.executable, '-B', str(app / 'build.py'), 'debug', '--core', 'sing-box',
                        '--core-artifacts', str(args.core_artifacts.resolve()),
                        '--module-cache', str(args.module_cache.resolve())], cwd=root, check=True)
        signed = app / 'entry/build/default/outputs/default/entry-default-signed.hap'
        with zipfile.ZipFile(signed) as hap, zipfile.ZipFile(root / 'build/debug/entry-default-unsigned.hap') as checked:
            meta = json.loads(hap.read('module.json'))['app']
            if meta['bundleName'] != BUNDLE or meta.get('debug') is not True:
                raise ValueError('Unexpected signing target')
            for name in checked.namelist():
                if name.endswith(('.abc', '.so')) and hap.read(name) != checked.read(name):
                    raise ValueError('Signed code differs from the validated application')
        digest = hashlib.sha256(signed.read_bytes()).hexdigest()
        out = parent / f'probe-{digest[:12]}.hap'
        shutil.copyfile(signed, out)
        print(f'PASS: isolated debug probe {out.name} SHA-256 {digest}. Device NOT RUN.')


if __name__ == '__main__':
    main()
