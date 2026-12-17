"""C: isolated capability test. Remove all permissions and the VPN component."""
import json
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from stage import HOST, stage


def overlay():
    stage()
    src = HOST / 'entry/src/main'
    manifest = src / 'module.json5'
    data = json.loads(manifest.read_text())
    for key in ('extensionAbilities', 'requestPermissions'):
        data['module'].pop(key, None)
    manifest.write_text(json.dumps(data, indent=2))
    shutil.copyfile(HERE / 'Index.ets', src / 'ets/pages/Index.ets')
    bridge = src / 'cpp/napi_init.cpp'
    with bridge.open('a') as out:
        out.write('\n' + (HERE / 'check.cpp').read_text())


if __name__ == '__main__':
    overlay()
