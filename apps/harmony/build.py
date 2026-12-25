#!/usr/bin/env python3
"""Build the ProxyPane HAP for exactly one core from config/cores.json, then check the package.

The registry is validated first. The core must be a registered coreId with a build adapter; its
library must be an AArch64 ELF with the registered SONAME that exports every declared ABI function,
its header must carry the ABI declarations outside comments, and (unless --allow-unpinned, which
marks the result UNPINNED and not releasable) its SHA-256 must equal the pinned artifact. The built
HAP may contain only the bridge, the selected core library and the C++ runtime; the bridge must
avoid eager core dependencies and must not embed a Go runtime, and the
packaged (stripped) core must map exactly the input's contents. Every full build writes
an SPDX inventory of the packaged core (sbom.py) next to the HAP and fails if any dependency license
is unidentified or GPL-incompatible. On any failure after building, the HAP and SBOM are deleted.
"""

import argparse
import contextlib
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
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


def select_core(registry, core_id, root=None):
    """Return (core entry, build adapter) for a registered core that can be built."""
    cores = {entry["id"]: entry for entry in registry.get("cores", [])}
    if core_id not in cores:
        raise BuildError(f"unknown core {core_id!r}; registered: {', '.join(sorted(cores))}")
    build = cores[core_id].get("build")
    if not build:
        raise BuildError(f"core {core_id!r} has no build adapter yet")
    if not ((root or ROOT) / "native" / "cores" / core_id / "core_adapter.cpp").is_file():
        raise BuildError(f"core {core_id!r} has no native adapter under native/cores/{core_id}")
    return cores[core_id], build


def _check_abi_header(header_text, build, label):
    """Verify a C header declares every ABI line from config/cores.json outside comments."""
    stripped = re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", header_text, flags=re.DOTALL))
    missing = [line for line in build["abiDeclarations"] if line not in stripped]
    if missing:
        raise BuildError(f"{label} lacks the {build['abi']} ABI: {missing[0]}")


def validate_artifacts(build, directory, allow_unpinned, core_id=None, root=None):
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
        repo_header = (root or ROOT) / "native" / "cores" / core_id / "pp_box_abi.h"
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


def check_app_metadata(data, build_mode):
    """Verify compiled app.versionName and ensure app.debug matches the requested build mode."""
    try:
        application = json.loads(data).get("app")
    except ValueError as error:
        raise BuildError(f"module.json is not valid JSON: {error}") from None
    if not isinstance(application, dict):
        raise BuildError("module.json lacks app object")
    version = application.get("versionName")
    if not isinstance(version, str) or not version.strip():
        raise BuildError("module.json lacks app.versionName")
    expected_debug = build_mode == "debug"
    actual_debug = application.get("debug")
    if actual_debug is not expected_debug:
        raise BuildError(
            f"module.json app.debug is {actual_debug!r}, expected {expected_debug!r} for {build_mode} build"
        )
    return version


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
            runtime = package.read(LIBS + RUNTIME)
            packaged = package.read(LIBS + build["library"])
    except (zipfile.BadZipFile, zlib.error) as error:
        raise BuildError(f"corrupt HAP archive ({error})") from error
    _, needed = elf_dynamic(bridge)
    if sbom.MAGIC in bridge:
        raise BuildError(f"{BRIDGE} embeds a Go runtime; a core may only be linked dynamically")
    if load_digest(packaged) != load_digest(input_library):
        raise BuildError(f"packaged {build['library']} is not the input build (mapped contents differ)")
    core_names = {entry["build"]["library"] for entry in registry["cores"] if entry.get("build")}
    # With the exact three-file allowlist the only possible intermediate is libc++.
    for name, deps in ((BRIDGE, needed), (RUNTIME, elf_dynamic(runtime)[1])):
        eager = sorted(core_names.intersection(Path(dep).name for dep in deps))
        if eager:
            raise BuildError(f"{name} loads cores eagerly: {eager}")
    return libraries, needed


def stage_library(app, library, data):
    """Hvigor packages entry/libs even when CMake does not link the library."""
    folder = app / 'entry' / LIBS
    dest = folder / library
    if any(path.is_symlink() for path in (app / 'entry', folder.parent, folder, dest)):
        raise BuildError("linked native library destination")
    folder.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and dest.read_bytes() == data:
        return True
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
        tmp.write(data)
    Path(tmp.name).replace(dest)
    return False


