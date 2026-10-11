#!/usr/bin/env python3
"""Write an SPDX 2.3 JSON inventory for one HAP build and check dependency licenses.

Go cores: the module list is read from the build info embedded in the shipped core library (the
exact artifact, not a lock file); each module's license is identified from the license file in the
module cache of the reproducible build. A module whose license cannot be identified, or is not on
the GPL-compatible allow list, fails the check.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

MAGIC = b"\xff Go buildinf:"
# Licenses whose terms allow combination into a GPL-3.0-or-later work.
COMPATIBLE = {"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0", "MPL-2.0", "GPL-2.0-or-later",
              "GPL-3.0-only", "GPL-3.0-or-later", "LGPL-2.1-or-later", "LGPL-3.0-or-later", "Unlicense",
              "CC0-1.0", "0BSD", "Zlib"}
# Ordered: the first match wins, so more specific texts come first.
PATTERNS = (
    # MPL first: its text names the GPL family as possible "Secondary Licenses".
    ("MPL-2.0", r"Mozilla Public License,? (version|Version) 2\.0"),
    # Short GPL notices (no full license text), as used by the sing-box module family.
    ("GPL-3.0-or-later", r"under the terms of the GNU General Public License as published by the Free Software "
                         r"Foundation, either version 3 of the License, or \(at your option\) any later version"),
    ("LGPL-3.0-or-later", r"under the terms of the GNU Lesser General Public License as published by the Free "
                          r"Software Foundation, either version 3 of the License, or \(at your option\) any later"),
    ("AGPL-3.0", r"GNU AFFERO GENERAL PUBLIC LICENSE"),
    ("LGPL-3.0-or-later", r"GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3"),
    ("LGPL-2.1-or-later", r"GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1"),
    ("GPL-3.0-or-later", r"GNU GENERAL PUBLIC LICENSE\s+Version 3"),
    ("GPL-2.0-or-later", r"GNU GENERAL PUBLIC LICENSE\s+Version 2"),
    ("Apache-2.0", r"Apache License,?\s+Version 2\.0"),
    ("Unlicense", r"This is free and unencumbered software released into the public domain"),
    ("CC0-1.0", r"CC0 1\.0 Universal"),
    ("0BSD", r"Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted\.\s+THE SOFTWARE IS PROVIDED"),
    ("ISC", r"Permission to use, copy, modify, and(/or)? distribute this software for any"),
    ("BSD-3-Clause", r"Neither the name of .{0,200}? nor the names of"),
    ("BSD-2-Clause", r"Redistributions in binary form must reproduce the above copyright"),
    ("MIT", r"Permission is hereby granted, free of charge, to any person obtaining a copy"),
    ("Zlib", r"This software is provided 'as-is', without any express or implied"),
)
LICENSE_FILES = ("LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING", "COPYING.md", "LICENSE-MIT",
                 "LICENSE-APACHE")


class SbomError(Exception):
    pass


def _uvarint(data, offset):
    value, shift = 0, 0
    while True:
        if offset >= len(data) or shift > 63:
            raise SbomError("truncated varint in Go build info")
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, offset
        shift += 7


def go_buildinfo(binary):
    """Return (go version, main module, [(path, version, sum)]) from Go 1.18+ inline build info."""
    at = binary.find(MAGIC)
    if at < 0 or at + 32 > len(binary):
        raise SbomError("no Go build info in the core library")
    if not binary[at + 15] & 2:
        raise SbomError("Go build info is not in the inline (Go 1.18+) format")
    version_length, offset = _uvarint(binary, at + 32)
    go_version = binary[offset:offset + version_length].decode()
    info_length, offset = _uvarint(binary, offset + version_length)
    info = binary[offset:offset + info_length]
    if len(info) != info_length or info_length < 32:
        raise SbomError("truncated module info in Go build info")
    main, deps = None, []
    for line in info[16:-16].decode().splitlines():
        fields = line.split("\t")
        if fields[0] == "path" and len(fields) >= 2 and main is None:
            # A file-list build (e.g. the c-shared wrapper) has a path but no main module line.
            main = (fields[1], "(devel)")
        elif fields[0] == "mod" and len(fields) >= 3:
            main = (fields[1], fields[2])
        elif fields[0] == "dep" and len(fields) >= 3:
            deps.append([fields[1], fields[2], fields[3] if len(fields) > 3 else ""])
        elif fields[0] == "=>" and deps and len(fields) >= 3:
            # A replacement applies to the preceding dependency; what ships is the replacement.
            deps[-1] = [fields[1], fields[2], fields[3] if len(fields) > 3 else ""]
    if main is None:
        raise SbomError("Go build info has no main module")
    return go_version, main, [tuple(dep) for dep in deps]


def escape_module(path):
    """Go module cache path escaping: an upper-case letter becomes '!' plus the lower-case letter."""
    return re.sub(r"[A-Z]", lambda match: "!" + match.group(0).lower(), path)


def identify(text):
    flat = re.sub(r"\s+", " ", text)
    for spdx, pattern in PATTERNS:
        if re.search(pattern, flat, re.IGNORECASE):
            return spdx
    return "NOASSERTION"


def module_license(cache, path, version):
    """Return (SPDX id, license file name, sha256) for a module in the cache."""
    directory = cache / f"{escape_module(path)}@{escape_module(version)}"
    if not directory.is_dir():
        raise SbomError(f"module {path}@{version} is not in the module cache")
    for name in LICENSE_FILES:
        candidate = directory / name
        if candidate.is_file():
            data = candidate.read_bytes()
            return identify(data.decode("utf-8", "replace")), name, hashlib.sha256(data).hexdigest()
    return "NOASSERTION", None, None


def build_document(core_id, core_entry, library, cache):
    """Build the SPDX document for the app, its core and every Go module the core embeds."""
    go_version, main, deps = go_buildinfo(library)
    packages = [{
        "SPDXID": "SPDXRef-proxypane", "name": "ProxyPane native bridge", "versionInfo": "development",
        "downloadLocation": "NOASSERTION", "licenseDeclared": "NOASSERTION",
        "comment": "Project license (GPL, version to be confirmed) is declared when the LICENSE file is added.",
    }, {
        "SPDXID": "SPDXRef-core", "name": main[0], "versionInfo": core_entry.get("version") or main[1],
        "downloadLocation": core_entry.get("upstream", "NOASSERTION"),
        "licenseDeclared": core_entry.get("license", "NOASSERTION"),
        "checksums": [{"algorithm": "SHA256", "checksumValue": hashlib.sha256(library).hexdigest()}],
        "comment": f"{core_id} core library; revision {core_entry.get('revision')}; built with {go_version}",
    }]
    toolchain = core_entry.get("build", {}).get("toolchain", {})
    packages += [{
        "SPDXID": "SPDXRef-go-runtime", "name": "Go runtime and standard library", "versionInfo": go_version,
        "downloadLocation": "NOASSERTION", "licenseDeclared": "BSD-3-Clause",
        "comment": f"OHOS Go port at {toolchain.get('ohosGoCommit', 'unknown commit')} (ADR 0005, temporary upstream)",
    }, {
        "SPDXID": "SPDXRef-libcxx", "name": "LLVM libc++ (libc++_shared.so)", "versionInfo": "HarmonyOS Native SDK",
        "downloadLocation": "NOASSERTION", "licenseDeclared": "Apache-2.0 WITH LLVM-exception",
        "comment": "C++ runtime packaged from the Native SDK",
    }]
    problems = []
    core_module = core_entry.get("build", {}).get("goModule")
    deps = [dep for dep in deps if dep[0] != core_module]  # The core itself is SPDXRef-core.
    for index, (path, version, checksum) in enumerate(deps):
        if version == "(devel)":
            problems.append(f"{path}: local module without a version")
            continue
        spdx, file_name, digest = module_license(cache, path, version)
        if spdx not in COMPATIBLE:
            problems.append(f"{path}@{version}: {spdx}")
        package = {"SPDXID": f"SPDXRef-go-{index}", "name": path, "versionInfo": version,
                   "downloadLocation": f"https://proxy.golang.org/{escape_module(path)}/@v/{escape_module(version)}.zip",
                   "licenseDeclared": spdx}
        if checksum:
            package["comment"] = f"go.sum {checksum}; license file {file_name} sha256 {digest}"
        packages.append(package)
    document = {
        "spdxVersion": "SPDX-2.3", "dataLicense": "CC0-1.0", "SPDXID": "SPDXRef-DOCUMENT",
        "name": f"proxypane-{core_id}", "documentNamespace": f"urn:proxypane:sbom:{core_id}:"
        f"{hashlib.sha256(library).hexdigest()}",
        "creationInfo": {"creators": ["Tool: apps/harmony/sbom.py"]},
        "packages": packages,
        "relationships": [{"spdxElementId": "SPDXRef-proxypane", "relationshipType": "DEPENDS_ON",
                           "relatedSpdxElement": "SPDXRef-core"}] +
        [{"spdxElementId": "SPDXRef-proxypane", "relationshipType": "DEPENDS_ON", "relatedSpdxElement": "SPDXRef-libcxx"}] +
        [{"spdxElementId": "SPDXRef-core", "relationshipType": "CONTAINS", "relatedSpdxElement": p["SPDXID"]}
         for p in packages if p["SPDXID"].startswith("SPDXRef-go-")],
    }
    return document, problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--core", required=True)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument("--module-cache", type=Path, required=True, help="GOMODCACHE of the reproducible build")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    registry = json.loads((Path(__file__).resolve().parents[2] / "config/cores.json").read_text(encoding="utf-8"))
    entry = next((core for core in registry["cores"] if core["id"] == args.core), None)
    try:
        if entry is None:
            raise SbomError(f"unknown core {args.core!r}")
        document, problems = build_document(args.core, entry, args.library.read_bytes(), args.module_cache)
    except (SbomError, OSError, UnicodeDecodeError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    args.output.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    counts = {}
    modules = [package for package in document["packages"] if package["SPDXID"].startswith("SPDXRef-go-")
               and package["SPDXID"] != "SPDXRef-go-runtime"]
    for package in modules:
        counts[package["licenseDeclared"]] = counts.get(package["licenseDeclared"], 0) + 1
    summary = ", ".join(f"{name} {count}" for name, count in sorted(counts.items(), key=lambda item: -item[1]))
    if problems:
        print(f"FAIL: {len(problems)} module(s) without a GPL-compatible identified license: {'; '.join(problems)}",
              file=sys.stderr)
        return 1
    print(f"PASS SBOM: {len(modules)} Go modules ({summary}) plus core, Go runtime and libc++; {args.output.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
