#!/usr/bin/env python3
"""Dedicated, bounded DNS or HTTP observer for one synthetic route marker. Never forwards."""
import argparse
import ipaddress
import json
import re
import socket
import struct
import time


def isolated(address):
    # Deliberately exclude INADDR_ANY, broadcast, multicast, link-local and public listeners.
    return address.is_loopback or any(address.version == net.version and address in net
                                      for net in map(ipaddress.ip_network, ('10.0.0.0/8', '172.16.0.0/12',
                                                                          '192.168.0.0/16', 'fc00::/7')))


def event(kind, **values):
    print(json.dumps({'event': kind, 'monotonic_s': round(time.monotonic(), 3), **values}), flush=True)


def dns_reply(query, marker, v4, v6):
    # Exact one-question IN queries only. No arbitrary names copied to replies or logs.
    if len(query) < 12 or len(query) > 512:
        return None
    ident, flags, qd, an, ns, ar = struct.unpack_from('!6H', query)
    if flags & ~0x0110 or (qd, an, ns) != (1, 0, 0) or ar not in (0, 1):
        return None
    name = b''.join(bytes([len(s)]) + s for s in [marker.encode(), b'route', b'test']) + b'\0'
    end = 12 + len(name) + 4
    if len(query) < end or query[12:end - 4].lower() != name:
        return None
    suffix = query[end:]
    if ar:
        # Accept a single standard empty EDNS(0) OPT, never advertise additional capabilities.
        if len(suffix) != 11 or suffix[:3] != b'\0\0\x29' or suffix[5:11] != b'\0' * 6:
            return None
    elif suffix:
        return None
    qt, qc = struct.unpack_from('!HH', query, end - 4)
    if qt not in (1, 28) or qc != 1:
        return None
    data = (v4 if qt == 1 else v6).packed
    head = struct.pack('!6H', ident, 0x8400 | (flags & 0x0100), 1, 1, 0, 0)
    answer = struct.pack('!HHHIH', 0xc00c, qt, 1, 0, len(data)) + data
    return head + query[12:end] + answer, 'A' if qt == 1 else 'AAAA'


def destination(conn, marker, deadline):
    buf = bytearray()
    while b'\r\n\r\n' not in buf:
        left = deadline - time.monotonic()
        if left <= 0 or len(buf) >= 4096:
            return False
        conn.settimeout(left)
        chunk = conn.recv(min(1024, 4096 - len(buf)))
        if not chunk:
            return False
        buf.extend(chunk)
    first = bytes(buf.partition(b'\r\n')[0]); prefix = f'GET /marker/{marker} HTTP/1.'.encode()
    ok = first in (prefix + b'0', prefix + b'1')
    if ok:
        event('arrival', marker=marker)  # Receipt is evidence even if client disconnects before reply.
    conn.sendall(b'HTTP/1.1 ' + (b'204 No Content' if ok else b'404 Not Found') +
                 b'\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    return ok


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('role', choices=('dns', 'destination'))
    p.add_argument('--marker', required=True, help='fresh synthetic 8-digit lowercase hex case ID, never a credential')
    p.add_argument('--bind', type=ipaddress.ip_address, default='127.0.0.1')
    p.add_argument('--port', type=int, required=True, help='0 allocates an ephemeral port for host checks')
    p.add_argument('--ipv4', type=ipaddress.IPv4Address, default='127.0.0.1')
    p.add_argument('--ipv6', type=ipaddress.IPv6Address, default='::1')
    p.add_argument('--duration', type=int, default=90)
    p.add_argument('--limit', type=int, default=24)
    a = p.parse_args()
    if not re.fullmatch('[0-9a-f]{8}', a.marker) or not all(map(isolated, (a.bind, a.ipv4, a.ipv6))):
        p.error('require a synthetic marker and loopback or isolated private addresses')
    if not (a.port == 0 or 1024 <= a.port <= 65535) or not (1 <= a.duration <= 300 and 1 <= a.limit <= 128):
        p.error('invalid port, time or request limit')
    dns = a.role == 'dns'
    deadline = time.monotonic() + a.duration
    count = 0
    with socket.socket(socket.AF_INET if a.bind.version == 4 else socket.AF_INET6,
                       socket.SOCK_DGRAM if dns else socket.SOCK_STREAM) as sock:
        if not dns:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((str(a.bind), a.port))
        if not dns:
            sock.listen(4)
        event('ready', role=a.role, port=sock.getsockname()[1])
        while count < a.limit and time.monotonic() < deadline:
            sock.settimeout(max(0.001, deadline - time.monotonic()))
            try:
                if dns:
                    query, peer = sock.recvfrom(513)
                    count += 1
                    answer = dns_reply(query, a.marker, a.ipv4, a.ipv6)
                    if answer is not None:
                        sock.sendto(answer[0], peer)
                        event('answer', marker=a.marker, family=answer[1])
                    else:
                        event('ignored')
                else:
                    conn, _ = sock.accept()
                    count += 1
                    with conn:
                        if not destination(conn, a.marker, min(deadline, time.monotonic() + 2)):
                            event('ignored')
            except TimeoutError:
                if time.monotonic() >= deadline:
                    break
                event('incomplete')
            except (ConnectionError, BrokenPipeError):
                event('incomplete')
    event('end', received=count)


if __name__ == '__main__':
    main()
