"""Host Go cache discovery and the pinned OpenHarmony arm64 toolchain."""

import errno
import hashlib
import json
import os
from pathlib import Path
import platform
import shlex
import subprocess
import sys
import tempfile

GO_COMMIT = "d7907da022af654c5ddc24b49ecf639ed79b44a1"
GO_VERSION = "go1.26.7"


def cache_root():
    """Only the OHOS toolchain and compiler-specific objects live here."""
    override = os.environ.get("PROXYPANE_CACHE_DIR")
    if override:
        path = Path(override).expanduser()
        if not path.is_absolute():
            raise SystemExit("FAIL: PROXYPANE_CACHE_DIR must be absolute")
        return path.resolve()
    if sys.platform == "darwin":
        return Path.home() / "Library/Caches/ProxyPane"
    base = Path(os.environ.get("XDG_CACHE_HOME", ""))
    return (base if base.is_absolute() else Path.home() / ".cache") / "proxypane"


def host_caches(bootstrap):
    # Resolve Go's settings before the build replaces GOPATH and disables GOENV.
    go = bootstrap / "bin/go" if bootstrap else "go"
    env = dict(os.environ, GOTOOLCHAIN="local", GOWORK="off", GOPROXY="off", GOFLAGS="")
    if bootstrap:
        env["GOROOT"] = str(bootstrap)
    keys = ("GOMODCACHE", "GOCACHE")
    try:
        data = json.loads(subprocess.check_output([go, "env", "-json", *keys], env=env))
        caches = {k: data[k] for k in keys}
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(f"FAIL: cannot query host Go cache paths: {error}") from error
    if not all(isinstance(value, str) and Path(value).is_absolute() for value in caches.values()):
        raise SystemExit("FAIL: go env must report absolute GOMODCACHE and GOCACHE paths")
    return caches


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def export_source(run, work, name, clone, commit, target):
    archive = work / f"{name}-source.tar"
    target.mkdir(parents=True)
    run(f"export-{name}", ["git", "-C", clone, "archive", "--format=tar", f"--output={archive}", commit])
    run(f"extract-{name}", ["tar", "-xf", archive, "-C", target])
    return sha256(archive)


def validate_go(run, root):
    go = root / "bin/go"
    env = {"GOROOT": str(root)}
    version = run("go-version", [go, "version"], extra=env).split()
    if version[2:3] != [GO_VERSION]:
        raise SystemExit(f"FAIL: expected {GO_VERSION}, got {' '.join(version)}")
    if "openharmony/arm64" not in run("targets", [go, "tool", "dist", "list"], extra=env).splitlines():
        raise SystemExit("FAIL: built toolchain does not list openharmony/arm64")


def cached_go(run, dest, identity):
    try:
        info = json.loads((dest / "identity.json").read_text())
        valid = (isinstance(info, dict) and identity.items() <= info.items()
                 and info["goBinarySha256"] == sha256(dest / "go/bin/go")
                 and len(bytes.fromhex(info["archiveSha256"])) == 32)
    except (OSError, ValueError, KeyError, TypeError):
        valid = False
    if not valid:
        raise SystemExit(f"FAIL: invalid OHOS Go cache at {dest}; use a fresh cache or --cold")
    validate_go(run, dest / "go")
    return dest / "go", info["archiveSha256"]


def prepare_go(run, work, cache, go_source, bootstrap, offline):
    arch = platform.machine()
    host = platform.system().lower() + "/" + {"x86_64": "amd64", "aarch64": "arm64"}.get(arch, arch)
    identity = {"host": host, "ohosGoCommit": GO_COMMIT, "goVersion": GO_VERSION}
    dest = cache / "toolchains" / (host.replace("/", "-") + "-" + GO_COMMIT) if cache else work
    if cache and dest.exists():
        return cached_go(run, dest, identity)
    if offline or not go_source or not bootstrap:
        raise SystemExit("FAIL: no cached OHOS Go; supply --go-source and --bootstrap-root without --offline")

    def build(directory):
        root = directory / "go"
        digest = export_source(run, work, "go", go_source, GO_COMMIT, root)
        bootstrap_version = run("bootstrap-version", [bootstrap / "bin/go", "version"]).split()[2]
        run("make", ["bash", "make.bash"], cwd=root / "src", extra={"GOROOT_BOOTSTRAP": str(bootstrap)})
        validate_go(run, root)
        return identity | {"bootstrap": bootstrap_version, "archiveSha256": digest,
                           "goBinarySha256": sha256(root / "bin/go")}

    if cache:
        dest.parent.mkdir(parents=True, exist_ok=True)
        # Never publish a partial make.bash output. A concurrent builder may finish first.
        with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
            stage = Path(temp) / "toolchain"
            info = build(stage)
            (stage / "identity.json").write_text(json.dumps(info, indent=2) + "\n")
            try:
                stage.rename(dest)
            except OSError as error:
                if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                    raise
                return cached_go(run, dest, identity)
    else:
        info = build(work)
    return dest / "go", info["archiveSha256"]


def target_env(run, work, cache, sdk, goroot):
    clang = sdk / "llvm/bin/clang"
    version = run("clang-version", [clang, "--version"])
    script = ("#!/bin/sh\nexec " + shlex.quote(str(clang)) +
              " --target=aarch64-linux-ohos " + shlex.quote(f"--sysroot={sdk / 'sysroot'}") +
              ' -D__MUSL__ "$@"\n')
    env = {"GOROOT": str(goroot)}
    directory = work
    if cache:
        # cgo does not track changes to headers outside the Go package.
        metadata = sdk / "oh-uni-package.json"
        key = hashlib.sha256((GO_COMMIT + str(goroot) + script + version + sha256(clang) +
                              (sha256(metadata) if metadata.exists() else "")).encode()).hexdigest()
        directory = cache / "build" / key
        directory.mkdir(parents=True, exist_ok=True)
        env["GOCACHE"] = str(directory / "objects")
    cc = directory / "ohos-clang"
    if not cc.exists():
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as f:
            f.write(script)
        Path(f.name).chmod(0o755)
        Path(f.name).replace(cc)
    if cc.read_text() != script:
        raise SystemExit("FAIL: unexpected cached compiler wrapper")
    return env | {"GOOS": "openharmony", "GOARCH": "arm64", "CGO_ENABLED": "1", "CC": shlex.quote(str(cc))}
