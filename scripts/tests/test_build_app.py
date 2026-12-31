"""apps/harmony/build.py must reject every core selection and package that breaks the build rules."""

import contextlib
import fcntl
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("build_app", ROOT / "apps" / "harmony" / "build.py")
build_app = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_app)
BuildError = build_app.BuildError
sbom = build_app.sbom
START = b"0w\xaf\x0c\x92t\x08\x02A\xe1\xc1\x07\xe6\xd6\x18\xe6"
END = b"\xf92C1\x86\x18 r\x00\x82B\x10A\x16\xd8\xf2"


def varint(value):
    out = b""
    while value >= 0x80:
        out += bytes([value & 0x7F | 0x80])
        value >>= 7
    return out + bytes([value])


def buildinfo(lines):
    info = START + "\n".join(lines).encode() + b"\n" + END
    return sbom.MAGIC + bytes([8, 2]) + b"\0" * 16 + varint(8) + b"go1.26.7" + varint(len(info)) + info


def make_elf(soname=None, needed=(), machine=183, duplicate_soname=False, terminate=True, exports=(), payload=b""):
    """Minimal ELF64 LE shared object: one PT_LOAD covering the file, one PT_DYNAMIC, and section
    headers with a .dynsym of `exports`. `payload` is placed 16-byte aligned inside the load."""
    strings = b"\0"
    offsets = {}
    for name in ([soname] if soname else []) + list(needed):
        offsets[name] = len(strings)
        strings += name.encode() + b"\0"
    header_size, phsize = 64, 56
    strtab_offset = header_size + 2 * phsize
    entries = [(5, strtab_offset), (10, len(strings))]
    if soname:
        entries.append((14, offsets[soname]))
        if duplicate_soname:
            entries.append((14, offsets[soname]))
    entries += [(1, offsets[name]) for name in needed]
    if terminate:
        entries.append((0, 0))
    dynamic = b"".join(struct.pack("<qQ", tag, value) for tag, value in entries)
    dynamic_offset = strtab_offset + len(strings)
    body_offset = dynamic_offset + len(dynamic)
    padding = b"\0" * (-body_offset % 16)
    symbol_names = b"\0" + b"".join(name.encode() + b"\0" for name in exports)
    symbols = b"\0" * 24
    position = 1
    for name in exports:
        symbols += struct.pack("<IBBHQQ", position, (1 << 4) | 2, 0, 1, 0x1000, 8)
        position += len(name) + 1
    names_offset = body_offset + len(padding) + len(payload)
    symbols_offset = names_offset + len(symbol_names)
    sections_offset = symbols_offset + len(symbols)
    sections = b"\0" * 64
    sections += struct.pack("<IIQQQQIIQQ", 0, 3, 2, 0, names_offset, len(symbol_names), 0, 0, 1, 0)
    sections += struct.pack("<IIQQQQIIQQ", 0, 11, 2, 0, symbols_offset, len(symbols), 1, 1, 8, 24)
    total = sections_offset + len(sections)
    ident = b"\x7fELF\x02\x01\x01" + b"\0" * 9
    header = ident + struct.pack("<HHIQQQIHHHHHH", 3, machine, 1, 0, header_size, sections_offset, 0, header_size,
                                 phsize, 2, 64, 3, 0)
    load = struct.pack("<IIQQQQQQ", 1, 5, 0, 0, 0, total, total, 0x1000)
    dyn = struct.pack("<IIQQQQQQ", 2, 6, dynamic_offset, dynamic_offset, dynamic_offset, len(dynamic),
                      len(dynamic), 8)
    return header + load + dyn + strings + dynamic + padding + payload + symbol_names + symbols + sections


ABI = ["typedef int32_t (*pp_box_protect_fn)(int32_t fd);", "extern int32_t PpBoxStart(void);"]
EXPORTS = ("PpBoxStart",)
REGISTRY = {"schemaVersion": 1, "cores": [
    {"id": "sing-box", "familyId": "sing-box",
     "build": {"library": "libppsingbox.so", "header": "libppsingbox.h", "abi": "pp-box-0",
               "abiDeclarations": ABI, "artifactSha256": "0" * 64}},
    {"id": "other", "familyId": "clash",
     "build": {"library": "libother.so", "header": "libother.h", "abi": "x",
               "abiDeclarations": ["extern int32_t Other(void);"], "artifactSha256": "0" * 64}},
    {"id": "mihomo", "familyId": "clash"},
]}
SINGBOX = REGISTRY["cores"][0]["build"]


MODULE = {"app": {"versionName": "0.9.7", "debug": True}, "module": {"name": "entry", "extensionAbilities": [{"name": "VpnAbility", "type": "vpn", "exported": False}]}}


def make_hap(libraries, module=None):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as package:
        for name, data in libraries.items():
            package.writestr(build_app.LIBS + name, data)
        package.writestr("module.json", json.dumps(MODULE if module is None else module))
    buffer.seek(0)
    return buffer


