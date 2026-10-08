#!/usr/bin/env python3
"""Bounded HTTP endpoint for the sing-box protect-coverage experiment.

Serves exactly two paths on one address/port for --duration seconds:
  /rs.json        a sing-box source rule-set (one reserved-address rule)
  /generate_204   an empty 204 for urltest probes
Every request is logged as one JSON line (client address, path, status,
UTC and monotonic time). Other paths get 404. Logs contain network
addresses and belong in private evidence, not the repository.
"""

import argparse
import datetime
import ipaddress
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RULE_SET = json.dumps({"version": 2, "rules": [{"ip_cidr": ["192.0.2.99/32"]}]}).encode()


def make_handler(stream, lock):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):  # Replace default stderr logging.
            pass

        def record(self, status):
            line = json.dumps({
                "utc": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds"),
                "monotonic": round(time.monotonic(), 3),
                "client": f"{self.client_address[0]}:{self.client_address[1]}",
                "path": self.path[:80], "status": status,
                "agent": (self.headers.get("User-Agent") or "")[:60],
            }, sort_keys=True)
            with lock:
                print(line, flush=True)
                if stream:
                    stream.write(line + "\n")
                    stream.flush()

        def do_GET(self):
            if self.path == "/rs.json":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(RULE_SET)))
                self.end_headers()
                self.wfile.write(RULE_SET)
                self.record(200)
            elif self.path == "/generate_204":
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                self.record(204)
            else:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()
                self.record(404)

        do_HEAD = do_GET

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bind", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--duration", type=float, default=600)
    parser.add_argument("--log")
    args = parser.parse_args()
    address = ipaddress.IPv4Address(args.bind)
    if address.is_loopback or address.is_multicast or address.is_unspecified or address.is_reserved:
        parser.error("--bind must be a unicast host address")
    if not 1024 <= args.port <= 65535 or not 0 < args.duration <= 1800:
        parser.error("port 1024-65535, duration 0-1800 s")
    stream = open(args.log, "a", encoding="utf-8") if args.log else None
    server = ThreadingHTTPServer((str(address), args.port), make_handler(stream, threading.Lock()))
    server.timeout = 1
    deadline = time.monotonic() + args.duration
    print(json.dumps({"event": "listening", "bind": f"{address}:{args.port}"}), flush=True)
    try:
        while time.monotonic() < deadline:
            server.handle_request()
    finally:
        server.server_close()
        if stream:
            stream.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