def validate_staged_core(inputs, pin):
    build = pin['build']
    library = build['library']
    expected = dict(coreId=pin['id'], familyId=pin['familyId'], revision=pin['revision'], coreVersion=pin['version'],
                    abi=build['abi'], librarySha256=build['artifactSha256'], pinned=True)
    cmake = f'set(PP_CORE_ID "{pin["id"]}")\nset(PP_CORE_LIBRARY "{library}")\n'
    if (inputs.is_symlink() or not inputs.is_dir() or Path(library).name != library
            or {p.name for p in inputs.iterdir()} != {library, 'inputs.json', 'core.cmake'}
            or any(p.is_symlink() or not p.is_file() for p in inputs.iterdir())):
        raise ValueError('Unexpected core inputs')
    metadata = json.loads((inputs / 'inputs.json').read_bytes())
    if (metadata != expected or metadata['pinned'] is not True or (inputs / 'core.cmake').read_text() != cmake
            or hashlib.sha256((inputs / library).read_bytes()).hexdigest() != build['artifactSha256']):
        raise ValueError('Prepare pinned inputs with apps/harmony/build.py first')


def staged_inputs_match(expected, directory=None):
    """Never reuse an incomplete, extra, or symlinked set of native inputs."""
    directory = directory or INPUTS
    if directory.is_symlink() or not directory.is_dir() or {p.name for p in directory.iterdir()} != set(expected):
        return False
    return all(not (directory / name).is_symlink() and (directory / name).is_file()
               and (directory / name).read_bytes() == data for name, data in expected.items())


def external_modules_digest(root):
    """Hvigor can skip CompileArkTS when only a linked HAR outside apps/harmony changes."""
    entries = []

    def collect(directory):
        for path in sorted(directory.iterdir()):
            if path.name in ('build', '.hvigor', 'oh_modules', 'BuildProfile.ets'):
                continue
            if path.is_symlink():
                raise BuildError('unexpected symlink in external modules')
            if path.is_dir():
                collect(path)
            elif path.suffix in ('.ts', '.ets', '.json5', '.json'):
                entries.append((path.relative_to(root).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()))

    if (root / 'modules').is_dir():
        collect(root / 'modules')
    return hashlib.sha256(json.dumps(entries).encode()).hexdigest()


def core_dir(core, build):
    for value in (core['id'], core['version'], build['abi'], build['header']):
        if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.+-]*', value):
            raise BuildError('unsafe registry path component')
    return ROOT / 'build' / 'cores' / core['id'] / (core['version'] + '-' + build['abi'])


def prepare_core(destination, payloads):
    if destination.resolve() != ROOT.resolve() / destination.relative_to(ROOT):
        raise BuildError('invalid core directory')
    destination.mkdir(parents=True, exist_ok=True)
    for name, content in payloads.items():
        target = destination / name
        if target.is_symlink():
            raise BuildError('invalid core file')
        if not target.exists() or target.read_bytes() != content:
            with tempfile.TemporaryDirectory(dir=destination) as tmp:
                staged = Path(tmp) / name
                staged.write_bytes(content)
                staged.replace(target)


def publish(kind, hap, spdx, metadata, mode='debug'):
    # A failed build never replaces the last complete, validated set.
    target = ROOT / 'build' / kind
    if target.is_symlink():
        raise BuildError('refusing linked output')
    if target.exists():
        expected = {hap.name, spdx.name, 'manifest.json'}
        if {p.name for p in target.iterdir()} != expected or any(
                p.is_symlink() or not p.is_file() for p in target.iterdir()):
            raise BuildError(f'unmanaged output in {target}')
        old = json.loads((target / 'manifest.json').read_bytes())
        if not isinstance(old, dict) or old.get('storage') != 'app-v1' or old.get('purpose') != kind:
            raise BuildError('unrecognized previous build')
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.publish-') as tmp:
        new = Path(tmp) / 'new'
        new.mkdir()
        files = {}
        for path in (hap, spdx):
            dest = new / path.name
            shutil.copyfile(path, dest)
            files[path.name] = hashlib.sha256(dest.read_bytes()).hexdigest()
        record = dict(metadata, storage='app-v1', purpose=kind, mode=mode, files=files)
        (new / 'manifest.json').write_text(json.dumps(record, indent=2) + '\n')
        replace_output(new, target)
    return target / hap.name


