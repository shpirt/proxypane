"""Local TLS integration, no public network, no globally installed certificate."""
import http.client
import json
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import unittest


ENTRY = Path(__file__).with_name('subscription_https.py')


class Endpoint(unittest.TestCase):
    def test_verified_tls_revisions_and_bounded_observer(self):
        self.assertIsNotNone(shutil.which('openssl'), 'OpenSSL CLI required; test not executed without it')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cert, key, state = (root / n for n in ('public.pem', 'private.pem', 'state'))
            config = root / 'openssl.cnf'
            config.write_text('[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n'
                              '[dn]\nCN=fixture.local\n[ext]\nsubjectAltName=IP:127.0.0.1\n'
                              'basicConstraints=critical,CA:TRUE\nextendedKeyUsage=serverAuth\n')
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                            '-config', str(config), '-keyout', str(key), '-out', str(cert)],
                           capture_output=True, check=True, timeout=20)
            state.write_text('r1')
            cmd = [sys.executable, str(ENTRY), '--state', str(state), '--cert', str(cert), '--key', str(key),
                   '--port', '0', '--duration', '12', '--max-connections', '7']
            with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as proc:
                try:
                    ready = json.loads(proc.stdout.readline())
                    self.assertEqual(ready['event'], 'ready')
                    trusted = ssl.create_default_context(cafile=str(cert))

                    def fetch(ctx=trusted, path='/subscription'):
                        conn = http.client.HTTPSConnection('127.0.0.1', ready['port'], context=ctx, timeout=3)
                        try:
                            conn.request('GET', path)
                            response = conn.getresponse()
                            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
                            return response.status, response.read()
                        finally:
                            conn.close()

                    with self.assertRaises(ssl.SSLCertVerificationError):
                        fetch(ssl.create_default_context())
                    for rev in ('r1', 'r2'):
                        state.write_text(rev)
                        status, data = fetch()
                        self.assertEqual(status, 200)
                        synthetic = json.loads(data)
                        self.assertEqual(synthetic['route']['final'], 'fixture-' + rev)
                        self.assertEqual(synthetic['outbounds'], [{'type': 'direct', 'tag': 'fixture-' + rev}])
                        self.assertEqual([s['server'] for s in synthetic['dns']['servers']], ['192.0.2.53'])
                    state.write_text('bad')
                    status, data = fetch()
                    self.assertEqual(status, 200)
                    with self.assertRaises(json.JSONDecodeError):
                        json.loads(data)
                    state.write_text('not-an-allowed-state')
                    self.assertEqual(fetch(), (503, b''))
                    self.assertEqual(fetch(path='/subscription?do-not-log-this'), (404, b''))
                    state.write_text('r1')
                    self.assertEqual(fetch()[0], 200)  # positive control after negative cases
                    out, err = proc.communicate(timeout=5)
                    self.assertEqual(proc.returncode, 0, err)
                    self.assertNotIn('do-not-log-this', out + err)
                    events = [json.loads(line) for line in out.splitlines()]
                    self.assertEqual([e['revision'] for e in events if e['event'] == 'subscription_request'],
                                     ['r1', 'r2', 'bad', None, 'r1'])
                    self.assertEqual(sum(e['event'] == 'other_request' for e in events), 1)
                    self.assertEqual(sum(e['event'] == 'incomplete' for e in events), 1)
                    self.assertEqual(events[-1]['event'], 'end')
                    self.assertEqual(events[-1]['connections'], 7)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait(timeout=5)


if __name__ == '__main__':
    unittest.main()
