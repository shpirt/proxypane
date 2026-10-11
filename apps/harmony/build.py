#!/usr/bin/env python3
"""Build the ProxyPane HAP for exactly one core from config/cores.json, then check the package.

The core must be a registered coreId with a build adapter; its library must be an AArch64 ELF with
the registered SONAME, its header must carry the registered ABI declarations, and (unless
--allow-unpinned) its SHA-256 must equal the pinned artifact. The built HAP may contain only the
bridge, the selected core library and the C++ runtime, and the bridge must depend on the selected
core and on no other registered core. Every full build writes an SPDX inventory of the packaged core
(sbom.py) next to the HAP and fails if any dependency license is unidentified or GPL-incompatible.
"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import zipfile

APP = Path(__file__).resolve().parent
ROOT = APP.parent.parent
sys.path.insert(0, str(APP))
import sbom  # noqa: E402  (sibling module)
REGISTRY = ROOT / "config" / "cores.json"
INPUTS = APP / ".core-inputs"
HAP = APP / "entry/build/default/outputs/default/entry-default-unsigned.hap"
BRIDGE = "libproxypane.so"
RUNTIME = "libc++_shared.so"
LIBS = "libs/arm64-v8a/"


class BuildError(Exception):
    pass


def elf_dynamic(elf):
    """Return (soname, needed) of an ELF64 little-endian AArch64 shared object; raise on anything else."""
    if len(elf) < 64 or elf[:6] != b"\x7fELF\x02\x01" or struct.unpack_from("<HH", elf, 16) != (3, 183):
        raise BuildError("not an ELF64 little-endian AArch64 shared object")
    try:
        phoff = struct.unpack_from("<Q", elf, 32)[0]
        phsize, phcount = struct.unpack_from("<HH", elf, 54)
        if phoff < 64 or phsize < 56 or phcount == 0 or phoff + phsize * phcount > len(elf):
            raise BuildError("malformed program headers")
        loads, dynamic = [], None
        for index in range(phcount):
            kind, _, offset, address, _, size, _, _ = struct.unpack_from("<IIQQQQQQ", elf, phoff + index * phsize)
            if offset + size > len(elf):
                raise BuildError("segment outside the file")
            if kind == 1:
                loads.append((address, offset, size))
            elif kind == 2:
                if dynamic is not None or size == 0 or size % 16 != 0:
                    raise BuildError("malformed dynamic segment")
                dynamic = (offset, size)
        if dynamic is None:
            raise BuildError("no dynamic segment")
        single, needed, terminated = {}, [], False
        for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
            tag, value = struct.unpack_from("<qQ", elf, pos)
            if tag == 0:
                terminated = True
                break
            if tag == 1:
                needed.append(value)
            elif tag in (5, 10, 14):
                if tag in single:
                    raise BuildError("duplicate dynamic tag")
                single[tag] = value
        if not terminated or 5 not in single or 10 not in single:
            raise BuildError("incomplete dynamic section")
        strtab, strsize = single[5], single[10]
        table = None
        for address, offset, size in loads:
            if address <= strtab and strtab + strsize <= address + size:
                table = offset + strtab - address
        if table is None or strsize == 0:
            raise BuildError("string table outside loaded segments")

        def string(index):
            if index >= strsize:
                raise BuildError("string index outside the table")
            end = elf.find(b"\0", table + index, table + strsize)
            if end < 0:
                raise BuildError("unterminated string")
            return elf[table + index:end].decode("ascii", "strict")

        soname = string(single[14]) if 14 in single else None
        return soname, [string(index) for index in needed]
    except (struct.error, OverflowError, UnicodeDecodeError) as error:
        raise BuildError(f"malformed ELF ({error})") from error


def select_core(registry, core_id):
    """Return (core entry, build adapter) for a registered core that can be built."""
    cores = {entry["id"]: entry for entry in registry.get("cores", [])}
    if core_id not in cores:
        raise BuildError(f"unknown core {core_id!r}; registered: {', '.join(sorted(cores))}")
    build = cores[core_id].get("build")
    if not build:
        raise BuildError(f"core {core_id!r} has no build adapter yet")
    if not (ROOT / "native" / "cores" / core_id / "core_adapter.cpp").is_file():
        raise BuildError(f"core {core_id!r} has no native adapter under native/cores/{core_id}")
    return cores[core_id], build


def validate_artifacts(build, directory, allow_unpinned):
    """Read and validate the core library and header; return {name: bytes} and the library SHA-256."""
    payloads = {}
    for name in (build["library"], build["header"]):
        path = directory / name
        if not path.is_file():
            raise BuildError(f"missing core input {name}")
        payloads[name] = path.read_bytes()
    soname, _ = elf_dynamic(payloads[build["library"]])
    if soname != build["library"]:
        raise BuildError(f"core library SONAME {soname!r} is not {build['library']!r}")
    header = payloads[build["header"]].decode("utf-8", "replace")
    missing = [line for line in build["abiDeclarations"] if line not in header]
    if missing:
        raise BuildError(f"core header lacks the {build['abi']} ABI: {missing[0]}")
    digest = hashlib.sha256(payloads[build["library"]]).hexdigest()
    if digest != build["artifactSha256"] and not allow_unpinned:
        raise BuildError(f"core library {digest[:12]}… is not the pinned {build['artifactSha256'][:12]}…")
    return payloads, digest


def check_package(hap, registry, core_id, build):
    """Check the HAP's native library inventory and the bridge's dependencies."""
    with zipfile.ZipFile(hap) as package:
        libraries = sorted(name for name in package.namelist() if name.endswith(".so"))
        expected = sorted(LIBS + name for name in (BRIDGE, build["library"], RUNTIME))
        if libraries != expected:
            raise BuildError(f"HAP libraries {libraries} are not {expected}")
        _, needed = elf_dynamic(package.read(LIBS + BRIDGE))
    others = {entry["build"]["library"] for entry in registry["cores"]
              if entry["id"] != core_id and entry.get("build")}
    if build["library"] not in needed:
        raise BuildError(f"{BRIDGE} does not depend on {build['library']}")
    linked_others = sorted(others.intersection(needed))
    if linked_others:
        raise BuildError(f"{BRIDGE} depends on unselected cores: {linked_others}")
    return libraries, needed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--core", required=True, help="registered coreId, e.g. sing-box (no default)")
    parser.add_argument("--core-artifacts", type=Path, required=True, help="directory with the core library and header")
    parser.add_argument("--allow-unpinned", action="store_true",
                        help="development only: accept a library whose hash differs from the pinned artifact")
    parser.add_argument("--module-cache", type=Path,
                        help="Go module cache of the core's reproducible build (required to build: SBOM)")
    parser.add_argument("--check-only", action="store_true", help="validate inputs without building")
    args = parser.parse_args(argv)
    try:
        registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
        core, build = select_core(registry, args.core)
        payloads, digest = validate_artifacts(build, args.core_artifacts.expanduser().resolve(), args.allow_unpinned)
        if args.check_only:
            print(f"PASS inputs: {args.core} {digest[:12]}… ({'pinned' if digest == build['artifactSha256'] else 'UNPINNED'})")
            return 0
        if args.module_cache is None or not args.module_cache.is_dir():
            raise BuildError("--module-cache is required to build: every build writes its SBOM")
        cli = shutil.which("devecocli")
        if cli is None:
            raise BuildError("devecocli is required")
        if INPUTS.exists():
            shutil.rmtree(INPUTS)
        INPUTS.mkdir()
        for name, data in payloads.items():
            (INPUTS / name).write_bytes(data)
        (INPUTS / "core.cmake").write_text(
            f'set(PP_CORE_ID "{args.core}")\nset(PP_CORE_LIBRARY "{build["library"]}")\n', encoding="utf-8")
        (INPUTS / "inputs.json").write_text(json.dumps({
            "coreId": args.core, "familyId": core["familyId"], "revision": core.get("revision"),
            "abi": build["abi"], "librarySha256": digest, "pinned": digest == build["artifactSha256"],
        }, indent=2) + "\n", encoding="utf-8")
        subprocess.run([cli, "build", "clean"], cwd=APP, check=True)
        subprocess.run([cli, "build", "--modules", "entry", "--build-mode", "debug"], cwd=APP, check=True)
        libraries, needed = check_package(HAP, registry, args.core, build)
        with zipfile.ZipFile(HAP) as package:
            packaged_core = package.read(LIBS + build["library"])
        document, problems = sbom.build_document(args.core, core, packaged_core, args.module_cache)
        sbom_path = HAP.with_name(f"proxypane-{args.core}.spdx.json")
        sbom_path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
        if problems:
            raise BuildError(f"SBOM: {len(problems)} dependency license problem(s): {'; '.join(problems)}")
    except (BuildError, sbom.SbomError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    print(f"PASS package: core {args.core} ({digest[:12]}…); libraries {', '.join(n[len(LIBS):] for n in libraries)}; "
          f"{BRIDGE} needs {', '.join(needed)}; SBOM {sbom_path.name} ({len(document['packages'])} packages); "
          f"device runtime NOT RUN")
    return 0


if __name__ == "__main__":
    sys.exit(main())
