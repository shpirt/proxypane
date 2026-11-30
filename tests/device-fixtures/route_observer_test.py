"""Offline wire-level controls for the two independent observers. No system resolver changes."""
from contextlib import contextmanager
import http.client
import ipaddress
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import unittest


@contextmanager
def server(role, limit):
    cmd = [sys.executable, str(Path(__file__).with_name('route_observer.py')), role,
           '--marker', 'aa110022', '--port', '0', '--limit', str(limit), '--duration', '8']
    with subprocess.Popen(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as p:
        try:
            ready = json.loads(p.stdout.readline())
            yield p, ready['port']
        finally:
            if p.poll() is None:
                p.kill()
            p.wait(timeout=3)


class RouteObserver(unittest.TestCase):
    def observe(self, p):
        out, err = p.communicate(timeout=4)
        self.assertEqual(p.returncode, 0, err)
        for forbidden in ('sensitive', '127.0.0.1', '::1'):
            self.assertNotIn(forbidden, out + err)
        return [json.loads(line) for line in out.splitlines()]

    def test_bounded_authoritative_dns(self):
        with server('dns', 4) as (p, port), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            for idx, (label, qt) in enumerate([(b'aa110022', 1), (b'sensitive', 1),
                                               (b'aa110022', 16), (b'AA110022', 28)]):
                edns = idx == 3
                head = struct.pack('!6H', idx, 0x100, 1, 0, 0, edns)
                question = bytes([len(label)]) + label + b'\x05route\x04test\0' + struct.pack('!HH', qt, 1)
                opt = b'\0\0\x29\x04\xd0' + bytes(6) if edns else b''
                s.sendto(head + question + opt, ('127.0.0.1', port))
                if idx in (1, 2):
                    s.settimeout(0.15)
                    with self.assertRaises(TimeoutError):
                        s.recvfrom(512)
                else:
                    s.settimeout(2)
                    reply = s.recvfrom(512)[0]
                    addr = ipaddress.ip_address('::1' if qt == 28 else '127.0.0.1').packed
                    self.assertEqual(reply, struct.pack('!6H', idx, 0x8500, 1, 1, 0, 0) + question +
                                     struct.pack('!HHHIH', 0xc00c, qt, 1, 0, len(addr)) + addr)
            events = self.observe(p)
            self.assertEqual([e['event'] for e in events], ['answer', 'ignored', 'ignored', 'answer', 'end'])
            self.assertEqual([e['family'] for e in events if 'family' in e], ['A', 'AAAA'])
            self.assertEqual(events[-1]['received'], 4)

    def test_destination_marker_only(self):
        with server('destination', 3) as (p, port):
            for path, status in [('/marker/aa110022', 204), ('/sensitive', 404), ('/marker/aa110022', 204)]:
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
                try:
                    conn.request('GET', path, headers={'X-Test': 'sensitive'})
                    self.assertEqual(conn.getresponse().status, status)
                finally:
                    conn.close()
            events = self.observe(p)
            self.assertEqual([e['event'] for e in events], ['arrival', 'ignored', 'arrival', 'end'])
            self.assertEqual([e['marker'] for e in events if 'marker' in e], ['aa110022'] * 2)
            self.assertEqual(events[-1]['received'], 3)


if __name__ == '__main__':
    unittest.main()
