#!/usr/bin/env python3
"""Write an SPDX 2.3 JSON inventory for one HAP build and check dependency licenses.

Go cores: the module list is read from the build info embedded in the shipped core library (the
exact artifact, not a lock file); each module's license is identified from the license file in the
module cache of the reproducible build. A module whose license cannot be identified, or is not on
the GPL-compatible allow list, fails the check.
"""

import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

MAGIC = b"\xff Go buildinf:"
# Licenses whose terms allow combination into a GPL-3.0-or-later work. GPL-2.0-only is not one of
# them; AGPL is excluded by project policy.
COMPATIBLE = {"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0", "MPL-2.0", "GPL-2.0-or-later",
              "GPL-3.0-only", "GPL-3.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only",
              "LGPL-3.0-or-later", "Unlicense", "CC0-1.0", "0BSD", "Zlib"}
# Extra terms that make an otherwise permissive text unacceptable without a recorded review.
RESTRICTIONS = (
    ("advertising-clause", r"All advertising materials mentioning features or use of this software must display"),
    ("commons-clause", r"Commons Clause"),
    ("good-not-evil", r"shall be used for Good,? not Evil"),
    ("sspl", r"Server Side Public License"),
    ("busl", r"Business Source License"),
)
# The MPL text names the GPL family as possible "Secondary Licenses"; such mentions are not GPL grants.
GPL_MENTION = r"General Public License|\bA?GPL(v?\d)?\b"
MPL = r"Mozilla Public License,? (version|Version) 2\.0"
# Full license texts: on their own they grant only that version ("-only").
FULL_TEXTS = (
    ("GPL-3.0", r"GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007"),
    ("GPL-2.0", r"GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991"),
    ("LGPL-3.0", r"GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007"),
    ("LGPL-2.1", r"GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1, February 1999"),
    ("AGPL-3.0", r"GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3"),
)
# Project notices granting "or any later version". The full texts end with a "How to Apply" appendix
# that contains the same wording as an example, so notices are matched with that appendix removed.
LATER_NOTICES = (
    ("GPL-3.0", r"GNU General Public License as published by the Free Software Foundation,? either version 3 of "
                r"the License, or \(at your option\) any later version"),
    ("GPL-2.0", r"GNU General Public License as published by the Free Software Foundation[;,] either version 2 of "
                r"the License, or \(at your option\) any later version"),
    ("LGPL-3.0", r"GNU Lesser General Public License as published by the Free Software Foundation,? either version "
                 r"3 of the License, or \(at your option\) any later"),
    ("LGPL-2.1", r"GNU Lesser General Public License as published by the Free Software Foundation[;,] either "
                 r"version 2\.1 of the License, or \(at your option\) any later"),
    ("AGPL-3.0", r"GNU Affero General Public License as published by the Free Software Foundation,? either version "
                 r"3 of the License, or \(at your option\) any later"),
)
APPENDIX = r"How to Apply These Terms to Your New Programs"
PERMISSIVE = (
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
# Texts that always contain another license's wording: (license, implied license dropped).
SUPERSEDES = (("BSD-3-Clause", "BSD-2-Clause"), ("0BSD", "ISC"))
LICENSE_FILES = ("LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING", "COPYING.md", "LICENSE-MIT",
                 "LICENSE-APACHE")


class SbomError(Exception):
    pass


def resolve_module_cache(path):
    """Use the local Go installation only when no explicit cache was supplied."""
    if path is None:
        env = dict(os.environ, GOTOOLCHAIN="local", GOWORK="off", GOPROXY="off", GOFLAGS="")
        try:
            value = subprocess.check_output(["go", "env", "GOMODCACHE"], env=env, text=True)
        except (OSError, subprocess.CalledProcessError) as error:
            raise SbomError("cannot query go env GOMODCACHE; supply --module-cache <directory>") from error
        path = Path(value.rstrip("\n"))
        if not path.is_absolute():
            raise SbomError("invalid go env GOMODCACHE; supply --module-cache <directory>")
    path = path.expanduser()
    if not path.is_dir():
        raise SbomError(f"missing Go module cache at {path}; supply --module-cache <directory>")
    return path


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
    """Return (go version, main module, [(path, version, sum)]) from Go 1.18+ inline build info.

    The linker places the block 16-byte aligned; exactly one aligned copy of the magic must parse,
    so a stray copy of the magic bytes cannot select a different block.
    """
    parsed, at = [], binary.find(MAGIC)
    while at >= 0:
        if at % 16 == 0:
            try:
                parsed.append(_parse_buildinfo(binary, at))
            except SbomError:
                pass
        at = binary.find(MAGIC, at + 1)
    if len(parsed) != 1:
        raise SbomError(f"expected one Go build info block in the core library, found {len(parsed)}")
    return parsed[0]


def _parse_buildinfo(binary, at):
    if at + 32 > len(binary):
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
    """SPDX id of one license file, or a non-compatible LicenseRef/NOASSERTION that fails the gate.

    Every family that matches is collected; a file matching several becomes an AND-expression that
    passes only if each part does. A file with an extra restriction, or a GPL reference that is not a
    recognized notice or text, never passes. This is a cross-check: the gate is the reviewed list.
    """
    flat = re.sub(r"\s+", " ", text)

    def has(pattern, haystack=flat):
        return re.search(pattern, haystack, re.IGNORECASE) is not None

    restricted = [name for name, pattern in RESTRICTIONS if has(pattern)]
    if restricted:
        return f"LicenseRef-restricted-{restricted[0]}"
    mpl = has(MPL)
    appendix = re.search(APPENDIX, flat, re.IGNORECASE)
    notices_text = flat[:appendix.start()] if appendix else flat
    found = set()
    for family, pattern in FULL_TEXTS:
        if has(pattern):
            found.add(f"{family}-only")
    for family, pattern in LATER_NOTICES:
        if has(pattern, notices_text):
            found.discard(f"{family}-only")
            found.add(f"{family}-or-later")
    found.update(spdx for spdx, pattern in PERMISSIVE if has(pattern))
    if mpl:
        found.add("MPL-2.0")
    elif not any(spdx.startswith(("GPL", "LGPL", "AGPL")) for spdx in found) and has(GPL_MENTION):
        # A GPL reference that is neither a recognized notice nor a full text ("GPL version 2 only").
        return "LicenseRef-unrecognized-gpl"
    for kept, dropped in SUPERSEDES:
        if kept in found:
            found.discard(dropped)
    if not found:
        return "NOASSERTION"
    # Several licenses in one file are read as all applying (the conservative reading).
    return " AND ".join(sorted(found))


def compatible(spdx):
    """True when every license of an SPDX id or AND-expression is on the allow list."""
    return all(part in COMPATIBLE for part in spdx.split(" AND "))


def module_hash(directory, prefix):
    """Go dirhash Hash1 (the go.sum "h1:" value) of an extracted module directory."""
    files = sorted(path.relative_to(directory).as_posix() for path in directory.rglob("*") if path.is_file())
    summary = hashlib.sha256()
    for name in files:
        if "\n" in name:
            raise SbomError(f"module file name with a newline under {prefix}")
        digest = hashlib.sha256((directory / name).read_bytes()).hexdigest()
        summary.update(f"{digest}  {prefix}/{name}\n".encode())
    return "h1:" + base64.b64encode(summary.digest()).decode()


def module_license(cache, path, version, checksum=""):
    """Return (SPDX id, license file name, sha256) for a module in the cache.

    When the build info carries the module's go.sum hash, the cached directory must hash to it, so
    a swapped cache cannot change which license text is classified.
    """
    directory = cache / f"{escape_module(path)}@{escape_module(version)}"
    if not directory.is_dir():
        raise SbomError(f"module {path}@{version} is not in the module cache")
    if checksum and module_hash(directory, f"{path}@{version}") != checksum:
        raise SbomError(f"module {path}@{version} in the cache does not match its go.sum hash {checksum}")
    for name in LICENSE_FILES:
        candidate = directory / name
        if candidate.is_file():
            data = candidate.read_bytes()
            return identify(data.decode("utf-8", "replace")), name, hashlib.sha256(data).hexdigest()
    return "NOASSERTION", None, None


def created():
    """SPDX creation time; SOURCE_DATE_EPOCH keeps reproducible builds stable."""
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    moment = (datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc) if epoch
              else datetime.datetime.now(datetime.timezone.utc))
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_reviews(path):
    """Reviewed licenses keyed by (module, version); see config/license-review.json."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schemaVersion") != 1 or not isinstance(data.get("modules"), list):
        raise SbomError(f"{path.name}: unsupported schemaVersion or no modules list")
    reviews = {}
    for entry in data["modules"]:
        key = (entry.get("module"), entry.get("version"))
        if key in reviews or not all(isinstance(entry.get(field), str) and entry[field] for field in
                                     ("module", "version", "goSum", "licenseFile", "licenseSha256", "license")):
            raise SbomError(f"{path.name}: invalid or duplicate entry for {key[0]}@{key[1]}")
        reviews[key] = entry
    return reviews


def build_document(core_id, core_entry, library, cache, reviews, pinned: bool = True, app_version=None):
    """Build the SPDX document for the app, its core and every Go module the core embeds.

    A module passes only when the reviewed list holds an entry with the same version, go.sum hash
    and license file, the classifier agrees with the reviewed license, and that license is
    GPL-compatible. GPL-3.0-only and LGPL-*-only parts are accepted: combined with this
    GPL-3.0-or-later app they are distributed under GPL-3.0."""
    go_version, main, deps = go_buildinfo(library)
    toolchain = core_entry.get("build", {}).get("toolchain", {})
    core_module = core_entry.get("build", {}).get("goModule")
    if pinned:
        core_name = (core_module or core_id) if main[0] == "command-line-arguments" else main[0]
        core_pkg = {
            "SPDXID": "SPDXRef-core", "name": core_name, "versionInfo": core_entry.get("version") or main[1],
            "downloadLocation": core_entry.get("upstream", "NOASSERTION"),
            "licenseDeclared": core_entry.get("license", "NOASSERTION"),
            "checksums": [{"algorithm": "SHA256", "checksumValue": hashlib.sha256(library).hexdigest()}],
            "comment": f"{core_id} core library; revision {core_entry.get('revision')}; built with {go_version}",
        }
        if app_version and core_entry.get("build", {}).get("artifactSha256"):
            core_pkg["comment"] += "; input library SHA256 before stripping: " + core_entry["build"]["artifactSha256"]
        go_runtime_comment = (f"OHOS Go port at {toolchain.get('ohosGoCommit', 'unknown commit')} "
                              f"(ADR 0005, temporary upstream)")
    else:
        core_pkg = {
            "SPDXID": "SPDXRef-core", "name": main[0], "versionInfo": "UNPINNED",
            "downloadLocation": "NOASSERTION", "licenseDeclared": "NOASSERTION",
            "checksums": [{"algorithm": "SHA256", "checksumValue": hashlib.sha256(library).hexdigest()}],
            "comment": f"UNPINNED development build (not releasable); built with {go_version}",
        }
        go_runtime_comment = f"UNPINNED development build (not releasable); observed Go runtime {go_version}"
    packages = [{
        "SPDXID": "SPDXRef-proxypane", "name": "ProxyPane native bridge", "versionInfo": app_version or "development",
        "downloadLocation": "NOASSERTION", "licenseDeclared": "GPL-3.0-or-later",
    }, core_pkg, {
        "SPDXID": "SPDXRef-go-runtime", "name": "Go runtime and standard library", "versionInfo": go_version,
        "downloadLocation": "NOASSERTION", "licenseDeclared": "BSD-3-Clause",
        "comment": go_runtime_comment,
    }, {
        "SPDXID": "SPDXRef-libcxx", "name": "LLVM libc++ (libc++_shared.so)", "versionInfo": "HarmonyOS Native SDK",
        "downloadLocation": "NOASSERTION", "licenseDeclared": "Apache-2.0 WITH LLVM-exception",
        "comment": "C++ runtime packaged from the Native SDK",
    }]
    problems = []
    deps = [dep for dep in deps if dep[0] != core_module]  # The core itself is SPDXRef-core.
    for index, (path, version, checksum) in enumerate(deps):
        if version == "(devel)":
            problems.append(f"{path}: local module without a version")
            continue
        if not checksum:
            problems.append(f"{path}@{version}: no go.sum hash in the build info, cache cannot be verified")
            continue
        spdx, file_name, digest = module_license(cache, path, version, checksum)
        review = reviews.get((path, version))
        if review is None:
            problems.append(f"{path}@{version}: not reviewed (classified {spdx}); read its license and add it to "
                            "config/license-review.json")
        elif (review["goSum"], review["licenseFile"], review["licenseSha256"]) != (checksum, file_name, digest):
            problems.append(f"{path}@{version}: module or license file differs from the reviewed one")
        elif review["license"] != spdx:
            problems.append(f"{path}@{version}: classified {spdx}, reviewed as {review['license']}")
        elif not compatible(spdx):
            problems.append(f"{path}@{version}: {spdx}")
        package = {"SPDXID": f"SPDXRef-go-{index}", "name": path, "versionInfo": version,
                   "downloadLocation": f"https://proxy.golang.org/{escape_module(path)}/@v/{escape_module(version)}.zip",
                   "licenseDeclared": spdx}
        if checksum:
            package["comment"] = f"go.sum {checksum}; license file {file_name} sha256 {digest}"
        packages.append(package)
    identity = json.dumps(packages, sort_keys=True).encode()
    document = {
        "spdxVersion": "SPDX-2.3", "dataLicense": "CC0-1.0", "SPDXID": "SPDXRef-DOCUMENT",
        "name": f"proxypane-{core_id}", "documentNamespace": f"urn:proxypane:sbom:{core_id}:"
        f"{hashlib.sha256(identity).hexdigest()}",
        "creationInfo": {"created": created(), "creators": ["Tool: apps/harmony/sbom.py"]},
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
    parser.add_argument("--module-cache", type=Path, help="Go module cache (default: go env GOMODCACHE)")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    registry = json.loads((Path(__file__).resolve().parents[2] / "config/cores.json").read_text(encoding="utf-8"))
    entry = next((core for core in registry["cores"] if core["id"] == args.core), None)
    try:
        if entry is None:
            raise SbomError(f"unknown core {args.core!r}")
        reviews = load_reviews(Path(__file__).resolve().parents[2] / "config/license-review.json")
        raw = args.library.read_bytes()
        pinned = (hashlib.sha256(raw).hexdigest() == entry.get("build", {}).get("artifactSha256"))
        cache = resolve_module_cache(args.module_cache)
        document, problems = build_document(args.core, entry, raw, cache, reviews, pinned=pinned)
    except (SbomError, OSError, UnicodeDecodeError, ValueError) as error:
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
