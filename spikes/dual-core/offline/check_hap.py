"""Check the signed C fixture in addition to A's library and bundle checks."""
import json
from pathlib import Path
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stage import HOST
from verify import verify


if __name__ == '__main__':
    hap = HOST / 'entry/build/default/outputs/default/entry-default-signed.hap'
    with zipfile.ZipFile(hap) as package:
        module = json.loads(package.read('module.json'))['module']
        if module.get('requestPermissions') or module.get('extensionAbilities'):
            raise ValueError('C requires a permission-free host without extensions')
    verify()
