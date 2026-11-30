#!/usr/bin/env python3
"""Bounded HTTPS observer for synthetic subscription lifecycle tests (no forwarding)."""
import argparse
import ipaddress
import json
from pathlib import Path
import socket
import ssl
import time


def revision_payload(revision):
    if revision == 'bad':
        return b'{"outbounds":'
    if revision not in ('r1', 'r2'):
        raise ValueError('invalid revision')
    tag = 'fixture-' + revision
    config = {'dns': {'servers': [{'type': 'udp', 'tag': 'fixture-dns', 'server': '192.0.2.53'}]},
              'outbounds': [{'type': 'direct', 'tag': tag}], 'route': {'final': tag}}
    return json.dumps(config, separators=(',', ':')).encode('ascii')


def state(path):
    # The local operator selects a fixed payload; never serve the contents of a file.
    with path.open('rb') as stream:
        value = stream.read(16)
    if value.strip() not in (b'r1', b'r2', b'bad') or len(value) == 16:
        raise ValueError('invalid revision')
    return value.strip().decode('ascii')


def observation(event, **counts):
    print(json.dumps({'event': event, 'monotonic_s': round(time.monotonic(), 3), **counts}), flush=True)


def respond(conn, deadline, revision_file):
    header = bytearray()
    while b'\r\n\r\n' not in header:
        conn.settimeout(max(0.001, deadline - time.monotonic()))
        if time.monotonic() >= deadline:
            raise TimeoutError
        data = conn.recv(2048)
        if not data:
            raise ConnectionError
        header.extend(data)
        if len(header) > 8192:
            raise ValueError('header limit')
    good_path = bytes(header.partition(b'\r\n')[0]) in (b'GET /subscription HTTP/1.1', b'GET /subscription HTTP/1.0')
    status, body, revision = '404 Not Found', b'', None
    if good_path:
        try:
            revision = state(revision_file)
            status, body = '200 OK', revision_payload(revision)
        except (OSError, ValueError):
            status = '503 Service Unavailable'
    # A request still reached the observer even if the peer subsequently closes the socket.
    observation('subscription_request' if good_path else 'other_request', revision=revision, status=int(status[:3]))
    conn.settimeout(max(0.001, deadline - time.monotonic()))
    conn.sendall(f'HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n'.encode('ascii') + body)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--cert', required=True, type=Path, help='PEM certificate chain for the test hostname')
    p.add_argument('--key', required=True, type=Path, help='private PEM key injected outside the repository')
    p.add_argument('--state', required=True, type=Path, help='operator-owned regular file: r1, r2 or bad')
    p.add_argument('--bind', default='127.0.0.1', type=ipaddress.ip_address)
    p.add_argument('--port', type=int, default=8443, help='0 selects a port (offline tests only)')
    p.add_argument('--duration', type=int, default=300)
    p.add_argument('--max-connections', type=int, default=64)
    args = p.parse_args()
    if args.bind.is_unspecified or args.bind.is_multicast or not (args.port == 0 or 1024 <= args.port <= 65535):
        p.error('choose one unicast address and an unprivileged port')
    if not 1 <= args.duration <= 1800 or not 1 <= args.max_connections <= 512 or not args.state.is_file():
        p.error('require a state file, duration 1..1800 and max-connections 1..512')
    state(args.state)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(args.cert, args.key, password=lambda: b'')
    deadline = time.monotonic() + args.duration
    attempts = 0
    with socket.socket(socket.AF_INET if args.bind.version == 4 else socket.AF_INET6) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((str(args.bind), args.port))
        listener.listen(8)
        observation('ready', port=listener.getsockname()[1])
        while attempts < args.max_connections and time.monotonic() < deadline:
            listener.settimeout(max(0.001, deadline - time.monotonic()))
            try:
                raw, _ = listener.accept()
            except TimeoutError:
                break
            attempts += 1
            observation('tcp_accept', number=attempts)
            with raw:
                until = min(deadline, time.monotonic() + 3)
                raw.settimeout(max(0.001, until - time.monotonic()))
                try:
                    with ctx.wrap_socket(raw, server_side=True) as conn:
                        respond(conn, until, args.state)
                except (OSError, ValueError):
                    observation('incomplete')
    observation('end', connections=attempts)


if __name__ == '__main__':
    main()
