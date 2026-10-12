"""Package links for tsc output: compiled modules require '@proxypane/<name>' at runtime, which the
ArkTS build resolves through oh-package. Node resolves them from <output>/node_modules instead."""
from pathlib import Path

PACKAGES = {'contract': 'modules/contract/Index.js', 'vpn': 'apps/harmony/vpn/Index.js'}


def link_packages(output):
    for name, entry in PACKAGES.items():
        package = Path(output) / 'node_modules' / '@proxypane' / name
        package.mkdir(parents=True, exist_ok=True)
        (package / 'index.js').write_text(f"module.exports = require('../../../{entry}');\n", encoding='utf-8')
