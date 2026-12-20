"""Two private VPN components in the existing A test bundle, no core calls."""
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
    first = data['module']['extensionAbilities'][0]
    assert first['name'] == 'ProbeVpnAbility' and first['type'] == 'vpn' and not first['exported']
    second = dict(first, name='SecondVpnAbility', srcEntry='./ets/vpn/SecondVpnAbility.ets')
    data['module']['extensionAbilities'] = [first, second]
    manifest.write_text(json.dumps(data, indent=2))
    for sub in ('pages/Index.ets', 'vpn/ProbeVpnAbility.ets', 'vpn/SecondVpnAbility.ets', 'vpn/Pair.ets'):
        shutil.copyfile(HERE / Path(sub).name, src / 'ets' / sub)


if __name__ == '__main__':
    overlay()