def replace_output(new, target):
    """Swap a checked directory under the shared lock. Callers validate ownership first."""
    # Leave the previous set outside the disposable staging area until committed.
    previous = target.with_name('.' + target.name + '-previous')
    if previous.exists() or previous.is_symlink():
        raise BuildError(f'interrupted publication: inspect {previous}')
    if target.exists():
        target.rename(previous)
    try:
        new.rename(target)
    except BaseException:
        if previous.exists():
            previous.rename(target)
        raise
    if previous.exists():
        shutil.rmtree(previous)


def disable_snapshot_daemon(root):
    """Configure only a disposable project, before any Hvigor invocation."""
    app = root.resolve() / 'apps/harmony'
    path = app / 'hvigor/hvigor-config.json5'
    if app == APP.resolve() or path.resolve() != path:
        raise ValueError('Refusing to change a live or linked Hvigor configuration')
    # The tracked template is JSON with whole-line comments. Fail before building
    # if a future template uses unsupported syntax instead of inheriting daemon=true.
    lines = path.read_text(encoding='utf-8').splitlines()
    config = json.loads('\n'.join(line for line in lines if not line.lstrip().startswith('//')))
    if not isinstance(config, dict) or not isinstance(config.get('execution'), dict):
        raise ValueError('Unexpected Hvigor execution configuration')
    config['execution']['daemon'] = False
    path.write_text(json.dumps(config, indent=2) + '\n', encoding='utf-8')


