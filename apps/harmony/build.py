#!/usr/bin/env python3
"""Build the ProxyPane HAP for exactly one core from config/cores.json, then check the package.

The registry is validated first. The core must be a registered coreId with a build adapter; its
library must be an AArch64 ELF with the registered SONAME that exports every declared ABI function,
its header must carry the ABI declarations outside comments, and (unless --allow-unpinned, which
marks the result UNPINNED and not releasable) its SHA-256 must equal the pinned artifact. The built
HAP may contain only the bridge, the selected core library and the C++ runtime; the bridge must
depend on the selected core and on no other registered core and must not embed a Go runtime, and the
packaged (stripped) core must map exactly the input's contents. Every full build writes
an SPDX inventory of the packaged core (sbom.py) next to the HAP and fails if any dependency license
is unidentified or GPL-incompatible. On any failure after building, the HAP and SBOM are deleted.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import zipfile
import zlib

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


def elf_exports(elf):
    """Names of the defined global or weak functions and objects in .dynsym (kept by strip)."""
    try:
        shoff = struct.unpack_from("<Q", elf, 40)[0]
        shsize, shcount = struct.unpack_from("<HH", elf, 58)
        if shoff == 0 or shcount == 0:
            return set()
        if shsize < 64 or shoff + shsize * shcount > len(elf):
            raise BuildError("malformed section headers")
        sections = [struct.unpack_from("<IIQQQQIIQQ", elf, shoff + index * shsize) for index in range(shcount)]
        names = set()
        for _, kind, _, _, offset, size, link, _, _, entsize in sections:
            if kind != 11:  # SHT_DYNSYM
                continue
            if entsize != 24 or link >= len(sections) or offset + size > len(elf):
                raise BuildError("malformed dynamic symbol table")
            strtab = sections[link]
            for pos in range(offset + 24, offset + size, 24):
                name, info, _, index = struct.unpack_from("<IBBH", elf, pos)
                if index == 0 or info >> 4 not in (1, 2) or info & 0xF not in (1, 2) or name >= strtab[5]:
                    continue
                start = strtab[4] + name
                end = elf.find(b"\0", start, strtab[4] + strtab[5])
                if end < 0:
                    raise BuildError("unterminated symbol name")
                names.add(elf[start:end].decode("ascii", "strict"))
        return names
    except (struct.error, UnicodeDecodeError) as error:
        raise BuildError(f"malformed ELF symbols ({error})") from error


def load_digest(elf):
    """SHA-256 of everything the loader maps (PT_LOAD contents, addresses and flags), with the ELF
    header's section-table fields masked: strip rewrites only those and the unmapped sections, so a
    packaged (stripped) library has the same digest as its input exactly when the mapped code is the same."""
    try:
        image = bytearray(elf)
        image[40:48] = bytes(8)   # e_shoff
        image[58:64] = bytes(6)   # e_shentsize, e_shnum, e_shstrndx
        phoff = struct.unpack_from("<Q", elf, 32)[0]
        phsize, phcount = struct.unpack_from("<HH", elf, 54)
        digest = hashlib.sha256()
        for index in range(phcount):
            kind, flags, offset, address, _, size, memory, _ = struct.unpack_from("<IIQQQQQQ", elf, phoff + index * phsize)
            if kind == 1:
                if offset + size > len(elf):
                    raise BuildError("segment outside the file")
                digest.update(struct.pack("<QQI", address, memory, flags))
                digest.update(image[offset:offset + size])
        return digest.hexdigest()
    except struct.error as error:
        raise BuildError(f"malformed ELF ({error})") from error


DECLARED = re.compile(r"^extern\b[^(]*?\b([A-Za-z_]\w*)\s*\(")
LIBRARY_NAME = re.compile(r"^lib[a-z0-9_]+\.so$")


def declared_functions(declarations):
    """Function names of the 'extern ...(' ABI declarations; typedefs are header-only."""
    return [match.group(1) for match in map(DECLARED.match, declarations) if match]


def validate_registry(registry):
    """Reject registries this script does not understand instead of failing later with a KeyError."""
    if registry.get("schemaVersion") != 1 or not isinstance(registry.get("cores"), list):
        raise BuildError("config/cores.json: unsupported schemaVersion or no cores list")
    ids, libraries = set(), set()
    for entry in registry["cores"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not entry["id"]:
            raise BuildError("config/cores.json: a core entry has no id")
        if entry["id"] in ids:
            raise BuildError(f"config/cores.json: duplicate core id {entry['id']!r}")
        ids.add(entry["id"])
        if "build" not in entry:
            continue
        build = entry["build"]
        if not isinstance(build, dict):
            raise BuildError(f"config/cores.json: core {entry['id']!r} build is not an object")
        for field in ("library", "header", "abi", "abiDeclarations", "artifactSha256"):
            if field not in build:
                raise BuildError(f"config/cores.json: core {entry['id']!r} build lacks {field}")
        if "familyId" not in entry:
            raise BuildError(f"config/cores.json: core {entry['id']!r} lacks familyId")
        if not LIBRARY_NAME.match(build["library"]) or build["library"] in libraries:
            raise BuildError(f"config/cores.json: core {entry['id']!r} library name is invalid or not unique")
        libraries.add(build["library"])
        declarations = build["abiDeclarations"]
        if (not isinstance(declarations, list) or not declarations or
                not all(isinstance(line, str) for line in declarations) or not declared_functions(declarations)):
            raise BuildError(f"config/cores.json: core {entry['id']!r} declares no ABI functions")
        if not re.fullmatch(r"[0-9a-f]{64}", str(build["artifactSha256"])):
            raise BuildError(f"config/cores.json: core {entry['id']!r} artifactSha256 is not a SHA-256")
    return registry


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


def _check_abi_header(header_text, build, label):
    """Verify a C header declares every ABI line from config/cores.json outside comments."""
    stripped = re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", header_text, flags=re.DOTALL))
    missing = [line for line in build["abiDeclarations"] if line not in stripped]
    if missing:
        raise BuildError(f"{label} lacks the {build['abi']} ABI: {missing[0]}")


def validate_artifacts(build, directory, allow_unpinned, core_id=None):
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
    _check_abi_header(payloads[build["header"]].decode("utf-8", "replace"), build, "core header")
    if core_id is not None:
        repo_header = ROOT / "native" / "cores" / core_id / "pp_box_abi.h"
        if repo_header.is_file():
            _check_abi_header(repo_header.read_text(encoding="utf-8", errors="replace"),
                              build, f"native/cores/{core_id}/pp_box_abi.h")
    unexported = sorted(set(declared_functions(build["abiDeclarations"])) - elf_exports(payloads[build["library"]]))
    if unexported:
        raise BuildError(f"core library does not export the {build['abi']} ABI: {', '.join(unexported)}")
    digest = hashlib.sha256(payloads[build["library"]]).hexdigest()
    if digest != build["artifactSha256"] and not allow_unpinned:
        raise BuildError(f"core library {digest[:12]}… is not the pinned {build['artifactSha256'][:12]}…")
    return payloads, digest


def check_module_config(data):
    """The compiled module.json must declare exactly one unexported VPN Extension and no backup
    Extension: profiles are never backed up or restored (ADR 0009, item 8)."""
    try:
        module = json.loads(data)["module"]
        extensions = module.get("extensionAbilities", [])
        types = [extension["type"] for extension in extensions]
    except (ValueError, KeyError, TypeError) as error:
        raise BuildError(f"module.json is not a module configuration: {error}") from None
    if "backup" in types:
        raise BuildError("module.json declares a backup Extension; profiles must not be backed up (ADR 0009)")
    vpn = [extension for extension in extensions if extension["type"] == "vpn"]
    if len(vpn) != 1 or vpn[0].get("exported", False) is not False:
        raise BuildError("module.json must declare exactly one unexported VPN Extension")


def check_package(hap, registry, core_id, build, input_library):
    """Check the HAP's native library inventory, the bridge's dependencies, and that the packaged
    (stripped) core is the input build: the same mapped contents, which include .dynsym, so the
    exports validated on the input are the packaged exports."""
    try:
        with zipfile.ZipFile(hap) as package:
            check_module_config(package.read("module.json"))
            libraries = sorted(name for name in package.namelist() if name.endswith(".so"))
            expected = sorted(LIBS + name for name in (BRIDGE, build["library"], RUNTIME))
            if libraries != expected:
                raise BuildError(f"HAP libraries {libraries} are not {expected}")
            bridge = package.read(LIBS + BRIDGE)
            packaged = package.read(LIBS + build["library"])
    except (zipfile.BadZipFile, zlib.error) as error:
        raise BuildError(f"corrupt HAP archive ({error})") from error
    _, needed = elf_dynamic(bridge)
    if sbom.MAGIC in bridge:
        raise BuildError(f"{BRIDGE} embeds a Go runtime; a core may only be linked dynamically")
    if load_digest(packaged) != load_digest(input_library):
        raise BuildError(f"packaged {build['library']} is not the input build (mapped contents differ)")
    others = {entry["build"]["library"] for entry in registry["cores"]
              if entry["id"] != core_id and entry.get("build")}
    if build["library"] not in needed:
        raise BuildError(f"{BRIDGE} does not depend on {build['library']}")
    linked_others = sorted(others.intersection(needed))
    if linked_others:
        raise BuildError(f"{BRIDGE} depends on unselected cores: {linked_others}")
    return libraries, needed


def staged_inputs_match(expected):
    """Never reuse an incomplete, extra, or symlinked set of native inputs."""
    if INPUTS.is_symlink() or not INPUTS.is_dir() or {p.name for p in INPUTS.iterdir()} != set(expected):
        return False
    return all(not (INPUTS / name).is_symlink() and (INPUTS / name).is_file()
               and (INPUTS / name).read_bytes() == data for name, data in expected.items())


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--core", required=True, help="registered coreId, e.g. sing-box (no default)")
    parser.add_argument("--core-artifacts", type=Path, required=True, help="directory with the core library and header")
    parser.add_argument("--allow-unpinned", action="store_true",
                        help="development only: accept a library whose hash differs from the pinned artifact")
    parser.add_argument("--module-cache", type=Path,
                        help="Go module cache of the core's reproducible build (required to build: SBOM)")
    parser.add_argument("--check-only", action="store_true", help="validate inputs without building")
    parser.add_argument("--dev-incremental", action="store_true",
                        help="developer iteration only: reuse intermediate compilation for unchanged core inputs")
    args = parser.parse_args(argv)
    if args.check_only and args.dev_incremental:
        parser.error("--dev-incremental requires a build, not --check-only")
    built = False
    succeeded = False
    sbom_path = None
    try:
        registry = validate_registry(json.loads(REGISTRY.read_text(encoding="utf-8")))
        core, build = select_core(registry, args.core)
        payloads, digest = validate_artifacts(build, args.core_artifacts.expanduser().resolve(), args.allow_unpinned,
                                             core_id=args.core)
        if args.check_only:
            print(f"PASS inputs: {args.core} {digest[:12]}… ({'pinned' if digest == build['artifactSha256'] else 'UNPINNED'})")
            return 0
        if args.module_cache is None or not args.module_cache.is_dir():
            raise BuildError("--module-cache is required to build: every build writes its SBOM")
        cli = shutil.which("devecocli")
        if cli is None:
            raise BuildError("devecocli is required")
        inputs = {build["library"]: payloads[build["library"]]}
        inputs['core.cmake'] = (
            f'set(PP_CORE_ID "{args.core}")\nset(PP_CORE_LIBRARY "{build["library"]}")\n').encode()
        inputs['inputs.json'] = (json.dumps({
            "coreId": args.core, "familyId": core["familyId"], "revision": core.get("revision"),
            "abi": build["abi"], "librarySha256": digest, "pinned": digest == build["artifactSha256"],
        }, indent=2) + "\n").encode()
        sbom_path = HAP.with_name(f"proxypane-{args.core}.spdx.json")
        reuse = (args.dev_incremental and HAP.is_file() and sbom_path.is_file() and staged_inputs_match(inputs))
        if not reuse:
            if INPUTS.is_symlink():
                raise BuildError("staged input directory must not be a symlink")
            if INPUTS.exists():
                shutil.rmtree(INPUTS)
            INPUTS.mkdir(parents=True)
            for name, data in inputs.items():
                (INPUTS / name).write_bytes(data)
        for stale in (HAP, sbom_path):
            stale.unlink(missing_ok=True)
        built = True
        if not reuse:
            subprocess.run([cli, "build", "clean"], cwd=APP, check=True)
        subprocess.run([cli, "build", "--modules", "entry", "--build-mode", "debug"], cwd=APP, check=True)
        libraries, needed = check_package(HAP, registry, args.core, build, payloads[build["library"]])
        try:
            with zipfile.ZipFile(HAP) as package:
                packaged_core = package.read(LIBS + build["library"])
        except (zipfile.BadZipFile, zlib.error) as error:
            raise BuildError(f"corrupt HAP archive ({error})") from error
        pinned = digest == build["artifactSha256"]
        reviews = sbom.load_reviews(ROOT / "config" / "license-review.json")
        document, problems = sbom.build_document(args.core, core, packaged_core, args.module_cache, reviews,
                                                 pinned=pinned)
        sbom_path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
        if problems:
            raise BuildError(f"SBOM: {len(problems)} dependency license problem(s): {'; '.join(problems)}")
        succeeded = True
    except (BuildError, sbom.SbomError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    finally:
        if built and not succeeded:
            # Nothing a later signing step could pick up may survive a failed or interrupted check.
            for output in (HAP, sbom_path):
                if output is not None:
                    output.unlink(missing_ok=True)
    label = "PASS package" if pinned else "PASS package (UNPINNED development build, not releasable)"
    if args.dev_incremental:
        label += f" (development only, {'incremental' if reuse else 'clean fallback'}, not releasable)"
    print(f"{label}: core {args.core} ({digest[:12]}…); libraries {', '.join(n[len(LIBS):] for n in libraries)}; "
          f"{BRIDGE} needs {', '.join(needed)}; packaged core matches the input build; "
          f"SBOM {sbom_path.name} ({len(document['packages'])} packages); device runtime NOT RUN")
    return 0


if __name__ == "__main__":
    sys.exit(main())
