#!/usr/bin/env python3
"""Bounded TCP echo endpoint for the M1-001 protection experiment.

Binds one host address/port (a LAN or public server address), accepts at most --max-connections within
--duration seconds, reads one line (a lowercase UUID marker plus newline) per
connection with a 3-second limit, echoes exactly that line and closes. Every
accepted connection is logged as one JSON line with the peer address and
monotonic/UTC timestamps. It never forwards traffic. Logs contain network
addresses and belong in private evidence, not the repository.
"""

import argparse
import datetime
import ipaddress
import json
import re
import socket
import sys
import time

MARKER = re.compile(rb"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\n$")


def record(stream, **fields):
    fields["utc"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")
    fields["monotonic"] = round(time.monotonic(), 3)
    line = json.dumps(fields, sort_keys=True)
    print(line, flush=True)
    if stream:
        stream.write(line + "\n")
        stream.flush()


def serve_one(client, peer, stream):
    client.settimeout(3)
    data = b""
    error = ""
    try:
        while len(data) < 37 and b"\n" not in data:
            chunk = client.recv(64 - len(data))
            if not chunk:
                break
            data += chunk
    except OSError as failure:
        error = f"receive {type(failure).__name__}"
    valid = bool(MARKER.match(data))
    echoed = False
    if valid:
        try:
            client.sendall(data)
            echoed = True
        except OSError as failure:
            error = f"send {type(failure).__name__}"
    elif not error:
        error = f"invalid marker ({len(data)} bytes)"
    record(stream, event="connection", peer=f"{peer[0]}:{peer[1]}",
           marker=data[:36].decode("ascii", "replace") if valid else "", echoed=echoed, error=error)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bind", required=True, help="host IPv4 address on the test network")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--duration", type=float, default=120)
    parser.add_argument("--max-connections", type=int, default=8)
    parser.add_argument("--log", help="append JSON lines to this private file")
    args = parser.parse_args()
    address = ipaddress.IPv4Address(args.bind)
    if (address.is_loopback or address.is_multicast or address.is_unspecified or address.is_link_local
            or address.is_reserved or address in ipaddress.IPv4Network("192.0.2.0/24")):
        parser.error("--bind must be a unicast host address (not loopback/link-local/multicast/reserved)")
    if not 1024 <= args.port <= 65535 or not 0 < args.duration <= 900 or not 0 < args.max_connections <= 32:
        parser.error("port 1024-65535, duration 0-900 s, max-connections 1-32")
    stream = open(args.log, "a", encoding="utf-8") if args.log else None
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind((str(address), args.port))
    listener.listen(4)
    deadline = time.monotonic() + args.duration
    accepted = 0
    record(stream, event="listening", bind=f"{address}:{args.port}", duration=args.duration)
    try:
        while accepted < args.max_connections:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            listener.settimeout(min(remaining, 1.0))
            try:
                client, peer = listener.accept()
            except socket.timeout:
                continue
            accepted += 1
            with client:
                serve_one(client, peer, stream)
    finally:
        listener.close()
        record(stream, event="closed", accepted=accepted)
        if stream:
            stream.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
