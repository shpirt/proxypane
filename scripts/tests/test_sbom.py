"""apps/harmony/sbom.py must read Go build info and refuse unidentified or GPL-incompatible licenses."""

import importlib.util
import json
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
AGPL = "GNU AFFERO GENERAL PUBLIC LICENSE Version 3, 19 November 2007"
GPL2_TEXT = ("GNU GENERAL PUBLIC LICENSE Version 2, June 1991 ... END OF TERMS AND CONDITIONS How to Apply These "
             "Terms to Your New Programs ... This program is free software; you can redistribute it and/or modify it "
             "under the terms of the GNU General Public License as published by the Free Software Foundation; either "
             "version 2 of the License, or (at your option) any later version.")
GPL2_NOTICE = ("This program is free software; you can redistribute it and/or modify it under the terms of the GNU "
               "General Public License as published by the Free Software Foundation; either version 2 of the License, "
               "or (at your option) any later version.")
GPL3_TEXT = "GNU GENERAL PUBLIC LICENSE Version 3, 29 June 2007 ... END OF TERMS AND CONDITIONS"
BSD3 = ("Redistributions in binary form must reproduce the above copyright notice ... Neither the name of the "
        "copyright holder nor the names of its contributors may be used")
APACHE = "Apache License Version 2.0, January 2004"


def varint(value):
    out = b""
    while value >= 0x80:
        out += bytes([value & 0x7F | 0x80])
        value >>= 7
    return out + bytes([value])


def binary(lines, go="go1.26.7"):
    info = START + "\n".join(lines).encode() + b"\n" + END
    header = sbom.MAGIC + bytes([8, 2]) + b"\0" * 16
    return b"sixteen byte pad" + header + varint(len(go)) + go.encode() + varint(len(info)) + info + b"tail"


CORE = {"id": "sing-box", "version": "v1", "upstream": "https://example.invalid/core", "license": "GPL-3.0-or-later",
        "build": {"goModule": "example.com/core", "toolchain": {"ohosGoCommit": "deadbeef1234"}}}


