#!/usr/bin/env python3
"""Rebuild libppsingbox.so from pinned sources: OHOS Go toolchain, sing-box and the box session wrapper."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys

GO_COMMIT = "d7907da022af654c5ddc24b49ecf639ed79b44a1"
GO_VERSION = "go1.26.7"
BOX_COMMIT = "68c269c0f816ab3740a29f8531ba544e56694506"
BOX_VERSION = "1.14.12"
PATCHES = ("native/cores/sing-box/default-network.patch", "native/cores/sing-box/process-lookup.patch")
TAGS = "with_clash_api,with_gvisor,with_quic,with_utls"
# An empty Go build ID keeps the output independent of the work directory: the default ID hashes
# build inputs including the CC wrapper path, and the linker derives the GNU build-id from it.
LDFLAGS = (f"-checklinkname=0 -buildid= -X github.com/sagernet/sing-box/constant.Version={BOX_VERSION} "
           "-extldflags=-Wl,-soname,libppsingbox.so")
# Session ABI the harmony-vpn probe and formal bridge link against; config/cores.json checks the same declarations.
ABI = ("extern void PpBoxSetCallbacks(pp_box_protect_fn protect, pp_box_log_fn logFn);",
       "extern int64_t PpBoxMetric(int32_t kind);",
       "extern int32_t PpBoxStart(int32_t tunFd, char* config, char* workDir, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxClose(char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxListGroups(int32_t offset, int32_t limit, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxSelectNode(char* groupId, char* nodeId, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxProbe(char* reqJson, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxConnections(char* reqJson, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxCheckConfig(char* config, char* workDir, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxGetMode(char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxSetMode(char* mode, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxUpdateNetwork(char* snapshotJson, char* errBuf, int32_t errLen);",
       "extern int32_t PpBoxCloseIdleConnections(char* errBuf, int32_t errLen);")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go-source", required=True, type=Path, help="OHOS Go Git clone; read only")
    parser.add_argument("--box-source", required=True, type=Path, help="sing-box Git clone; read only")
    parser.add_argument("--native-sdk", required=True, type=Path, help="Native SDK root containing llvm/ and sysroot/")
    parser.add_argument("--bootstrap-root", required=True, type=Path, help="host Go GOROOT (Go 1.24.6 or later)")
    parser.add_argument("--work-dir", required=True, type=Path, help="new directory outside the inputs; never reused")
    parser.add_argument("--expect-sha256", help="fail unless libppsingbox.so has this SHA-256")
    parser.add_argument("--jobs", type=int, default=4, help="Go build parallelism (GOMAXPROCS and -p; default: 4)")
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be >= 1")
    go_source, box_source, sdk, bootstrap, work = (
        path.expanduser().resolve() for path in
        (args.go_source, args.box_source, args.native_sdk, args.bootstrap_root, args.work_dir))
    if args.expect_sha256 is not None and (len(args.expect_sha256) != 64 or
                                           any(c not in "0123456789abcdef" for c in args.expect_sha256)):
        parser.error("--expect-sha256 must be 64 lowercase hex characters")
    adapter = Path(__file__).resolve().parent
    root = adapter.parents[2]
    patches = [root / name for name in PATCHES]
    wrapper = adapter / "box_session.go.fixture"
    owner = adapter / "session_owner.go.fixture"
    tun = adapter / "harmony_tun.go.fixture"
    tun_test = adapter / "tests/harmony_tun_test.go.fixture"
    monitor = adapter / "network_monitor.go.fixture"
    monitor_test = adapter / "tests/network_monitor_test.go.fixture"
    for path in (go_source, box_source, wrapper, owner, tun, tun_test, monitor, monitor_test, *patches,
                 sdk / "sysroot", bootstrap / "bin/go", sdk / "llvm/bin/clang",
                 sdk / "llvm/bin/llvm-readelf"):
        if not path.exists():
            parser.error(f"missing input: {path}")
    if any(work == root or root in work.parents for root in (go_source, box_source, sdk, bootstrap)):
        parser.error("work directory must be outside input trees")
    if work.exists():
        parser.error("work directory already exists; choose a new path")
    for clone, commit in ((go_source, GO_COMMIT), (box_source, BOX_COMMIT)):
        found = subprocess.run(["git", "-C", str(clone), "rev-parse", "--verify", "-q", f"{commit}^{{commit}}"],
                               capture_output=True, text=True).stdout.strip()
        if found != commit:
            parser.error(f"pinned commit {commit} is unavailable in {clone}")

    work.mkdir(parents=True)
    for name in ("go", "box", "wrapper", "cache", "tmp", "gopath", "artifacts", "logs"):
        (work / name).mkdir()
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("GO", "CGO_")) and key not in ("CC", "CXX", "CFLAGS", "CXXFLAGS", "LDFLAGS", "SDKROOT")}
    env.update(GOTOOLCHAIN="local", GOENV="off", GOWORK="off", GOPROXY="off", GOSUMDB="off",
               GOMAXPROCS=str(args.jobs), GOCACHE=str(work / "cache"), GOTMPDIR=str(work / "tmp"),
               TMPDIR=str(work / "tmp"), GOPATH=str(work / "gopath"), GOROOT_BOOTSTRAP=str(bootstrap))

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
    sources = {}
    for name, clone, commit, target in (("go", go_source, GO_COMMIT, work / "go"),
                                        ("box", box_source, BOX_COMMIT, work / "box")):
        archive = work / f"{name}-source.tar"
        run(f"export-{name}", ["git", "-C", clone, "archive", "--format=tar", f"--output={archive}", commit])
        sources[f"{name}-source.tar"] = sha256(archive)
        run(f"extract-{name}", ["tar", "-xf", archive, "-C", target])
    # Apply only to the exported tree, even when the build directory is inside a Git checkout.
    run("apply-patches", ["git", "apply", "--unidiff-zero", *patches], cwd=work / "box",
        extra={"GIT_CEILING_DIRECTORIES": str(work)})
    run("make", ["bash", "make.bash"], cwd=work / "go/src")
    go = work / "go/bin/go"
    built = {"GOROOT": str(work / "go")}
    if run("go-version", [go, "version"], extra=built).split()[-2:-1] != [GO_VERSION]:
        raise SystemExit(f"FAIL: built toolchain is not {GO_VERSION}")
    if "openharmony/arm64" not in run("targets", [go, "tool", "dist", "list"], extra=built).splitlines():
        raise SystemExit("FAIL: built toolchain does not list openharmony/arm64")

    (work / "wrapper/main.go").write_bytes(wrapper.read_bytes())
    (work / "wrapper/session_owner.go").write_bytes(owner.read_bytes())
    (work / "wrapper/network_monitor.go").write_bytes(monitor.read_bytes())
    (work / "wrapper/network_monitor_test.go").write_bytes(monitor_test.read_bytes())
    (work / "wrapper/harmony_tun.go").write_bytes(tun.read_bytes())
    (work / "wrapper/harmony_tun_test.go").write_bytes(tun_test.read_bytes())
    cc = work / "ohos-clang"
    cc.write_text("#!/bin/sh\nexec " + shlex.quote(str(sdk / "llvm/bin/clang")) +
                  " --target=aarch64-linux-ohos " + shlex.quote(f"--sysroot={sdk / 'sysroot'}") +
                  ' -D__MUSL__ "$@"\n')
    cc.chmod(0o755)
    target = built | {"GOOS": "openharmony", "GOARCH": "arm64", "CGO_ENABLED": "1", "CC": shlex.quote(str(cc))}
    # Module downloads are verified against the pinned go.sum and the public checksum database.
    fetch = {"GOPROXY": "https://proxy.golang.org", "GOSUMDB": "sum.golang.org", "GOFLAGS": "-mod=readonly"}
    run("download", [go, "mod", "download"], cwd=work / "box", extra=target | fetch)
    run("verify", [go, "mod", "verify"], cwd=work / "box", extra=target)
    # OHOS Go also selects Linux sources. Check what the target actually compiles, not the host.
    process_files = run("process-sources", [go, "list", "-mod=readonly", f"-tags={TAGS}",
                        "-f", "{{range .GoFiles}}{{println .}}{{end}}", "./common/process"],
                        cwd=work / "box", extra=target).splitlines()
    if "searcher_stub.go" not in process_files or {"searcher_linux.go", "socket_diag_linux.go"}.intersection(process_files):
        raise SystemExit("FAIL: expected the unsupported process searcher without Linux socket diagnostics")
    run("monitor-test", [go, "test", "-count=1", "-timeout=30s", "-mod=readonly",
                         work / "wrapper/network_monitor.go", work / "wrapper/network_monitor_test.go"],
        cwd=work / "box", extra=built)
    run("tun-test", [go, "test", "-count=1", "-timeout=30s", "-mod=readonly",
                     work / "wrapper/harmony_tun.go", work / "wrapper/harmony_tun_test.go"],
        cwd=work / "box", extra=built)
    library = work / "artifacts/libppsingbox.so"
    run("c-shared", [go, "build", f"-p={args.jobs}", "-trimpath", "-mod=readonly", "-buildmode=c-shared", f"-tags={TAGS}",
                     f"-ldflags={LDFLAGS}", "-o", library, work / "wrapper/main.go", work / "wrapper/session_owner.go",
                     work / "wrapper/network_monitor.go", work / "wrapper/harmony_tun.go"],
        cwd=work / "box", extra=target)

    header = library.with_suffix(".h").read_text()
    for declaration in ABI:
        if declaration not in header:
            raise SystemExit(f"FAIL: generated header lacks {declaration}")
    elf = run("elf-header", [sdk / "llvm/bin/llvm-readelf", "-h", library])
    if "ELF64" not in elf or "AArch64" not in elf or "DYN" not in elf:
        raise SystemExit("FAIL: expected an ELF64 AArch64 shared object")
    sonames = [line for line in run("dynamic", [sdk / "llvm/bin/llvm-readelf", "-d", library]).splitlines()
               if "(SONAME)" in line]
    if len(sonames) != 1 or "[libppsingbox.so]" not in sonames[0]:
        raise SystemExit("FAIL: expected SONAME libppsingbox.so")
    info = run("build-info", [go, "version", "-m", library], extra=built)
    if f"-tags={TAGS}" not in info or "GOOS=openharmony" not in info:
        raise SystemExit("FAIL: build info does not record the pinned tags and target")

    manifest = {"go_commit": GO_COMMIT, "box_commit": BOX_COMMIT, "tags": TAGS, "ldflags": LDFLAGS,
                "sources": sources, "wrapper": sha256(wrapper), "session_owner": sha256(owner),
                "harmony_tun": sha256(tun), "network_monitor": sha256(monitor), "patches": {name: sha256(root / name) for name in PATCHES},
                "artifacts": {path.name: sha256(path) for path in sorted((work / "artifacts").iterdir())},
                "runtime": "NOT RUN"}
    (work / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    actual = manifest["artifacts"]["libppsingbox.so"]
    if args.expect_sha256 and actual != args.expect_sha256:
        print(f"FAIL: libppsingbox.so {actual} != expected {args.expect_sha256}; {work}", file=sys.stderr)
        raise SystemExit(1)
    print(f"PASS libppsingbox.so {actual}{' (matches expected)' if args.expect_sha256 else ''}; "
          f"runtime NOT RUN. Results: {work}")


if __name__ == "__main__":
    main()
