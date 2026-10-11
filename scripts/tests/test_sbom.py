"""apps/harmony/sbom.py must read Go build info and refuse unidentified or GPL-incompatible licenses."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("sbom", ROOT / "apps" / "harmony" / "sbom.py")
sbom = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sbom)

START = b"0w\xaf\x0c\x92t\x08\x02A\xe1\xc1\x07\xe6\xd6\x18\xe6"
END = b"\xf92C1\x86\x18 r\x00\x82B\x10A\x16\xd8\xf2"
GPL_NOTICE = ("This program is free software: you can redistribute it and/or modify it under the terms of the GNU "
              "General Public License as published by the Free Software Foundation, either version 3 of the "
              "License, or (at your option) any later version.")
MPL = ("Mozilla Public License Version 2.0 ... \"Secondary License\" means either the GNU General Public License, "
       "Version 2.0, the GNU Lesser General Public License, Version 2.1, the GNU Affero General Public License, "
       "Version 3.0, or any later versions of those licenses.")
MIT = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software"
AGPL = "GNU AFFERO GENERAL PUBLIC LICENSE Version 3"


def varint(value):
    out = b""
    while value >= 0x80:
        out += bytes([value & 0x7F | 0x80])
        value >>= 7
    return out + bytes([value])


def binary(lines, go="go1.26.7"):
    info = START + "\n".join(lines).encode() + b"\n" + END
    header = sbom.MAGIC + bytes([8, 2]) + b"\0" * 16
    return b"padding" + header + varint(len(go)) + go.encode() + varint(len(info)) + info + b"tail"


CORE = {"id": "sing-box", "version": "v1", "upstream": "https://example.invalid/core", "license": "GPL-3.0-or-later",
        "build": {"goModule": "example.com/core"}}


class BuildInfo(unittest.TestCase):
    def test_reads_modules_and_replacements(self):
        go, main, deps = sbom.go_buildinfo(binary([
            "path\tcommand-line-arguments", "dep\texample.com/a\tv1.0.0\th1:a",
            "dep\texample.com/old\tv0.1.0\th1:o", "=>\texample.com/new\tv0.2.0\th1:n"]))
        self.assertEqual(go, "go1.26.7")
        self.assertEqual(main, ("command-line-arguments", "(devel)"))
        self.assertEqual(deps, [("example.com/a", "v1.0.0", "h1:a"), ("example.com/new", "v0.2.0", "h1:n")])

    def test_rejects_missing_or_truncated(self):
        for data in (b"no build info here", binary(["dep\tx\tv1"])[:60]):
            with self.assertRaises(sbom.SbomError):
                sbom.go_buildinfo(data)

    def test_escape(self):
        self.assertEqual(sbom.escape_module("github.com/BurntSushi/toml"), "github.com/!burnt!sushi/toml")


class Licenses(unittest.TestCase):
    def test_identify(self):
        self.assertEqual(sbom.identify(MPL), "MPL-2.0")
        self.assertEqual(sbom.identify(GPL_NOTICE), "GPL-3.0-or-later")
        self.assertEqual(sbom.identify(MIT), "MIT")
        self.assertEqual(sbom.identify(AGPL), "AGPL-3.0")
        self.assertEqual(sbom.identify("All rights reserved."), "NOASSERTION")

    def document(self, licenses, extra_lines=()):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            lines = ["path\tcommand-line-arguments", "dep\texample.com/core\t(devel)\t"]
            for index, text in enumerate(licenses):
                module = cache / f"example.com/m{index}@v1.0.0"
                module.mkdir(parents=True)
                if text is not None:
                    (module / "LICENSE").write_text(text)
                lines.append(f"dep\texample.com/m{index}\tv1.0.0\th1:x")
            return sbom.build_document("sing-box", CORE, binary(lines + list(extra_lines)), cache)

    def test_compatible_licenses_pass(self):
        document, problems = self.document([MIT, GPL_NOTICE, MPL])
        self.assertEqual(problems, [])
        modules = [p for p in document["packages"] if p["SPDXID"].startswith("SPDXRef-go-") and p["SPDXID"] != "SPDXRef-go-runtime"]
        self.assertEqual([p["licenseDeclared"] for p in modules], ["MIT", "GPL-3.0-or-later", "MPL-2.0"])
        names = [p["name"] for p in document["packages"]]
        self.assertIn("Go runtime and standard library", names)
        self.assertIn("LLVM libc++ (libc++_shared.so)", names)
        self.assertEqual(document["packages"][1]["licenseDeclared"], "GPL-3.0-or-later")

    def test_incompatible_or_unknown_fail(self):
        _, problems = self.document([MIT, AGPL, "All rights reserved.", None])
        self.assertEqual(len(problems), 3)

    def test_unversioned_local_module_fails(self):
        _, problems = self.document([MIT], ["dep\texample.com/local\t(devel)\t"])
        self.assertTrue(any("local module" in problem for problem in problems))

    def test_missing_module_in_cache_fails(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(sbom.SbomError):
            sbom.build_document("sing-box", CORE, binary(["path\tx", "dep\texample.com/gone\tv1.0.0\th1:x"]),
                                Path(directory))


if __name__ == "__main__":
    unittest.main()