class BuildInfo(unittest.TestCase):
    def test_reads_modules_and_replacements(self):
        go, main, deps = sbom.go_buildinfo(binary([
            "path\tcommand-line-arguments", "dep\texample.com/a\tv1.0.0\th1:a",
            "dep\texample.com/old\tv0.1.0\th1:o", "=>\texample.com/new\tv0.2.0\th1:n"]))
        self.assertEqual(go, "go1.26.7")
        self.assertEqual(main, ("command-line-arguments", "(devel)"))
        self.assertEqual(deps, [("example.com/a", "v1.0.0", "h1:a"), ("example.com/new", "v0.2.0", "h1:n")])

    def test_rejects_non_inline_format(self):
        data = bytearray(binary(["path\tx"]))
        data[16 + 15] = 0  # flags byte without the inline (Go 1.18+) bit
        with self.assertRaises(sbom.SbomError):
            sbom.go_buildinfo(bytes(data))

    def test_unaligned_block_is_not_accepted(self):
        data = binary(["path\tx"])
        with self.assertRaises(sbom.SbomError):
            sbom.go_buildinfo(b"\0" * 3 + data[16:])  # the only complete block is not 16-byte aligned

    def test_requires_one_aligned_block(self):
        data = binary(["path\tx"])
        with self.assertRaises(sbom.SbomError):  # a second complete block
            sbom.go_buildinfo(data + b"\0" * (-len(data) % 16) + data[16:])
        unaligned_decoy = b"x" * 3 + sbom.MAGIC + b"garbage" * 4
        self.assertEqual(sbom.go_buildinfo(unaligned_decoy + b"\0" * (-len(unaligned_decoy) % 16) + data[16:])[1],
                         ("x", "(devel)"))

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
        self.assertEqual(sbom.identify(BSD3), "BSD-3-Clause")
        self.assertEqual(sbom.identify(AGPL), "AGPL-3.0-only")
        self.assertEqual(sbom.identify(GPL3_TEXT), "GPL-3.0-only")
        self.assertEqual(sbom.identify(GPL2_NOTICE + " " + GPL2_TEXT), "GPL-2.0-or-later")
        self.assertEqual(sbom.identify("All rights reserved."), "NOASSERTION")
        self.assertEqual(sbom.identify(" ".join((APACHE, BSD3, MIT))), "Apache-2.0 AND BSD-3-Clause AND MIT")

    def test_identify_rereview_cases(self):
        self.assertEqual(sbom.identify(MIT + " This module may be used under the GPL version 2 only."),
                         "LicenseRef-unrecognized-gpl")
        self.assertEqual(sbom.identify(MPL + " " + GPL2_TEXT), "GPL-2.0-only AND MPL-2.0")
        self.assertEqual(sbom.identify(MPL), "MPL-2.0")  # Its Secondary License paragraph is not a GPL grant.

    def test_gate_rejects_reviewed_bypasses(self):
        cases = {
            "GPL-2.0 full text alone (its appendix is only an example)": GPL2_TEXT,
            "BSD-4-Clause advertising clause": BSD3 + " All advertising materials mentioning features or use of "
                                                     "this software must display the following acknowledgement",
            "MIT with Good, not Evil": MIT + " The Software shall be used for Good, not Evil.",
            "Commons Clause over Apache": APACHE + " Commons Clause License Condition v1.0",
            "MIT header then SSPL": MIT + " Server Side Public License",
            "MIT header then GPL-2.0 only": MIT + " " + GPL2_TEXT,
            "AGPL": AGPL,
        }
        for label, text in cases.items():
            with self.subTest(label):
                self.assertFalse(sbom.compatible(sbom.identify(text)), sbom.identify(text))
        for text in (MIT, MPL, GPL_NOTICE, GPL3_TEXT, " ".join((APACHE, BSD3, MIT))):
            self.assertTrue(sbom.compatible(sbom.identify(text)))

    def test_cache_must_match_go_sum_hash(self):
        with tempfile.TemporaryDirectory() as directory:
            module = Path(directory) / "example.com/m@v1.0.0"
            module.mkdir(parents=True)
            (module / "LICENSE").write_text(MIT)
            (module / "a.go").write_text("package m\n")
            checksum = sbom.module_hash(module, "example.com/m@v1.0.0")
            self.assertTrue(checksum.startswith("h1:"))
            self.assertEqual(sbom.module_license(Path(directory), "example.com/m", "v1.0.0", checksum)[0], "MIT")
            (module / "LICENSE").write_text(MIT + " plus a change")
            with self.assertRaisesRegex(sbom.SbomError, "go.sum hash"):
                sbom.module_license(Path(directory), "example.com/m", "v1.0.0", checksum)

    def document(self, licenses, extra_lines=(), review=None, edit_after_review=None, pinned=True):
        """Modules m0.. with the given license texts, all reviewed as classified unless `review`
        (index -> fields) overrides an entry or None removes it."""
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            lines = ["path\tcommand-line-arguments", "dep\texample.com/core\t(devel)\t"]
            reviews = {}
            for index, text in enumerate(licenses):
                module = cache / f"example.com/m{index}@v1.0.0"
                module.mkdir(parents=True)
                if text is not None:
                    (module / "LICENSE").write_text(text)
                checksum = sbom.module_hash(module, f"example.com/m{index}@v1.0.0")
                lines.append(f"dep\texample.com/m{index}\tv1.0.0\t{checksum}")
                spdx, name, digest = sbom.module_license(cache, f"example.com/m{index}", "v1.0.0", checksum)
                entry = {"module": f"example.com/m{index}", "version": "v1.0.0", "goSum": checksum,
                         "licenseFile": name, "licenseSha256": digest, "license": spdx}
                override = (review or {}).get(index, {})
                if override is not None:
                    reviews[(entry["module"], "v1.0.0")] = {**entry, **override}
            return sbom.build_document("sing-box", CORE, binary(lines + list(extra_lines)), cache, reviews,
                                       pinned=pinned)

    def test_compatible_licenses_pass(self):
        document, problems = self.document([MIT, GPL_NOTICE, MPL])
        self.assertEqual(problems, [])
        modules = [p for p in document["packages"] if p["SPDXID"].startswith("SPDXRef-go-") and p["SPDXID"] != "SPDXRef-go-runtime"]
        self.assertEqual([p["licenseDeclared"] for p in modules], ["MIT", "GPL-3.0-or-later", "MPL-2.0"])
        self.assertRegex(document["creationInfo"]["created"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        for key in ("spdxVersion", "dataLicense", "SPDXID", "name", "documentNamespace"):
            self.assertIn(key, document)
        for package in document["packages"]:
            self.assertTrue({"SPDXID", "name", "downloadLocation"} <= set(package), package)
        names = [p["name"] for p in document["packages"]]
        self.assertIn("Go runtime and standard library", names)
        self.assertIn("LLVM libc++ (libc++_shared.so)", names)
        self.assertEqual(document["packages"][1]["licenseDeclared"], "GPL-3.0-or-later")

    def test_incompatible_or_unknown_fail(self):
        _, problems = self.document([MIT, AGPL, "All rights reserved.", None, GPL2_TEXT])
        self.assertEqual(len(problems), 4)

    def test_unversioned_local_module_fails(self):
        _, problems = self.document([MIT], ["dep\texample.com/local\t(devel)\t"])
        self.assertTrue(any("local module" in problem for problem in problems))

    def test_missing_module_in_cache_fails(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(sbom.SbomError):
            sbom.build_document("sing-box", CORE, binary(["path\tx", "dep\texample.com/gone\tv1.0.0\th1:x"]),
                                Path(directory), {})

    def test_review_gate(self):
        _, problems = self.document([MIT, MIT], review={1: None})
        self.assertEqual(len(problems), 1)
        self.assertIn("not reviewed", problems[0])
        _, problems = self.document([MIT], review={0: {"licenseSha256": "0" * 64}})
        self.assertIn("differs from the reviewed one", problems[0])
        _, problems = self.document([MIT], review={0: {"license": "Apache-2.0"}})
        self.assertIn("reviewed as Apache-2.0", problems[0])
        # Reviewed wording the classifier cannot see (free-text restrictions) needs no phrase list:
        # a reviewed entry is only valid for the exact license file that was read.
        _, problems = self.document([MIT + " For non-commercial purposes only."], review={0: {"licenseSha256": "1" * 64}})
        self.assertEqual(len(problems), 1)

    def test_missing_go_sum_fails(self):
        _, problems = self.document([MIT], ["dep\texample.com/nosum\tv1.0.0\t"])
        self.assertTrue(any("no go.sum hash" in problem for problem in problems))

    def test_load_reviews_validates(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "license-review.json"
            entry = {"module": "a", "version": "v1", "goSum": "h1:x", "licenseFile": "LICENSE", "licenseSha256": "0",
                     "license": "MIT"}
            for data in ({"schemaVersion": 2, "modules": []}, {"schemaVersion": 1, "modules": [entry, entry]},
                         {"schemaVersion": 1, "modules": [{**entry, "license": ""}]}):
                path.write_text(json.dumps(data))
                with self.assertRaises(sbom.SbomError):
                    sbom.load_reviews(path)
            path.write_text(json.dumps({"schemaVersion": 1, "modules": [entry]}))
            self.assertIn(("a", "v1"), sbom.load_reviews(path))

    def test_repository_review_list_is_valid(self):
        reviews = sbom.load_reviews(ROOT / "config" / "license-review.json")
        self.assertTrue(all(sbom.compatible(entry["license"]) for entry in reviews.values()))

    def test_unpinned_build_marks_core_and_go_runtime(self):
        document, problems = self.document([MIT], pinned=False)
        self.assertEqual(problems, [])
        by_id = {pkg["SPDXID"]: pkg for pkg in document["packages"]}
        core_pkg = by_id["SPDXRef-core"]
        self.assertEqual(core_pkg["versionInfo"], "UNPINNED")
        self.assertEqual(core_pkg["downloadLocation"], "NOASSERTION")
        self.assertEqual(core_pkg["licenseDeclared"], "NOASSERTION")
        self.assertIn("UNPINNED development build (not releasable); built with go1.26.7", core_pkg["comment"])
        go_pkg = by_id["SPDXRef-go-runtime"]
        self.assertEqual(go_pkg["versionInfo"], "go1.26.7")
        self.assertNotIn("deadbeef1234", go_pkg["comment"])
        self.assertIn("UNPINNED", go_pkg["comment"])
        self.assertIn("go1.26.7", go_pkg["comment"])


if __name__ == "__main__":
    unittest.main()
