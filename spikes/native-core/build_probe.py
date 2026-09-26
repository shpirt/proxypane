#!/usr/bin/env python3
"""Export one fixed Go revision, bootstrap it, and inspect an OHOS c-shared probe."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys

GO_COMMIT = "957d11845bd3facef7ac2a1334bf77c40745ca4a"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go-source", required=True, type=Path, help="local Git clone; read only")
    parser.add_argument("--native-sdk", required=True, type=Path, help="Native SDK root containing llvm/ and sysroot/")
    parser.add_argument("--bootstrap-root", required=True, type=Path, help="host Go GOROOT")
    parser.add_argument("--work-dir", required=True, type=Path, help="new directory outside the source clone; never reused")
    args = parser.parse_args()
    source, sdk, bootstrap, work = (
        path.expanduser().resolve() for path in
        (args.go_source, args.native_sdk, args.bootstrap_root, args.work_dir)
    )
    probe = Path(__file__).resolve().parent
    for path in (source, sdk / "sysroot", bootstrap / "bin/go", sdk / "llvm/bin/clang",
                 sdk / "llvm/bin/llvm-readelf", sdk / "llvm/bin/llvm-nm"):
        if not path.exists():
            parser.error(f"missing input: {path}")
    if any(work == root or root in work.parents for root in (source, sdk, bootstrap)):
        parser.error("work directory must be outside input trees")
    if work.exists():
        parser.error("work directory already exists; choose a new path")
    revision = subprocess.check_output(
        ["git", "-C", str(source), "rev-parse", "--verify", f"{GO_COMMIT}^{{commit}}"], text=True
    ).strip()
    if revision != GO_COMMIT:
        parser.error("fixed Go commit is unavailable")

    work.mkdir(parents=True)
    for name in ("go", "cache", "tmp", "gopath", "artifacts", "logs"):
        (work / name).mkdir()
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("GO", "CGO_")) and key not in ("CC", "CXX", "CFLAGS", "CXXFLAGS", "LDFLAGS", "SDKROOT")}
    env.update(GOTOOLCHAIN="local", GOENV="off", GOWORK="off", GOPROXY="off", GOSUMDB="off",
               GOMAXPROCS="4", GOCACHE=str(work / "cache"), GOTMPDIR=str(work / "tmp"),
               TMPDIR=str(work / "tmp"), GOPATH=str(work / "gopath"),
               GOROOT_BOOTSTRAP=str(bootstrap))

    def run(name, command, cwd=work, extra=None):
        print(f"{name} ...", flush=True)
        logfile = work / "logs" / f"{name}.txt"
        with logfile.open("w") as log:
            log.write(f"cwd: {cwd}\ncommand: {shlex.join(map(str, command))}\n\n")
            log.flush()
            result = subprocess.run(list(map(str, command)), cwd=cwd,
                                    env=env | (extra or {}), stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            print(f"FAIL {name}: exit {result.returncode}; {logfile}", file=sys.stderr)
            raise SystemExit(result.returncode)
        return logfile.read_text()

    run("bootstrap-version", [bootstrap / "bin/go", "version"])
    run("clang-version", [sdk / "llvm/bin/clang", "--version"])
    archive = work / "source.tar"
    run("export-source", ["git", "-C", source, "archive", "--format=tar", f"--output={archive}", GO_COMMIT])
    run("extract-source", ["tar", "-xf", archive, "-C", work / "go"])
    archive.unlink()
    run("bootstrap", ["bash", "make.bash"], cwd=work / "go/src")
    go = work / "go/bin/go"
    built_env = {"GOROOT": str(work / "go")}
    run("go-version", [go, "version"], extra=built_env)
    targets = run("targets", [go, "tool", "dist", "list"], extra=built_env)
    if "openharmony/arm64" not in targets.splitlines():
        raise SystemExit("FAIL: built toolchain does not list openharmony/arm64")

    # Quote SDK paths independently of the SDK's unquoted target-wrapper implementation.
    cc = work / "ohos-clang"
    cc.write_text("#!/bin/sh\nexec " + shlex.quote(str(sdk / "llvm/bin/clang")) +
                  " --target=aarch64-linux-ohos " + shlex.quote(f"--sysroot={sdk / 'sysroot'}") +
                  ' -D__MUSL__ "$@"\n')
    cc.chmod(0o755)
    library = work / "artifacts/libppgoprobe.so"
    run("c-shared", [go, "build", "-p=4", "-trimpath", "-buildmode=c-shared",
                     "-ldflags=-extldflags=-Wl,-soname,libppgoprobe.so", "-o", library, "."],
        cwd=probe, extra=built_env | {"GOOS": "openharmony", "GOARCH": "arm64", "CGO_ENABLED": "1", "CC": shlex.quote(str(cc))})
    c_header = library.with_suffix(".h").read_text()
    if "extern int64_t PpGoAdd(int32_t a, int32_t b);" not in c_header:
        raise SystemExit("FAIL: generated header does not match the scalar probe ABI")
    required_exports = ("PpGoAdd", "PpGoSessionStart", "PpGoSessionStartObserved", "PpGoSessionNext", "PpGoSessionCancel",
                        "PpGoSessionJoin", "PpGoSessionRelease", "PpGoSessionMetric")
    for symbol in required_exports:
        if symbol + "(" not in c_header:
            raise SystemExit(f"FAIL: missing session ABI declaration: {symbol}")
    header = run("elf-header", [sdk / "llvm/bin/llvm-readelf", "-h", library])
    if "ELF64" not in header or "AArch64" not in header or "DYN" not in header:
        raise SystemExit("FAIL: expected an ELF64 AArch64 shared object")
    symbols = run("exports", [sdk / "llvm/bin/llvm-nm", "-D", "--defined-only", library])
    for symbol in required_exports:
        if not any(line.split()[-1:] == [symbol] for line in symbols.splitlines()):
            raise SystemExit(f"FAIL: dynamic export is missing: {symbol}")
    dynamic = run("dynamic", [sdk / "llvm/bin/llvm-readelf", "-d", library])
    sonames = [line for line in dynamic.splitlines() if "(SONAME)" in line]
    if len(sonames) != 1 or "[libppgoprobe.so]" not in sonames[0]:
        raise SystemExit("FAIL: expected SONAME libppgoprobe.so")
    run("build-info", [go, "version", "-m", library], extra=built_env)
    artifacts = {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                 for path in sorted((work / "artifacts").iterdir())}
    (work / "artifacts/sha256.json").write_text(json.dumps(
        {"go_commit": GO_COMMIT, "sha256": artifacts, "runtime": "NOT RUN"}, indent=2) + "\n")
    print(f"PASS build and ELF/export inspection; runtime NOT RUN. Results: {work}")


if __name__ == "__main__":
    main()