def export_candidate(root, revision):
    # Git's template excludes local signing material, including skip-worktree overrides.
    with tempfile.TemporaryFile() as stream:
        subprocess.run(['git', 'archive', revision, 'apps/harmony', 'modules', 'native/bridge',
                        'native/cores', 'config'], cwd=ROOT, stdout=stream, check=True)
        stream.seek(0)
        subprocess.run(['tar', '-xf', '-'], cwd=root, stdin=stream, check=True)
    for name in ('build.py', 'sbom.py'):
        local, tracked = APP / name, root / 'apps/harmony' / name
        if (local.is_symlink() or not local.is_file() or not tracked.is_file()
                or local.read_bytes() != tracked.read_bytes()):
            raise BuildError(f'candidate {name} differs from HEAD')
    dependencies = {}
    for folder in ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules'):
        dst = root / 'apps/harmony' / folder
        # Installed modules are local. Refuse to mix uncommitted dependency changes into HEAD.
        for name in ('oh-package.json5', 'oh-package-lock.json5'):
            tracked = dst.parent / name
            local = (APP / folder).parent / name
            if tracked.exists() != local.exists() or (tracked.exists() and tracked.read_bytes() != local.read_bytes()):
                raise BuildError('candidate dependency declarations differ from HEAD')
        if (APP / folder).is_symlink():
            raise BuildError('linked candidate dependency root')
        shutil.copytree(APP / folder, dst, symlinks=True)
        for item in dst.rglob('*'):
            key = str(item.relative_to(root))
            if item.is_symlink():
                if not item.resolve().is_relative_to(root):
                    raise BuildError('candidate dependency points outside snapshot')
                dependencies[key] = ['link', str(item.readlink())]
            elif item.is_file():
                dependencies[key] = hashlib.sha256(item.read_bytes()).hexdigest()
    disable_snapshot_daemon(root)
    return hashlib.sha256(json.dumps(dependencies, sort_keys=True).encode()).hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", nargs="?", choices=("prepare", "debug", "candidate"),
                        help="stage the pinned core, build the workspace, or build isolated HEAD")
    parser.add_argument("--core", required=True, help="registered coreId, e.g. sing-box (no default)")
    parser.add_argument("--core-artifacts", type=Path, help="directory with the core library and header")
    parser.add_argument("--allow-unpinned", action="store_true",
                        help="development only: accept a library whose hash differs from the pinned artifact")
    parser.add_argument("--module-cache", type=Path,
                        help="Go module cache of the core's reproducible build (required to build: SBOM)")
    parser.add_argument("--check-only", action="store_true", help="validate inputs without building")
    parser.add_argument("--dev-incremental", action="store_true",
                        help="developer iteration only: reuse intermediates for unchanged core inputs and external modules")
    parser.add_argument("--build-mode", choices=("debug", "release"),
                        help="DevEco build mode (candidate defaults to release; unmanaged builds default to debug)")
    args = parser.parse_args(argv)
    if args.check_only and args.dev_incremental:
        parser.error("--dev-incremental requires a build, not --check-only")
    if args.check_only and args.build_mode:
        parser.error("--build-mode requires a build, not --check-only")
    if args.action in ("prepare", "debug") and args.build_mode:
        parser.error(f"{args.action} does not accept --build-mode")
    if args.action and (args.dev_incremental or args.check_only or args.allow_unpinned):
        parser.error("managed commands require pinned inputs and select their own build mode")
    args.build_mode = args.build_mode or ("release" if args.action == "candidate" else "debug")
    if args.dev_incremental and args.build_mode != "debug":
        parser.error("--dev-incremental is only supported for debug mode")
    args.dev_incremental = args.dev_incremental or args.action == 'debug'
    try:
        if args.check_only:
            return execute(args, ROOT, None)
        work = ROOT / 'build'
        if work.is_symlink():
            raise BuildError('refusing linked build directory')
        work.mkdir(exist_ok=True)
        with (work / '.ui-run.lock').open('a') as lock, contextlib.ExitStack() as stack:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise BuildError('another build or UI run is active') from None
            root, revision = ROOT, None
            if args.action in ('debug', 'candidate'):
                revision = subprocess.check_output(['git', 'rev-parse', '--verify', 'HEAD'], cwd=ROOT,
                                                   text=True).strip()
            if args.action == 'candidate':
                root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=work, prefix='.candidate-')))
                args.installed_digest = export_candidate(root, revision)
            return execute(args, root, revision)
    except (BuildError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1


def execute(args, root, revision):
    isolated = root != ROOT
    build_mode = getattr(args, "build_mode", None) or ("release" if args.action == "candidate" else "debug")
    app = root / 'apps/harmony' if isolated else APP
    inputs_dir = app / '.core-inputs' if isolated else INPUTS
    hap = app / HAP.relative_to(APP) if isolated else HAP
    registry_path = root / 'config/cores.json' if isolated else REGISTRY
    built = False
    succeeded = False
    sbom_path = None
    try:
        registry = validate_registry(json.loads(registry_path.read_text(encoding="utf-8")))
        core, build = select_core(registry, args.core, root)
        fixed = core_dir(core, build)
        source = args.core_artifacts.expanduser().resolve() if args.core_artifacts else fixed
        if not args.core_artifacts and not all((source / build[k]).is_file() for k in ('library', 'header')):
            raise BuildError(f'run python3 apps/harmony/build.py prepare --core {args.core} '
                             '--core-artifacts <library-and-header-directory>')
        try:
            payloads, digest = validate_artifacts(build, source, args.allow_unpinned,
                                                 core_id=args.core, root=root)
        except BuildError as error:
            if args.core_artifacts:
                raise
            raise BuildError(f'{error}. Run python3 apps/harmony/build.py prepare --core {args.core} '
                             '--core-artifacts <library-and-header-directory>') from error
        if args.check_only:
            print(f"PASS inputs: {args.core} {digest[:12]}… ({'pinned' if digest == build['artifactSha256'] else 'UNPINNED'})")
            return 0
        if args.action == 'prepare':
            prepare_core(fixed, payloads)
        if args.action in ('debug', 'candidate') and args.module_cache is None:
            args.module_cache = ROOT / 'build/cache/go-mod'
        if args.action != 'prepare' and (args.module_cache is None or not args.module_cache.is_dir()):
            raise BuildError("SBOM requires a Go module cache: supply --module-cache <directory>")
        inputs = {build["library"]: payloads[build["library"]]}
        inputs['core.cmake'] = (
            f'set(PP_CORE_ID "{args.core}")\nset(PP_CORE_LIBRARY "{build["library"]}")\n').encode()
        inputs['inputs.json'] = (json.dumps({
            "coreId": args.core, "familyId": core["familyId"], "revision": core.get("revision"),
            "coreVersion": core["version"], "abi": build["abi"], "librarySha256": digest, "pinned": digest == build["artifactSha256"],
        }, indent=2) + "\n").encode()
        sbom_path = hap.with_name(f"proxypane-{args.core}.spdx.json")
        matches = staged_inputs_match(inputs, inputs_dir)
        staged = stage_library(app, build["library"], payloads[build["library"]])
        stamp = hap.with_suffix('.modules.sha256')
        modules = external_modules_digest(root) if args.action != 'prepare' and not isolated else None
        reuse = (args.dev_incremental and hap.is_file() and sbom_path.is_file() and matches and staged
                 and stamp.is_file() and not stamp.is_symlink() and stamp.read_bytes() == modules.encode())
        if not matches:
            if inputs_dir.is_symlink():
                raise BuildError("staged input directory must not be a symlink")
            # A prepare-only switch must invalidate incremental eligibility as well.
            if args.action == "prepare":
                sbom_path.unlink(missing_ok=True)
            if inputs_dir.exists():
                shutil.rmtree(inputs_dir)
            inputs_dir.mkdir(parents=True)
            for name, data in inputs.items():
                (inputs_dir / name).write_bytes(data)
        if args.action == 'prepare':
            print(f'PASS prepared {fixed.relative_to(ROOT)} and .core-inputs ({digest[:12]})')
            return 0
        cli = shutil.which("devecocli")
        if cli is None:
            raise BuildError("devecocli is required")
        for stale in (hap, sbom_path, stamp):
            stale.unlink(missing_ok=True)
        built = True
        if not reuse:
            subprocess.run([cli, "build", "clean"], cwd=app, check=True)
        subprocess.run([cli, "build", "--modules", "entry", "--build-mode", build_mode], cwd=app, check=True)
        libraries, needed = check_package(hap, registry, args.core, build, payloads[build["library"]])
        try:
            with zipfile.ZipFile(hap) as package:
                packaged_core = package.read(LIBS + build["library"])
                version = check_app_metadata(package.read("module.json"), build_mode)
        except (zipfile.BadZipFile, zlib.error) as error:
            raise BuildError(f"corrupt HAP archive ({error})") from error
        pinned = digest == build["artifactSha256"]
        reviews = sbom.load_reviews(root / "config" / "license-review.json")
        document, problems = sbom.build_document(args.core, core, packaged_core, args.module_cache, reviews,
                                                 pinned=pinned, app_version=version)
        sbom_path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
        if problems:
            raise BuildError(f"SBOM: {len(problems)} dependency license problem(s): {'; '.join(problems)}")
        if modules is not None:
            if external_modules_digest(root) != modules:
                raise BuildError('external modules changed during build, retry')
            stamp.write_text(modules, encoding='ascii')
        if args.action:
            metadata = json.loads(inputs['inputs.json'])
            metadata.update(baseCommit=revision, source='commit' if isolated else 'workspace',
                            incremental=reuse)
            if isolated:
                metadata['installedDependenciesSha256'] = args.installed_digest
            output = publish(args.action, hap, sbom_path, metadata, mode=build_mode)
            print(f'Validated unsigned {args.action} ({build_mode}) output: {output.relative_to(ROOT)}')
        succeeded = True
    except (BuildError, sbom.SbomError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    finally:
        if built and not succeeded:
            # Nothing a later signing step could pick up may survive a failed or interrupted check.
            for output in (hap, sbom_path):
                if output is not None:
                    output.unlink(missing_ok=True)
    label = "PASS package" if pinned else "PASS package (UNPINNED development build, not releasable)"
    if args.dev_incremental:
        label += f" (development only, {'incremental' if reuse else 'clean fallback'}, not releasable)"
    print(f"{label}: core {args.core} ({digest[:12]}…); mode {build_mode}; libraries {', '.join(n[len(LIBS):] for n in libraries)}; "
          f"{BRIDGE} needs {', '.join(needed)}; packaged core matches the input build; "
          f"SBOM {sbom_path.name} ({len(document['packages'])} packages); device runtime NOT RUN")
    return 0


if __name__ == "__main__":
    sys.exit(main())