class ElfDynamic(unittest.TestCase):
    def test_reads_soname_and_needed(self):
        self.assertEqual(build_app.elf_dynamic(make_elf("liba.so", ["libb.so", "libc.so"])),
                         ("liba.so", ["libb.so", "libc.so"]))

    def test_rejects_malformed(self):
        for elf in (b"not an elf", make_elf("liba.so", machine=62), make_elf("liba.so", duplicate_soname=True),
                    make_elf("liba.so", terminate=False), make_elf("liba.so")[:100]):
            with self.assertRaises(BuildError):
                build_app.elf_dynamic(elf)

    def test_exports_and_load_digest(self):
        elf = make_elf("liba.so", exports=("Foo", "Bar"))
        self.assertEqual(build_app.elf_exports(elf), {"Foo", "Bar"})
        stripped = bytearray(elf)
        stripped[40:48] = struct.pack("<Q", 1234)  # strip rewrites only the section-table fields
        stripped[60:62] = struct.pack("<H", 9)
        self.assertEqual(build_app.load_digest(bytes(stripped)), build_app.load_digest(elf))
        changed = bytearray(elf)
        changed[200] ^= 1
        self.assertNotEqual(build_app.load_digest(bytes(changed)), build_app.load_digest(elf))


class Registry(unittest.TestCase):
    def test_accepts_valid(self):
        build_app.validate_registry(json.loads(json.dumps(REGISTRY)))

    def test_rejects_invalid(self):
        def variant(change):
            registry = json.loads(json.dumps(REGISTRY))
            change(registry)
            return registry
        cases = {
            "schemaVersion": variant(lambda r: r.update(schemaVersion=2)),
            "duplicate core id": variant(lambda r: r["cores"].append({"id": "sing-box"})),
            "lacks artifactSha256": variant(lambda r: r["cores"][0]["build"].pop("artifactSha256")),
            "not unique": variant(lambda r: r["cores"][1]["build"].update(library="libppsingbox.so")),
            "invalid or": variant(lambda r: r["cores"][0]["build"].update(library="../x.so")),
            "declares no ABI": variant(lambda r: r["cores"][0]["build"].update(abiDeclarations=[])),
            "only typedefs": variant(lambda r: r["cores"][0]["build"].update(abiDeclarations=ABI[:1])),
            "not a SHA-256": variant(lambda r: r["cores"][0]["build"].update(artifactSha256="abc")),
            "has no id": variant(lambda r: r["cores"].append({})),
        }
        for label, registry in cases.items():
            with self.subTest(label), self.assertRaises(BuildError):
                build_app.validate_registry(registry)


