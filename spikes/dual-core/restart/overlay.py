"""D reuses B's gate, channel, and A's fixed SO probes."""
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'exit'))
from overlay import HOST, overlay

if __name__ == '__main__':
    overlay()
    src = HOST / 'entry/src/main/ets'
    for path in ('pages/Index.ets', 'vpn/ProbeVpnAbility.ets'):
        shutil.copyfile(HERE / Path(path).name, src / path)
