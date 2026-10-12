#!/usr/bin/env python3
"""Select explicit probe inputs, then clean and build the unsigned Native host."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import zipfile


def has_probe_soname(elf, expected=b"libppgoprobe.so"):
    """Read SONAME from the already validated ELF64 little-endian input."""
    try:
        phoff = struct.unpack_from("<Q", elf, 32)[0]
        phsize, phcount = struct.unpack_from("<HH", elf, 54)
        if phoff < 64 or phsize < 56 or phcount == 0 or phoff + phsize * phcount > len(elf):
            return False
        loads, dynamic = [], None
        for index in range(phcount):
            kind, _, offset, address, _, size, _, _ = struct.unpack_from("<IIQQQQQQ", elf, phoff + index * phsize)
            if offset + size > len(elf):
                return False
            if kind == 1:
                loads.append((address, offset, size))
            elif kind == 2:
                if dynamic is not None or size == 0 or size % 16 != 0:
                    return False
                dynamic = (offset, size)
        if dynamic is None:
            return False
        entries = {}
        terminated = False
        for pos in range(dynamic[0], dynamic[0] + dynamic[1], 16):
            tag, value = struct.unpack_from("<qQ", elf, pos)
            if tag == 0:
                terminated = True
                break
            if tag in (5, 10, 14):
                if tag in entries:
                    return False
                entries[tag] = value
        if not terminated or any(tag not in entries for tag in (5, 10, 14)):
            return False
        strtab, strsize, soname = entries[5], entries[10], entries[14]
        if strsize == 0 or soname >= strsize:
            return False
        for address, offset, size in loads:
            if address <= strtab and strtab + strsize <= address + size:
                table = offset + strtab - address
                start = table + soname
                end = elf.find(b"\0", start, table + strsize)
                return end >= start and elf[start:end] == expected
    except (struct.error, OverflowError):
        return False
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=("native-only", "go", "singbox"))
    parser.add_argument("--go-artifacts", type=Path, help="directory containing libppgoprobe.so and libppgoprobe.h")
    parser.add_argument("--singbox-artifacts", type=Path,
                        help="directory containing libppsingbox.so and libppsingbox.h (box session ABI)")
    args = parser.parse_args()
    project = Path(__file__).resolve().parent
    inputs = project / ".probe-inputs"
    payloads = {}
    if args.mode == "go":
        if args.go_artifacts is None:
            parser.error("go mode requires --go-artifacts; no fallback to native-only")
        source = args.go_artifacts.expanduser().resolve()
        for name in ("libppgoprobe.so", "libppgoprobe.h"):
            path = source / name
            if not path.is_file():
                parser.error(f"missing Go input: {name}")
            payloads[name] = path.read_bytes()
        elf = payloads["libppgoprobe.so"]
        if (len(elf) < 64 or elf[:6] != b"\x7fELF\x02\x01" or
                struct.unpack_from("<HH", elf, 16) != (3, 183)):
            parser.error("Go library must be an ELF64 little-endian AArch64 shared object")
        if b"extern int64_t PpGoAdd(int32_t a, int32_t b);" not in payloads["libppgoprobe.h"]:
            parser.error("Go header does not match int64_t PpGoAdd(int32_t, int32_t)")
        required_abi = (
            b"extern int32_t PpGoSessionStart(uint32_t id);",
            b"extern int32_t PpGoSessionStartObserved(uint32_t id, uintptr_t observer, uintptr_t context);",
            b"extern int32_t PpGoSessionNext(uint32_t id, uint32_t* sequence, uint32_t* checksum);",
            b"extern void PpGoSessionCancel(uint32_t id);",
            b"extern void PpGoSessionJoin(uint32_t id);",
            b"extern void PpGoSessionRelease(uint32_t id);",
            b"extern uint64_t PpGoSessionMetric(uint32_t id, int32_t metric);",
        )
        if any(declaration not in payloads["libppgoprobe.h"] for declaration in required_abi):
            parser.error("Go header does not match the session probe ABI; rebuild native-core")
        if not has_probe_soname(elf):
            parser.error("Go library requires SONAME libppgoprobe.so; rebuild with native-core/build_probe.py")
    elif args.go_artifacts is not None:
        parser.error("--go-artifacts is only valid in go mode")
    if args.mode == "singbox":
        if args.singbox_artifacts is None:
            parser.error("singbox mode requires --singbox-artifacts; no fallback")
        source = args.singbox_artifacts.expanduser().resolve()
        for name in ("libppsingbox.so", "libppsingbox.h"):
            path = source / name
            if not path.is_file():
                parser.error(f"missing sing-box input: {name}")
            payloads[name] = path.read_bytes()
        elf = payloads["libppsingbox.so"]
        if (len(elf) < 64 or elf[:6] != b"\x7fELF\x02\x01" or
                struct.unpack_from("<HH", elf, 16) != (3, 183)):
            parser.error("sing-box library must be an ELF64 little-endian AArch64 shared object")
        required_abi = (
            b"typedef int32_t (*pp_box_protect_fn)(int32_t fd);",
            b"typedef void (*pp_box_log_fn)(int32_t level, const char *message);",
            b"extern void PpBoxSetCallbacks(pp_box_protect_fn protect, pp_box_log_fn logFn);",
            b"extern int64_t PpBoxMetric(int32_t kind);",
            b"extern int32_t PpBoxStart(int32_t tunFd, char* config, char* workDir, char* errBuf, int32_t errLen);",
            b"extern int32_t PpBoxClose(char* errBuf, int32_t errLen);",
        )
        if any(declaration not in payloads["libppsingbox.h"] for declaration in required_abi):
            parser.error("sing-box header does not match the box session ABI; rebuild box_session.go.fixture")
        if not has_probe_soname(elf, b"libppsingbox.so"):
            parser.error("sing-box library requires SONAME libppsingbox.so")
    elif args.singbox_artifacts is not None:
        parser.error("--singbox-artifacts is only valid in singbox mode")
    cli = shutil.which("devecocli")
    if cli is None:
        parser.error("devecocli is required")

    # Validate every input before replacing only this probe's generated files.
    inputs.mkdir(exist_ok=True)
    # Exactly one Go runtime may be packaged; remove every other mode's inputs.
    for name in ("libppgoprobe.so", "libppgoprobe.h", "libppsingbox.so", "libppsingbox.h"):
        if name in payloads:
            (inputs / name).write_bytes(payloads[name])
        else:
            (inputs / name).unlink(missing_ok=True)
    (inputs / "mode.cmake").write_text(
        f"set(PP_GO_PROBE_ENABLED {'ON' if args.mode == 'go' else 'OFF'})\n"
        f"set(PP_SINGBOX_ENABLED {'ON' if args.mode == 'singbox' else 'OFF'})\n"
    )
    (inputs / "inputs.json").write_text(json.dumps({
        "mode": args.mode,
        "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in payloads.items()},
    }, indent=2) + "\n")
    # Profile store sources (ADR 0009) are copied, not imported: ArkTS rejects imports outside the project.
    store = next((parent / "modules/profile-store" for parent in project.parents
                  if (parent / "modules/profile-store/Index.ts").is_file()), None)
    if store is None:
        parser.error("modules/profile-store not found above the probe")
    generated = project / "entry/src/main/ets/generated/profile-store"
    shutil.rmtree(generated, ignore_errors=True)
    shutil.copytree(store, generated, ignore=shutil.ignore_patterns(
        "build", "oh_modules", "*.json5", "hvigorfile.ts", "BuildProfile.ets", "src"))
    print(f"Probe mode: {args.mode}; cleaning previous outputs before building", flush=True)
    subprocess.run([cli, "build", "clean"], cwd=project, check=True)
    subprocess.run([cli, "build", "--modules", "entry", "--build-mode", "debug"], cwd=project, check=True)
    hap = project / "entry/build/default/outputs/default/entry-default-unsigned.hap"
    with zipfile.ZipFile(hap) as package:
        members = package.namelist()
    native_count = members.count("libs/arm64-v8a/libnativeprobe.so")
    go_members = [name for name in members if name.endswith(("/libppgoprobe.so", "/libppsingbox.so"))]
    expected_go = {"go": ["libs/arm64-v8a/libppgoprobe.so"],
                   "singbox": ["libs/arm64-v8a/libppsingbox.so"]}.get(args.mode, [])
    if native_count != 1 or go_members != expected_go:
        raise SystemExit("FAIL: HAP native library contents do not match the selected mode")
    print(f"PASS HAP library inventory: {args.mode}; device runtime NOT RUN")


if __name__ == "__main__":
    main()