class SelectAndValidate(unittest.TestCase):
    def test_core_selection(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(build_app, "ROOT", Path(directory)):
            for core, message in (("clash", "unknown core"), ("nope", "unknown core"), ("mihomo", "no build adapter"),
                                  ("sing-box", "no native adapter")):
                with self.assertRaisesRegex(BuildError, message):
                    build_app.select_core(REGISTRY, core)
            adapter = Path(directory) / "native/cores/sing-box/core_adapter.cpp"
            adapter.parent.mkdir(parents=True)
            adapter.write_text("// adapter\n")
            entry, build = build_app.select_core(REGISTRY, "sing-box")
            self.assertEqual(build["library"], "libppsingbox.so")

    def test_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "libppsingbox.h").write_text("\n".join(ABI) + "\n")
            (folder / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so", exports=EXPORTS))
            with self.assertRaisesRegex(BuildError, "not the pinned"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=False)
            build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so"))
            with self.assertRaisesRegex(BuildError, "does not export"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.so").write_bytes(make_elf("libwrong.so", exports=EXPORTS))
            with self.assertRaisesRegex(BuildError, "SONAME"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so", exports=EXPORTS))
            for header in ("extern int32_t Other(void);\n", "/*\n" + "\n".join(ABI) + "\n*/\n",
                           "".join(f"// {line}\n" for line in ABI)):
                (folder / "libppsingbox.h").write_text(header)
                with self.assertRaisesRegex(BuildError, "ABI"):
                    build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.h").unlink()
            with self.assertRaisesRegex(BuildError, "missing core input"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)


CORE = make_elf("libppsingbox.so", exports=EXPORTS)


class Package(unittest.TestCase):
    def libraries(self, bridge_needed, extra=None, core=CORE, bridge_payload=b""):
        libraries = {build_app.BRIDGE: make_elf(build_app.BRIDGE, bridge_needed, payload=bridge_payload),
                     "libppsingbox.so": core, build_app.RUNTIME: make_elf(build_app.RUNTIME)}
        libraries.update(extra or {})
        return make_hap(libraries)

    def check(self, hap):
        return build_app.check_package(hap, REGISTRY, "sing-box", SINGBOX, CORE)

    def test_accepts_selected_core_only(self):
        self.check(self.libraries(["libace_napi.z.so", build_app.RUNTIME]))

    def test_rejects_extra_library(self):
        with self.assertRaisesRegex(BuildError, "HAP libraries"):
            self.check(self.libraries(["libppsingbox.so"], {"libother.so": make_elf("libother.so")}))

    def test_rejects_eager_core_dependency(self):
        for name in ("libppsingbox.so", "libother.so", "./libppsingbox.so"):
            with self.subTest(name=name), self.assertRaisesRegex(BuildError, "loads cores eagerly"):
                self.check(self.libraries([name]))
        with self.assertRaisesRegex(BuildError, "loads cores eagerly"):
            self.check(self.libraries([build_app.RUNTIME], {
                build_app.RUNTIME: make_elf(build_app.RUNTIME, ["libppsingbox.so"])}))

    def test_library_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp)
            library = "libppsingbox.so"
            self.assertFalse(build_app.stage_library(app, library, CORE))
            self.assertTrue(build_app.stage_library(app, library, CORE))
            dest = app / "entry" / build_app.LIBS / library
            dest.unlink()
            dest.symlink_to(app / "outside")
            with self.assertRaisesRegex(BuildError, "linked native"):
                build_app.stage_library(app, library, CORE)

    def test_rejects_core_linked_into_the_bridge(self):
        with self.assertRaisesRegex(BuildError, "embeds a Go runtime"):
            self.check(self.libraries(["libppsingbox.so"], bridge_payload=buildinfo(["path\tx"])))

    def test_module_config(self):
        libraries = {build_app.BRIDGE: make_elf(build_app.BRIDGE, []), "libppsingbox.so": CORE,
                     build_app.RUNTIME: make_elf(build_app.RUNTIME)}
        vpn = {"name": "VpnAbility", "type": "vpn", "exported": False}
        backup = {"name": "EntryBackupAbility", "type": "backup", "exported": False}
        cases = {
            "backup Extension": [vpn, backup],
            "exactly one unexported VPN": [],
            "exactly one unexported VPN ": [dict(vpn, exported=True)],
            "exactly one unexported VPN  ": [vpn, dict(vpn, name="Other")],
        }
        for message, extensions in cases.items():
            with self.subTest(message), self.assertRaisesRegex(BuildError, message.strip()):
                self.check(make_hap(libraries, {"module": {"extensionAbilities": extensions}}))
        with self.assertRaisesRegex(BuildError, "not a module configuration"):
            self.check(make_hap(libraries, {}))

    def test_app_metadata_debug_flag_and_version(self):
        self.assertEqual(
            build_app.check_app_metadata(json.dumps({"app": {"versionName": "0.9.7", "debug": True}}), "debug"),
            "0.9.7",
        )
        self.assertEqual(
            build_app.check_app_metadata(json.dumps({"app": {"versionName": "0.9.7", "debug": False}}), "release"),
            "0.9.7",
        )
        for mode, app_meta, pattern in (
            ("release", {"versionName": "0.9.7", "debug": True}, "app.debug"),
            ("debug", {"versionName": "0.9.7", "debug": False}, "app.debug"),
            ("release", {"versionName": "0.9.7"}, "app.debug"),
            ("release", {"versionName": "0.9.7", "debug": 0}, "app.debug"),
            ("debug", {"versionName": "0.9.7", "debug": 1}, "app.debug"),
            ("debug", {"versionName": "  ", "debug": True}, "versionName"),
            ("debug", {"debug": True}, "versionName"),
        ):
            with self.subTest(mode=mode, app_meta=app_meta), self.assertRaisesRegex(BuildError, pattern):
                build_app.check_app_metadata(json.dumps({"app": app_meta}), mode)
        with self.assertRaisesRegex(BuildError, "lacks app object"):
            build_app.check_app_metadata(json.dumps({"app": []}), "debug")
        with self.assertRaisesRegex(BuildError, "not valid JSON"):
            build_app.check_app_metadata("{", "debug")
        for raw_root in ("[]", "null", "123"):
            with self.subTest(raw_root=raw_root), self.assertRaisesRegex(BuildError, "not a JSON object"):
                build_app.check_app_metadata(raw_root, "debug")

    def test_rejects_a_packaged_core_other_than_the_input(self):
        other = make_elf("libppsingbox.so", exports=EXPORTS, payload=b"another build")
        with self.assertRaisesRegex(BuildError, "not the input build"):
            self.check(self.libraries(["libppsingbox.so"], core=other))


MIT = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software"
GPL2_ONLY = "GNU GENERAL PUBLIC LICENSE Version 2, June 1991 ... END OF TERMS AND CONDITIONS"


class Main(unittest.TestCase):
    """build.py main() end to end with a fake DevEco CLI that packages prepared libraries."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        base = Path(self.directory.name)
        (base / "root/native/cores/sing-box").mkdir(parents=True)
        (base / "root/native/cores/sing-box/core_adapter.cpp").write_text("// adapter\n")
        self.cache = base / "cache"
        module = self.cache / "example.com/m@v1.0.0"
        module.mkdir(parents=True)
        (module / "LICENSE").write_text(MIT)
        checksum = sbom.module_hash(module, "example.com/m@v1.0.0")
        self.review(module, checksum)
        self.core = make_elf("libppsingbox.so", exports=EXPORTS, payload=buildinfo(
            ["path\tcommand-line-arguments", f"dep\texample.com/m\tv1.0.0\t{checksum}"]))
        self.artifacts = base / "artifacts"
        self.artifacts.mkdir()
        (self.artifacts / "libppsingbox.so").write_bytes(self.core)
        (self.artifacts / "libppsingbox.h").write_text("\n".join(ABI) + "\n")
        registry = json.loads(json.dumps(REGISTRY))
        registry["cores"][0]["build"]["artifactSha256"] = hashlib.sha256(self.core).hexdigest()
        registry["cores"][0]["build"]["goModule"] = "example.com/core"
        registry["cores"][0].update(version="v1", license="GPL-3.0-or-later")
        self.registry = base / "cores.json"
        self.registry.write_text(json.dumps(registry))
        self.hap = base / "app/entry/build/default/outputs/default/entry-default-unsigned.hap"
        self.packaged = {build_app.BRIDGE: make_elf(build_app.BRIDGE, []),
                         build_app.RUNTIME: make_elf(build_app.RUNTIME)}
        self.builds = self.cleans = 0
        self.last_build_mode = None
        self.override_debug = None
        patches = [mock.patch.object(build_app, "ROOT", base / "root"), mock.patch.object(build_app, "APP", base / "app"),
                   mock.patch.object(build_app, "REGISTRY", self.registry),
                   mock.patch.object(build_app, "INPUTS", base / "app/.core-inputs"),
                   mock.patch.object(build_app, "HAP", self.hap),
                   mock.patch.object(build_app.shutil, "which", return_value="devecocli"),
                   mock.patch.object(build_app.subprocess, "run", side_effect=self.fake_cli)]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        self.addCleanup(self.directory.cleanup)

    def review(self, module, checksum):
        spdx, name, digest = sbom.module_license(self.cache, "example.com/m", "v1.0.0", checksum)
        path = Path(self.directory.name) / "root/config/license-review.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"schemaVersion": 1, "modules": [
            {"module": "example.com/m", "version": "v1.0.0", "goSum": checksum, "licenseFile": name,
             "licenseSha256": digest, "license": spdx}]}))

    def fake_cli(self, command, cwd=None, **_):
        if 'clean' in command:
            self.cleans += 1
        if "--modules" in command:
            self.builds += 1
            mode = command[command.index("--build-mode") + 1]
            self.last_build_mode = mode
            app_dir = Path(cwd) if cwd else build_app.APP
            hap_path = app_dir / build_app.HAP.relative_to(build_app.APP)
            hap_path.parent.mkdir(parents=True, exist_ok=True)
            # Like the real build, package the core library that build.py staged.
            staged = app_dir / ".core-inputs" / "libppsingbox.so"
            core = (staged if staged.is_file() else build_app.INPUTS / "libppsingbox.so").read_bytes()
            module = json.loads(json.dumps(MODULE))
            module["app"]["debug"] = (mode == "debug") if self.override_debug is None else self.override_debug
            hap_path.write_bytes(make_hap({"libppsingbox.so": core, **self.packaged}, module=module).getvalue())
        return subprocess.CompletedProcess(command, 0)

    def run_main(self, *extra, cache=True):
        argv = ["--core", "sing-box", "--core-artifacts", str(self.artifacts), *extra]
        if cache:
            argv += ["--module-cache", str(self.cache)]
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = build_app.main(argv)
        return code, out.getvalue() + err.getvalue()

    def sbom_path(self):
        return self.hap.with_name("proxypane-sing-box.spdx.json")

    def test_prepare_without_cli_or_cache_and_read_only_lookup(self):
        fixed = build_app.ROOT / 'build/cores/sing-box'
        with mock.patch.object(build_app.shutil, 'which', return_value=None):
            self.assertEqual(self.run_main('--check-only', cache=False)[0], 0)
            self.assertFalse(fixed.exists() or build_app.INPUTS.exists())
            code, output = self.run_main('prepare', cache=False)
            self.assertEqual(code, 0, output)
            self.assertEqual({p.name for p in build_app.INPUTS.iterdir()},
                             {'core.cmake', 'inputs.json', 'libppsingbox.so'})
            self.assertEqual(self.builds + self.cleans, 0)
            self.assertEqual(build_app.main(['--core', 'sing-box', '--check-only']), 0)
            original = next(fixed.glob('*/libppsingbox.so'))
            self.assertEqual(original.read_bytes(), self.core)
            (self.artifacts / original.name).write_bytes(b'broken')
            self.assertEqual(self.run_main('prepare', cache=False)[0], 1)
            self.assertEqual(original.read_bytes(), self.core)

    def test_lock_blocks_writes_but_not_read_only_checks(self):
        work = build_app.ROOT / 'build'
        work.mkdir(exist_ok=True)
        with (work / '.ui-run.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.run_main('prepare')[0], 1)
            self.assertEqual(self.run_main('--check-only')[0], 0)
        self.assertFalse(build_app.INPUTS.exists())

    def test_debug_manifest_and_failed_rebuild(self):
        with mock.patch.object(build_app.subprocess, 'check_output', return_value='a' * 40):
            self.assertEqual(self.run_main('prepare')[0], 0)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(build_app.main(['debug', '--core', 'sing-box',
                                                 '--module-cache', str(self.cache)]), 0)
            output = build_app.ROOT / 'build/debug'
            before = {p.name: p.read_bytes() for p in output.iterdir()}
            record = json.loads(before['manifest.json'])
            self.assertEqual(record['purpose'], 'debug')
            self.assertEqual(record['source'], 'workspace')
            for name in (self.hap.name, self.sbom_path().name):
                self.assertEqual(record['files'][name], hashlib.sha256(before[name]).hexdigest())
            self.packaged['unexpected.so'] = make_elf('unexpected.so')
            self.assertEqual(self.run_main('debug')[0], 1)
            self.assertEqual(before, {p.name: p.read_bytes() for p in output.iterdir()})

    def test_interrupted_candidate_replacement_restores_original(self):
        work = build_app.ROOT / 'build'
        work.mkdir()
        self.hap.parent.mkdir(parents=True)
        self.hap.write_bytes(b'first')
        self.sbom_path().write_text('{}')
        current = build_app.publish('candidate', self.hap, self.sbom_path(), {})
        self.hap.write_bytes(b'second')
        rename = Path.rename

        def interrupt(source, destination):
            if source.name == 'new':
                raise KeyboardInterrupt
            return rename(source, destination)

        with mock.patch.object(Path, 'rename', interrupt), self.assertRaises(KeyboardInterrupt):
            build_app.publish('candidate', self.hap, self.sbom_path(), {})
        self.assertEqual(current.read_bytes(), b'first')
        self.assertEqual(build_app.publish('candidate', self.hap, self.sbom_path(), {}).read_bytes(), b'second')

    def test_missing_fixed_input_suggests_prepare_without_building(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(build_app.main(['--core', 'sing-box', '--check-only']), 1)
        self.assertIn('prepare --core sing-box --core-artifacts', err.getvalue())
        self.assertEqual(self.cleans + self.builds, 0)

    def test_publication_preserves_unmanaged_files(self):
        target = build_app.ROOT / 'build/debug'
        target.mkdir(parents=True)
        (target / '.keep').touch()
        with mock.patch.object(build_app.subprocess, 'check_output', return_value='a' * 40):
            self.assertEqual(self.run_main('debug')[0], 1)
        self.assertTrue((target / '.keep').is_file())

    def candidate_snapshot(self):
        snapshot = Path(self.directory.name) / 'snapshot'
        (snapshot / 'apps/harmony').mkdir(parents=True)
        build_app.APP.mkdir(exist_ok=True)
        for name in ('build.py', 'sbom.py'):
            (build_app.APP / name).write_text('original')
            (snapshot / 'apps/harmony' / name).write_text('original')
        config = snapshot / 'apps/harmony/hvigor/hvigor-config.json5'
        config.parent.mkdir()
        config.write_text('{"execution": {"daemon": true, "parallel": false}}')
        return snapshot

    def test_daemon_override_rejects_links_and_invalid_config(self):
        root = self.candidate_snapshot()
        config = root / 'apps/harmony/hvigor/hvigor-config.json5'
        original = config.read_bytes()
        external = root.parent / 'external.json5'
        config.rename(external)
        config.symlink_to(external)
        with self.assertRaisesRegex(ValueError, 'linked'):
            build_app.disable_snapshot_daemon(root)
        self.assertEqual(external.read_bytes(), original)
        config.unlink()
        for text in ('{}', '{"execution":true}', 'malformed'):
            config.write_text(text)
            with self.assertRaises(ValueError):
                build_app.disable_snapshot_daemon(root)
            self.assertEqual(config.read_text(), text)

    def test_candidate_rejects_modified_tools(self):
        snapshot = self.candidate_snapshot()
        with mock.patch.object(build_app.subprocess, 'run'):
            for name in ('build.py', 'sbom.py'):
                (build_app.APP / name).write_text('changed')
                with self.assertRaisesRegex(build_app.BuildError, 'differs from HEAD'):
                    build_app.export_candidate(snapshot, 'abc')
                (build_app.APP / name).write_text('original')

    def test_candidate_identifies_copied_dependencies(self):
        snapshot = self.candidate_snapshot()
        for folder in ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules'):
            (build_app.APP / folder).mkdir(parents=True)
        with mock.patch.object(build_app.subprocess, 'run'):
            dep = build_app.APP / 'oh_modules/module'
            dep.write_text('first')
            before = build_app.export_candidate(snapshot, 'abc')
            config = snapshot / 'apps/harmony/hvigor/hvigor-config.json5'
            self.assertEqual(json.loads(config.read_text())['execution'], {'daemon': False, 'parallel': False})
            for folder in ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules'):
                build_app.shutil.rmtree(snapshot / 'apps/harmony' / folder)
            dep.write_text('second')
            self.assertNotEqual(before, build_app.export_candidate(snapshot, 'abc'))

    def test_candidate_refuses_uncommitted_dependency_declarations(self):
        snapshot = self.candidate_snapshot()
        build_app.APP.mkdir(exist_ok=True)
        (build_app.APP / 'oh-package-lock.json5').write_text('{}')
        with mock.patch.object(build_app.subprocess, 'run'):
            with self.assertRaisesRegex(build_app.BuildError, 'differ from HEAD'):
                build_app.export_candidate(snapshot, 'abc')

    def test_candidate_export_uses_commit_and_rejects_external_dependency(self):
        snapshot = self.candidate_snapshot()
        for folder in ('oh_modules', 'entry/oh_modules', 'vpn/oh_modules'):
            (build_app.APP / folder).mkdir(parents=True)
        (build_app.APP / 'oh_modules/external').symlink_to(self.cache)
        with mock.patch.object(build_app.subprocess, 'run') as run:
            with self.assertRaisesRegex(build_app.BuildError, 'outside snapshot'):
                build_app.export_candidate(snapshot, 'abc')
            self.assertEqual(run.call_args_list[0].args[0][:3], ['git', 'archive', 'abc'])

    def _mock_export_candidate(self, root, _revision):
        for rel in ("config/cores.json", "config/license-review.json", "native/cores/sing-box/core_adapter.cpp"):
            dest = root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            src = self.registry if rel == "config/cores.json" else build_app.ROOT / rel
            dest.write_bytes(src.read_bytes())
        return "d" * 64

    def test_candidate_defaults_to_release_mode_and_rejects_debug_hap(self):
        with mock.patch.object(build_app.subprocess, 'check_output', return_value='b' * 40), \
                mock.patch.object(build_app, 'export_candidate', side_effect=self._mock_export_candidate):
            self.assertEqual(self.run_main('prepare')[0], 0)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = build_app.main(['candidate', '--core', 'sing-box', '--module-cache', str(self.cache)])
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())
            self.assertEqual(self.last_build_mode, 'release')
            self.assertIn('mode release;', out.getvalue())
            output = build_app.ROOT / 'build/candidate'
            before = {p.name: p.read_bytes() for p in output.iterdir()}
            record = json.loads(before['manifest.json'])
            self.assertEqual(record['purpose'], 'candidate')
            self.assertEqual(record['source'], 'commit')
            self.assertEqual(record['mode'], 'release')

            self.override_debug = True
            err = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = build_app.main(['candidate', '--core', 'sing-box', '--module-cache', str(self.cache)])
            self.assertEqual(code, 1)
            self.assertIn('app.debug', err.getvalue())
            self.assertEqual(before, {p.name: p.read_bytes() for p in output.iterdir()})

    def test_candidate_allows_explicit_debug_mode(self):
        with mock.patch.object(build_app.subprocess, 'check_output', return_value='c' * 40), \
                mock.patch.object(build_app, 'export_candidate', side_effect=self._mock_export_candidate):
            self.assertEqual(self.run_main('prepare')[0], 0)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = build_app.main(['candidate', '--core', 'sing-box', '--build-mode', 'debug',
                                       '--module-cache', str(self.cache)])
            self.assertEqual(code, 0, out.getvalue() + err.getvalue())
            self.assertEqual(self.last_build_mode, 'debug')
            record = json.loads((build_app.ROOT / 'build/candidate/manifest.json').read_bytes())
            self.assertEqual(record['mode'], 'debug')

    def test_candidate_debug_to_release_migration_and_rollback(self):
        with mock.patch.object(build_app.subprocess, 'check_output', return_value='d' * 40), \
                mock.patch.object(build_app, 'export_candidate', side_effect=self._mock_export_candidate):
            self.assertEqual(self.run_main('prepare')[0], 0)
            with contextlib.redirect_stdout(io.StringIO()):
                code = build_app.main(['candidate', '--core', 'sing-box', '--build-mode', 'debug',
                                       '--module-cache', str(self.cache)])
            self.assertEqual(code, 0)
            output = build_app.ROOT / 'build/candidate'
            debug_files = {p.name: p.read_bytes() for p in output.iterdir()}
            self.assertEqual(json.loads(debug_files['manifest.json'])['mode'], 'debug')

            self.override_debug = True
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = build_app.main(['candidate', '--core', 'sing-box', '--module-cache', str(self.cache)])
            self.assertEqual(code, 1)
            self.assertEqual(debug_files, {p.name: p.read_bytes() for p in output.iterdir()})

            self.override_debug = None
            with contextlib.redirect_stdout(io.StringIO()):
                code = build_app.main(['candidate', '--core', 'sing-box', '--module-cache', str(self.cache)])
            self.assertEqual(code, 0)
            release_files = {p.name: p.read_bytes() for p in output.iterdir()}
            manifest = json.loads(release_files['manifest.json'])
            self.assertEqual(manifest['mode'], 'release')
            for name in (self.hap.name, self.sbom_path().name):
                self.assertEqual(manifest['files'][name], hashlib.sha256(release_files[name]).hexdigest())
            with zipfile.ZipFile(output / self.hap.name) as package:
                self.assertIs(json.loads(package.read('module.json'))['app']['debug'], False)

    def test_build_mode_cli_validation(self):
        for argv in (
            ['prepare', '--core', 'sing-box', '--build-mode', 'release'],
            ['debug', '--core', 'sing-box', '--build-mode', 'release'],
            ['debug', '--core', 'sing-box', '--build-mode', 'debug'],
            ['--core', 'sing-box', '--build-mode', 'release'],
            ['--core', 'sing-box', '--build-mode', 'debug'],
            ['--core', 'sing-box', '--check-only', '--build-mode', 'release'],
            ['--core', 'sing-box', '--dev-incremental', '--build-mode', 'release'],
        ):
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as cm:
                build_app.main(argv)
            self.assertEqual(cm.exception.code, 2)

    def test_pinned_build_passes_with_sbom(self):
        code, output = self.run_main()
        self.assertEqual(code, 0, output)
        self.assertRegex(output, r"^PASS package: core sing-box")
        self.assertTrue(self.hap.exists() and self.sbom_path().exists())
        inputs = json.loads((build_app.INPUTS / "inputs.json").read_text())
        self.assertTrue(inputs["pinned"])
        packages = {p["SPDXID"]: p for p in json.loads(self.sbom_path().read_text())["packages"]}
        self.assertEqual(packages["SPDXRef-proxypane"]["versionInfo"], "0.9.7")
        self.assertEqual(packages["SPDXRef-core"]["name"], "example.com/core")
        self.assertIn(inputs["librarySha256"], packages["SPDXRef-core"]["comment"])

    def test_developer_incremental_keeps_inputs_but_repackages(self):
        self.assertIn('clean fallback', self.run_main('--dev-incremental')[1])
        mtimes = {p: p.stat().st_mtime_ns for p in build_app.INPUTS.iterdir()}
        code, message = self.run_main('--dev-incremental')
        self.assertEqual(code, 0, message)
        self.assertIn('incremental, not releasable', message)
        self.assertEqual((self.cleans, self.builds), (1, 2))
        self.assertEqual(mtimes, {p: p.stat().st_mtime_ns for p in build_app.INPUTS.iterdir()})
        self.assertEqual(self.run_main()[0], 0)
        self.assertEqual((self.cleans, self.builds), (2, 3))

    def test_incremental_tracks_external_module_content_and_paths(self):
        def build(clean):
            before = self.cleans
            code, message = self.run_main('--dev-incremental')
            self.assertEqual(code, 0, message)
            self.assertEqual(self.cleans - before, int(clean), message)

        build(True)
        for relative in ('contract/Policy.ts', 'profile-store/harmony/Store.ets'):
            source = build_app.ROOT / 'modules' / relative
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_text('one')
            build(True)
            source.touch()
            build(False)
            source.write_text('two')
            build(True)
            source = source.rename(source.with_name('New' + source.name))
            build(True)
            source.unlink()
            build(True)
        generated = build_app.ROOT / 'modules/contract/build/cache'
        generated.mkdir(parents=True)
        (generated / 'output.ts').write_text('generated')
        (generated.parents[1] / 'BuildProfile.ets').write_text('generated')
        build(False)

    def test_module_stamp_requires_stable_successful_build(self):
        self.assertEqual(self.run_main('--dev-incremental')[0], 0)
        stamp = self.hap.with_suffix('.modules.sha256')
        stamp.unlink()
        self.assertIn('clean fallback', self.run_main('--dev-incremental')[1])
        with mock.patch.object(build_app, 'external_modules_digest',
                               side_effect=[stamp.read_text(), 'changed']):
            self.assertEqual(self.run_main('--dev-incremental')[0], 1)
        self.assertFalse(stamp.exists())
        self.assertFalse(self.hap.exists())
        self.assertIn('clean fallback', self.run_main('--dev-incremental')[1])

    def test_developer_incremental_falls_back_on_input_drift_or_missing_output(self):
        self.assertEqual(self.run_main()[0], 0)
        checksum = sbom.module_hash(self.cache / "example.com/m@v1.0.0", "example.com/m@v1.0.0")
        (self.artifacts / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so", exports=EXPORTS, payload=buildinfo(
            ["path\tcommand-line-arguments", f"dep\texample.com/m\tv1.0.0\t{checksum}", "build\tdrift=1"])))
        self.assertIn('clean fallback', self.run_main('--allow-unpinned', '--dev-incremental')[1])
        (build_app.INPUTS / 'other-core.so').write_bytes(b'stale')
        self.assertIn('clean fallback', self.run_main('--allow-unpinned', '--dev-incremental')[1])
        self.assertFalse((build_app.INPUTS / 'other-core.so').exists())
        self.sbom_path().unlink()
        self.assertIn('clean fallback', self.run_main('--allow-unpinned', '--dev-incremental')[1])
        self.assertEqual((self.cleans, self.builds), (4, 4))

    def test_external_header_not_staged_and_stale_header_removed(self):
        code, output = self.run_main()
        self.assertEqual(code, 0, output)
        self.assertFalse((build_app.INPUTS / "libppsingbox.h").exists())
        (build_app.INPUTS / "libppsingbox.h").write_text("// stale external header\n")
        code, output = self.run_main("--dev-incremental")
        self.assertEqual(code, 0, output)
        self.assertIn("clean fallback", output)
        self.assertFalse((build_app.INPUTS / "libppsingbox.h").exists())

    def test_developer_incremental_does_not_accept_stale_or_broken_outputs(self):
        self.assertEqual(self.run_main()[0], 0)
        with mock.patch.object(build_app.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
            self.assertEqual(self.run_main('--dev-incremental')[0], 1)
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())
        self.assertEqual(self.run_main()[0], 0)
        self.packaged['unexpected.so'] = make_elf('unexpected.so')
        self.assertEqual(self.run_main('--dev-incremental')[0], 1)
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())

    def test_unpinned_needs_the_flag_and_is_labelled(self):
        checksum = sbom.module_hash(self.cache / "example.com/m@v1.0.0", "example.com/m@v1.0.0")
        (self.artifacts / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so", exports=EXPORTS, payload=buildinfo(
            ["path\tcommand-line-arguments", f"dep\texample.com/m\tv1.0.0\t{checksum}", "build\tunpinned=1"])))
        code, output = self.run_main()
        self.assertEqual((code, self.builds), (1, 0), output)
        self.assertIn("not the pinned", output)
        code, output = self.run_main("--allow-unpinned")
        self.assertEqual(code, 0, output)
        self.assertIn("UNPINNED development build, not releasable", output)
        self.assertNotRegex(output, r"^PASS package: ")
        doc = json.loads(self.sbom_path().read_text())
        by_id = {pkg["SPDXID"]: pkg for pkg in doc["packages"]}
        self.assertEqual(by_id["SPDXRef-core"]["versionInfo"], "UNPINNED")
        self.assertEqual(by_id["SPDXRef-core"]["downloadLocation"], "NOASSERTION")
        self.assertEqual(by_id["SPDXRef-core"]["licenseDeclared"], "NOASSERTION")
        self.assertIn("UNPINNED development build (not releasable)", by_id["SPDXRef-core"]["comment"])
        self.assertIn("UNPINNED", by_id["SPDXRef-go-runtime"]["comment"])

    def test_license_problem_fails_and_removes_outputs(self):
        (self.cache / "example.com/m@v1.0.0/LICENSE").write_text(GPL2_ONLY)
        code, output = self.run_main()
        self.assertEqual(code, 1, output)
        self.assertIn("go.sum hash", output)  # the cache changed under the recorded hash
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())

    def test_incompatible_license_fails_and_removes_outputs(self):
        module = self.cache / "example.com/m@v1.0.0"
        (module / "LICENSE").write_text(GPL2_ONLY)
        checksum = sbom.module_hash(module, "example.com/m@v1.0.0")  # consistent cache: only the license is wrong
        self.review(module, checksum)  # even a reviewed entry cannot pass an incompatible license
        core = make_elf("libppsingbox.so", exports=EXPORTS, payload=buildinfo(
            ["path\tcommand-line-arguments", f"dep\texample.com/m\tv1.0.0\t{checksum}"]))
        (self.artifacts / "libppsingbox.so").write_bytes(core)
        registry = json.loads(self.registry.read_text())
        registry["cores"][0]["build"]["artifactSha256"] = hashlib.sha256(core).hexdigest()
        self.registry.write_text(json.dumps(registry))
        code, output = self.run_main()
        self.assertEqual(code, 1, output)
        self.assertIn("GPL-2.0-only", output)
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())

    def test_package_problem_fails_and_removes_outputs(self):
        self.packaged["libother.so"] = make_elf("libother.so")
        code, output = self.run_main()
        self.assertEqual(code, 1, output)
        self.assertIn("HAP libraries", output)
        self.assertFalse(self.hap.exists())

    def test_corrupt_hap_archive_fails_and_removes_outputs(self):
        def write_corrupt_hap(command, **_):
            if "--modules" in command:
                self.hap.parent.mkdir(parents=True, exist_ok=True)
                self.hap.write_bytes(b"not a zip archive")
                self.sbom_path().write_text("{}")
            return subprocess.CompletedProcess(command, 0)

        with mock.patch.object(build_app.subprocess, "run", side_effect=write_corrupt_hap):
            code, output = self.run_main()
        self.assertEqual(code, 1, output)
        self.assertIn("corrupt HAP archive", output)
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())

    def test_interrupt_during_check_removes_outputs(self):
        with mock.patch.object(build_app, "check_package", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.run_main()
        self.assertFalse(self.hap.exists() or self.sbom_path().exists())

    def test_build_uses_go_module_cache_unless_explicit(self):
        with mock.patch.object(subprocess, 'check_output', side_effect=['a' * 40, f'{self.cache}\n']) as query:
            code, output = self.run_main('debug', cache=False)
            self.assertEqual(code, 0, output)
            self.assertEqual(query.call_args.args[0], ['go', 'env', 'GOMODCACHE'])
            self.assertEqual(query.call_args.kwargs['env']['GOTOOLCHAIN'], 'local')
            self.assertEqual(query.call_args.kwargs['env']['GOPROXY'], 'off')
            query.reset_mock()
            code, output = self.run_main()
            self.assertEqual(code, 0, output)
            query.assert_not_called()

    def test_build_requires_module_cache_and_adapter(self):
        with mock.patch.object(subprocess, 'check_output', side_effect=FileNotFoundError('go')):
            code, output = self.run_main(cache=False)
        self.assertEqual((code, self.builds), (1, 0), output)
        self.assertIn('--module-cache', output)
        for value in ('', 'relative', str(self.cache / 'absent')):
            with self.subTest(value=value), mock.patch.object(subprocess, 'check_output', return_value=value):
                code, output = self.run_main(cache=False)
                self.assertEqual((code, self.builds), (1, 0), output)
                self.assertIn('--module-cache', output)
        (build_app.ROOT / "native/cores/sing-box/core_adapter.cpp").unlink()
        code, output = self.run_main()
        self.assertEqual((code, self.builds), (1, 0), output)
        self.assertIn("no native adapter", output)

    def test_invalid_registry_fails_cleanly(self):
        self.registry.write_text(json.dumps({"schemaVersion": 1, "cores": [{"id": "sing-box", "build": {}}]}))
        code, output = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("FAIL: config/cores.json", output)


class CoreBuildScriptConsistencyTests(unittest.TestCase):
    def test_cores_json_matches_build_box_script(self):
        registry = json.loads((ROOT / "config" / "cores.json").read_text(encoding="utf-8"))
        core = next(c for c in registry["cores"] if c["id"] == "sing-box")
        build = core["build"]
        producer_rel = build["producer"]
        self.assertEqual(producer_rel, "native/cores/sing-box/build_box.py")
        producer_path = ROOT / producer_rel
        self.assertTrue(producer_path.is_file())
        spec = importlib.util.spec_from_file_location("build_box", producer_path)
        build_box = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(build_box)
        self.assertEqual(build_box.toolchain.GO_COMMIT, build["toolchain"]["ohosGoCommit"])
        self.assertEqual(build_box.toolchain.GO_VERSION, build["toolchain"]["goVersion"])
        self.assertEqual(build_box.BOX_COMMIT, core["revision"])
        self.assertEqual(list(build_box.PATCHES), core["patchSet"])
        for patch in core["patchSet"]:
            self.assertTrue((ROOT / patch).is_file())
        self.assertEqual(f"v{build_box.BOX_VERSION}", core["version"])
        self.assertEqual(build_box.TAGS.split(","), build["tags"])
        self.assertEqual(list(build_box.ABI), [d for d in build["abiDeclarations"] if d.startswith("extern ")])

    def test_repo_pp_box_abi_h_matches_cores_json(self):
        registry = json.loads((ROOT / "config" / "cores.json").read_text(encoding="utf-8"))
        build = next(c for c in registry["cores"] if c["id"] == "sing-box")["build"]
        abi_header = ROOT / "native" / "cores" / "sing-box" / "pp_box_abi.h"
        self.assertTrue(abi_header.is_file())
        build_app._check_abi_header(abi_header.read_text(encoding="utf-8"), build, "native/cores/sing-box/pp_box_abi.h")
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            (base / "native/cores/sing-box").mkdir(parents=True)
            (base / "native/cores/sing-box/pp_box_abi.h").write_text("// missing ABI\n")
            artifacts = base / "artifacts"
            artifacts.mkdir()
            (artifacts / "libppsingbox.h").write_text("\n".join(ABI) + "\n")
            (artifacts / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so", exports=EXPORTS))
            with mock.patch.object(build_app, "ROOT", base):
                with self.assertRaisesRegex(BuildError, "pp_box_abi.h lacks"):
                    build_app.validate_artifacts(SINGBOX, artifacts, allow_unpinned=True, core_id="sing-box")


if __name__ == "__main__":
    unittest.main()
