#!/usr/bin/env python3
"""Prepare an isolated SDK host for the fixed sing-box compile artifact.

Only writes a new ignored directory. Does not build, sign, install or run it.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re


EXPECTED = {
    "libppsingbox.so": "85bbd41421a77b52b99dcd448c2eced65679d796f237497dec3ed88ba019555a",
    "libppsingbox.h": "a1754705cf1bcc4509ad5a398c52b82efafe995279b8179cdaaf561d9db2cf3e",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--work-dir", type=Path, required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    repo = source.parent.parent
    template = source.parent / "harmony-vpn"
    work = args.work_dir.expanduser().resolve()
    if work.exists() or not work.is_relative_to((repo / "build").resolve()) or work == (repo / "build").resolve():
        parser.error("work-dir must be a new directory beneath this repository's ignored build directory")
    payloads = {}
    for name, expected in EXPECTED.items():
        data = (args.artifacts.expanduser().resolve() / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            parser.error(f"fixed compile artifact mismatch: {name}; select and verify a new experiment explicitly")
        payloads[f".probe-inputs/{name}"] = data

    # Reuse SDK scaffolding only: no VPN, Go session, previous outputs or secrets.
    paths = ["build-profile.json5", "oh-package.json5", "hvigorfile.ts", "hvigor/hvigor-config.json5",
             "entry/build-profile.json5", "entry/oh-package.json5", "entry/oh-package-lock.json5",
             "entry/hvigorfile.ts", "entry/obfuscation-rules.txt", "entry/src/main/module.json5",
             "entry/src/main/ets/entryability/EntryAbility.ets",
             "entry/src/main/cpp/types/libnativeprobe/oh-package.json5"]
    for directory in ("AppScope", "entry/src/main/resources"):
        paths.extend(str(p.relative_to(template)) for p in sorted((template / directory).rglob("*")) if p.is_file())
    for name in paths:
        path = template / name
        if path.is_symlink():
            parser.error(f"template symlink is not accepted: {name}")
        payloads[name] = path.read_bytes()
    if not re.search(rb'"signingConfigs"\s*:\s*\[\s*\]', payloads["build-profile.json5"]):
        parser.error("template must retain empty signingConfigs; sign only the generated private copy")
    manifest = json.loads(payloads["entry/src/main/module.json5"])
    manifest["module"].pop("extensionAbilities", None)
    manifest["module"].pop("requestPermissions", None)
    payloads["entry/src/main/module.json5"] = (json.dumps(manifest, indent=2) + "\n").encode()
    for name, target in {
        "Index.ets": "entry/src/main/ets/pages/Index.ets",
        "Index.d.ts": "entry/src/main/cpp/types/libnativeprobe/Index.d.ts",
        "napi_init.cpp": "entry/src/main/cpp/napi_init.cpp",
        "CMakeLists.txt": "entry/src/main/cpp/CMakeLists.txt",
    }.items():
        payloads[target] = (source / "host" / name).read_bytes()

    # No writes occur until fixed inputs and template are validated.
    work.mkdir(parents=True, mode=0o700)
    for name, data in payloads.items():
        target = work / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (work / "probe-inputs.json").write_text(json.dumps({
        "kind": "sing-box-load-only", "files": {
            name: hashlib.sha256(data).hexdigest() for name, data in sorted(payloads.items())
        }
    }, indent=2) + "\n")
    print("PASS: isolated host prepared; build, signing and device runtime NOT RUN")


if __name__ == "__main__":
    main()
