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


def has_probe_soname(elf):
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
                return end >= start and elf[start:end] == b"libppgoprobe.so"
    except (struct.error, OverflowError):
        return False
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=("native-only", "go"))
    parser.add_argument("--go-artifacts", type=Path, help="directory containing libppgoprobe.so and libppgoprobe.h")
    args = parser.parse_args()
    project = Path(__file__).resolve().parent
    inputs = project / ".probe-inputs"
    library = inputs / "libppgoprobe.so"
    header = inputs / "libppgoprobe.h"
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
    cli = shutil.which("devecocli")
    if cli is None:
        parser.error("devecocli is required")

    # Validate every input before replacing only this probe's generated files.
    inputs.mkdir(exist_ok=True)
    if args.mode == "go":
        library.parent.mkdir(parents=True, exist_ok=True)
        library.write_bytes(payloads["libppgoprobe.so"])
        header.write_bytes(payloads["libppgoprobe.h"])
    else:
        library.unlink(missing_ok=True)
        header.unlink(missing_ok=True)
    (inputs / "mode.cmake").write_text(
        f"set(PP_GO_PROBE_ENABLED {'ON' if args.mode == 'go' else 'OFF'})\n"
    )
    (inputs / "inputs.json").write_text(json.dumps({
        "mode": args.mode,
        "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in payloads.items()},
    }, indent=2) + "\n")
    print(f"Probe mode: {args.mode}; cleaning previous outputs before building", flush=True)
    subprocess.run([cli, "build", "clean"], cwd=project, check=True)
    subprocess.run([cli, "build", "--modules", "entry", "--build-mode", "debug"], cwd=project, check=True)
    hap = project / "entry/build/default/outputs/default/entry-default-unsigned.hap"
    with zipfile.ZipFile(hap) as package:
        members = package.namelist()
    native_count = members.count("libs/arm64-v8a/libnativeprobe.so")
    go_members = [name for name in members if name.endswith("/libppgoprobe.so")]
    expected_go = ["libs/arm64-v8a/libppgoprobe.so"] if args.mode == "go" else []
    if native_count != 1 or go_members != expected_go:
        raise SystemExit("FAIL: HAP native library contents do not match the selected mode")
    print(f"PASS HAP library inventory: {args.mode}; device runtime NOT RUN")


if __name__ == "__main__":
    main()
