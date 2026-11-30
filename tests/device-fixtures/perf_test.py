"""Offline end-to-end collector/analysis regression; never contacts a hdc device."""
import contextlib
import io
import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import unittest
from unittest.mock import patch

import perf_capture as perf


class Capture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.proc = self.root / 'proc'
        self.pid_dir = self.proc / '4242'
        (self.pid_dir / 'fd').mkdir(parents=True)
        for fd in ['0', '2']:
            (self.pid_dir / 'fd' / fd).touch()
        self.stat = [0] * 30
        self.stat[14 - 3] = 321
        self.stat[15 - 3] = 12
        self.stat[22 - 3] = 900
        self.stats()
        (self.pid_dir / 'status').write_text('Name:\tprivate\nVmRSS:\t101 kB\nThreads:\t2\n')
        (self.proc / 'uptime').write_text('100.25 0.00\n')
        self.hdc = self.root / 'hdc'
        self.hdc.write_text('#!/bin/sh\n[ "$1" = -t ] && [ "$2" = test-only ] && [ "$3" = shell ] || exit 31\nexec sh -c "$4"\n')
        self.hdc.chmod(0o755)
        self.pidof('echo 4242')
        self.script = perf.COLLECTOR.read_text().replace('proc=/proc', 'proc=' + shlex.quote(str(self.proc)))
        path = patch.dict(os.environ, {'PATH': str(self.root) + ':' + os.environ['PATH']})
        path.start()
        self.addCleanup(path.stop)

    def stats(self):
        (self.pid_dir / 'stat').write_text('4242 (name with ) space) S ' + ' '.join(map(str, self.stat[1:])) + '\n')

    def pidof(self, body):
        path = self.root / 'pidof'
        path.write_text('#!/bin/sh\n[ "$1" = com.fixture:vpn ] || exit 1\n' + body + '\n')
        path.chmod(0o755)

    def sample(self):
        return perf.sample(str(self.hdc), 'test-only', 'com.fixture:vpn', self.script)

    def test_read_only_shell_aggregates_and_refusals(self):
        data, reason = self.sample()
        self.assertEqual(reason, None)
        self.assertEqual(data, {'pid': 4242, 'start_ticks': 900, 'uptime_s': 100.25, 'rss_kib': 101,
                                'fds': 2, 'threads': 2, 'cpu_ticks': 333})
        self.pidof('echo "4242 4243"')
        self.assertEqual(self.sample(), (None, 'target_not_unique'))
        self.pidof('exit 1')
        self.assertEqual(self.sample(), (None, 'target_unavailable'))
        seen = shlex.quote(str(self.root / 'seen'))
        self.pidof('if [ -f ' + seen + ' ]; then echo 4243; else touch ' + seen + '; echo 4242; fi')
        self.assertEqual(self.sample(), (None, 'target_changed'))
        self.pidof('echo 4242')
        blocked_ls = self.root / 'ls'
        blocked_ls.write_text('#!/bin/sh\necho secret-raw-os-diagnostic >&2\nexit 13\n')
        blocked_ls.chmod(0o755)
        self.assertEqual(self.sample(), (None, 'fd_read_failed'))
        (self.pid_dir / 'fd').rename(self.pid_dir / 'no-fd')
        self.assertEqual(self.sample(), (None, 'fd_read_failed'))
        (self.pid_dir / 'no-fd').rename(self.pid_dir / 'fd')
        blocked_ls.unlink()
        (self.pid_dir / 'fd' / 'bad').touch()
        self.assertEqual(self.sample(), (None, 'fd_invalid_format'))
        (self.pid_dir / 'fd' / 'bad').unlink()
        (self.pid_dir / 'status').write_text('Threads: 3\n')
        self.assertEqual(self.sample(), (None, 'status_unavailable'))

    def test_basic_never_enumerates_fds_and_cannot_pass_as_full(self):
        marker = self.root / 'ls-called'
        ls = self.root / 'ls'
        ls.write_text('#!/bin/sh\ntouch ' + shlex.quote(str(marker)) + '\nexit 13\n')
        ls.chmod(0o755)
        args = ['--hdc', str(self.hdc), '--device', 'test-only', '--process', 'com.fixture:vpn',
                '--window', 'idle', '--samples', '1']
        with patch.object(Path, 'read_text', return_value=self.script):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(perf.main(args + ['--metrics', 'basic']), 0)
            rows = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertFalse(marker.exists())
            self.assertEqual(rows[0]['metrics'], 'basic'); self.assertNotIn('fds', rows[0])
            self.assertEqual(rows[0]['cpu_ticks'], 333)
            self.assertEqual(rows[-1]['metric_fields'], ['rss_kib', 'threads', 'cpu_ticks'])
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(perf.main(args), 2)
            rows = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertTrue(marker.exists())
            self.assertEqual(rows[0]['reason'], 'fd_read_failed')
            self.assertEqual(rows[-1]['metrics'], 'full'); self.assertEqual(rows[-1]['result'], 'NOT RUN')
        # A valid basic wire row returned to a full request is a protocol error.
        forced = self.script.replace('metrics=${2:-full}', 'metrics=basic')
        self.assertEqual(perf.sample(str(self.hdc), 'test-only', 'com.fixture:vpn', forced), (None, 'invalid_observation'))

    def test_stat_read_format_and_process_lifecycle_are_distinct(self):
        stat = self.pid_dir / 'stat'
        stat.unlink()
        self.assertEqual(self.sample(), (None, 'stat_read_failed'))  # same PID, no evidence of EACCES
        seen = shlex.quote(str(self.root / 'seen'))
        self.pidof('if [ -f ' + seen + ' ]; then exit 1; else touch ' + seen + '; echo 4242; fi')
        self.assertEqual(self.sample(), (None, 'target_lost'))
        self.pidof('echo 4242')
        for malformed in ('', 'private-raw-stat', '11 (unexpected PID) S ' + '0 ' * 30):
            stat.write_text(malformed)
            self.assertEqual(self.sample(), (None, 'stat_invalid_format'))
        self.stats()
        stat.write_text(stat.read_text().replace(') S ', ') Z '))
        self.assertEqual(self.sample(), (None, 'target_exited'))

    def test_missing_tools_are_not_read_errors(self):
        import shutil
        only = self.root / 'only'
        only.mkdir()
        for command in ('sh', 'ls'):
            (only / command).symlink_to(shutil.which(command))
        with patch.dict(os.environ, {'PATH': str(only)}):
            self.assertEqual(self.sample(), (None, 'pidof_missing'))
            (only / 'pidof').symlink_to(self.root / 'pidof')
            self.assertIsNone(shutil.which('awk'))
            data, reason = self.sample()
            self.assertIsNone(reason)
            self.assertEqual(data['cpu_ticks'], 333)
            (only / 'ls').unlink()
            self.assertEqual(self.sample(), (None, 'ls_missing'))

    def test_shell_rejects_malformed_numbers_without_returning_original_data(self):
        for index in (11, 12, 19):
            old = self.stat[index]; self.stat[index] = '1*'; self.stats()
            self.assertEqual(self.sample(), (None, 'stat_invalid_format'))
            self.stat[index] = old
        self.stats()
        for invalid in ('1.', '1.2.3', '-3', 'private'):
            (self.proc / 'uptime').write_text(invalid + ' 0.00\n')
            self.assertEqual(self.sample(), (None, 'clock_invalid_format'))
        # Missing trailing newline (and CR) must still parse cleanly; missing file is clock_read_failed.
        (self.proc / 'uptime').write_text('200.50\r')
        data, reason = self.sample()
        self.assertIsNone(reason)
        self.assertEqual(data['uptime_s'], 200.5)
        (self.proc / 'uptime').unlink()
        self.assertEqual(self.sample(), (None, 'clock_read_failed'))
        self.assertEqual(perf.sample(str(self.hdc), 'test-only', 'com.fixture:vpn', self.script, metrics='bogus'),
                         (None, 'invalid_metrics'))

    @unittest.skipUnless(Path('/proc/self/stat').is_file(), 'real /proc only on Linux; synthetic shell test still runs')
    def test_actual_local_test_process(self):
        self.pidof('echo ' + str(os.getpid()))
        obs, reason = perf.sample(str(self.hdc), 'test-only', 'com.fixture:vpn', perf.COLLECTOR.read_text())
        self.assertIsNone(reason)
        self.assertEqual(obs['pid'], os.getpid())
        self.assertGreater(obs['rss_kib'], 0)

    def test_trend_breaks_and_missing_never_equal_a_good_window(self):
        first, _ = self.sample()
        sequence = [(first, None), (dict(first, uptime_s=101.25, cpu_ticks=334), None),
                    (dict(first, start_ticks=901), None), (dict(first, start_ticks=901, uptime_s=50), None),
                    (None, 'fd_read_failed'), (first, None)]
        with patch.object(perf, 'sample', side_effect=sequence), patch.object(perf.time, 'sleep'), \
             contextlib.redirect_stdout(io.StringIO()) as out:
            code = perf.main(['--device', 'test-only', '--process', 'com.fixture:vpn', '--window', 'idle', '--samples', '6'])
        self.assertEqual(code, 2)
        rows = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual((rows[1]['elapsed_s'], rows[1]['cpu_delta_ticks']), (1, 1))
        self.assertEqual([r['gap'] for r in rows if 'gap' in r], ['new_generation', 'counter_or_clock_reset'])
        self.assertNotIn('cpu_delta_ticks', rows[5])
        self.assertEqual((rows[-1]['result'], rows[-1]['contiguous_intervals']), ('NOT RUN', 1))


if __name__ == '__main__':
    unittest.main()
