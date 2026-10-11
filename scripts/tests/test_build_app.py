"""apps/harmony/build.py must reject every core selection and package that breaks the build rules."""

import importlib.util
import io
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("build_app", ROOT / "apps" / "harmony" / "build.py")
build_app = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_app)
BuildError = build_app.BuildError


def make_elf(soname=None, needed=(), machine=183, duplicate_soname=False, terminate=True):
    """Minimal ELF64 LE shared object: one PT_LOAD covering the file and one PT_DYNAMIC."""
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
    total = dynamic_offset + len(dynamic)
    ident = b"\x7fELF\x02\x01\x01" + b"\0" * 9
    header = ident + struct.pack("<HHIQQQIHHHHHH", 3, machine, 1, 0, header_size, 0, 0, header_size, phsize, 2,
                                 64, 0, 0)
    load = struct.pack("<IIQQQQQQ", 1, 5, 0, 0, 0, total, total, 0x1000)
    dyn = struct.pack("<IIQQQQQQ", 2, 6, dynamic_offset, dynamic_offset, dynamic_offset, len(dynamic),
                      len(dynamic), 8)
    return header + load + dyn + strings + dynamic


REGISTRY = {"cores": [
    {"id": "sing-box", "familyId": "sing-box",
     "build": {"library": "libppsingbox.so", "header": "libppsingbox.h", "abi": "pp-box-0",
               "abiDeclarations": ["extern int32_t PpBoxStart(void);"], "artifactSha256": "0" * 64}},
    {"id": "other", "familyId": "clash",
     "build": {"library": "libother.so", "header": "libother.h", "abi": "x",
               "abiDeclarations": [], "artifactSha256": "0" * 64}},
    {"id": "mihomo", "familyId": "clash"},
]}
SINGBOX = REGISTRY["cores"][0]["build"]


def make_hap(libraries):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as package:
        for name, data in libraries.items():
            package.writestr(build_app.LIBS + name, data)
        package.writestr("module.json", "{}")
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


class SelectAndValidate(unittest.TestCase):
    def test_core_selection(self):
        for core, message in (("clash", "unknown core"), ("nope", "unknown core"), ("mihomo", "no build adapter")):
            with self.assertRaisesRegex(BuildError, message):
                build_app.select_core(REGISTRY, core)
        entry, build = build_app.select_core(REGISTRY, "sing-box")
        self.assertEqual(build["library"], "libppsingbox.so")

    def test_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "libppsingbox.h").write_text("extern int32_t PpBoxStart(void);\n")
            (folder / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so"))
            with self.assertRaisesRegex(BuildError, "not the pinned"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=False)
            build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.so").write_bytes(make_elf("libwrong.so"))
            with self.assertRaisesRegex(BuildError, "SONAME"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.so").write_bytes(make_elf("libppsingbox.so"))
            (folder / "libppsingbox.h").write_text("extern int32_t Other(void);\n")
            with self.assertRaisesRegex(BuildError, "ABI"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)
            (folder / "libppsingbox.h").unlink()
            with self.assertRaisesRegex(BuildError, "missing core input"):
                build_app.validate_artifacts(SINGBOX, folder, allow_unpinned=True)


class Package(unittest.TestCase):
    def libraries(self, bridge_needed, extra=None):
        libraries = {build_app.BRIDGE: make_elf(build_app.BRIDGE, bridge_needed),
                     "libppsingbox.so": make_elf("libppsingbox.so"), build_app.RUNTIME: make_elf(build_app.RUNTIME)}
        libraries.update(extra or {})
        return make_hap(libraries)

    def test_accepts_selected_core_only(self):
        hap = self.libraries(["libace_napi.z.so", "libppsingbox.so"])
        build_app.check_package(hap, REGISTRY, "sing-box", SINGBOX)

    def test_rejects_extra_library(self):
        hap = self.libraries(["libppsingbox.so"], {"libother.so": make_elf("libother.so")})
        with self.assertRaisesRegex(BuildError, "HAP libraries"):
            build_app.check_package(hap, REGISTRY, "sing-box", SINGBOX)

    def test_rejects_missing_core_dependency(self):
        with self.assertRaisesRegex(BuildError, "does not depend"):
            build_app.check_package(self.libraries(["libace_napi.z.so"]), REGISTRY, "sing-box", SINGBOX)

    def test_rejects_unselected_core_dependency(self):
        hap = self.libraries(["libppsingbox.so", "libother.so"])
        with self.assertRaisesRegex(BuildError, "unselected cores"):
            build_app.check_package(hap, REGISTRY, "sing-box", SINGBOX)


if __name__ == "__main__":
    unittest.main()
