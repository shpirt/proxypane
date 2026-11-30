#!/usr/bin/env python3
"""Collect only target-process aggregates over an explicitly authorized hdc observation window."""
import argparse
import json
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path


COLLECTOR = Path(__file__).with_name('perf_sample.sh')
REASONS = {'invalid_metrics', 'pidof_missing', 'ls_missing', 'target_unavailable', 'target_not_unique',
           'target_lost', 'target_exited', 'stat_read_failed', 'stat_invalid_format', 'status_unavailable',
           'fd_read_failed', 'fd_invalid_format', 'clock_read_failed', 'clock_invalid_format', 'target_changed'}


FIELDS = {'basic': ['rss_kib', 'threads', 'cpu_ticks'], 'full': ['rss_kib', 'threads', 'cpu_ticks', 'fds']}


def sample(hdc, device, name, script, metrics='full'):
    remote = 'sh -c ' + shlex.quote(script) + ' pp-perf ' + shlex.quote(name) + ' ' + shlex.quote(metrics)
    try:
        r = subprocess.run([hdc, '-t', device, 'shell', remote], capture_output=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None, 'transport_unavailable'
    if r.returncode:
        return None, 'transport_unavailable'
    # Never relay raw hdc errors or unexpected output (these can contain device identifiers).
    line = r.stdout.decode('ascii', errors='replace').strip()
    if line.startswith('NOT_RUN ') and line[8:] in REASONS:
        return None, line[8:]
    pattern = r' (\d+) (\d+) (\d+(?:\.\d+)?) (\d+) (\d+) (\d+) (\d+)'
    m = re.fullmatch(metrics.upper() + pattern + (r' (\d+)' if metrics == 'full' else ''), line)
    if not m:
        return None, 'invalid_observation'
    pid, start, uptime, rss, threads, user, system, *fds = m.groups()
    obs = {'pid': int(pid), 'start_ticks': int(start), 'uptime_s': float(uptime), 'rss_kib': int(rss),
           'threads': int(threads), 'cpu_ticks': int(user) + int(system)}
    if fds:
        obs['fds'] = int(fds[0])
    return obs, None


def run(args):
    script = COLLECTOR.read_text()
    valid = intervals = 0
    previous = None
    for i in range(args.samples):
        obs, reason = sample(args.hdc, args.device, args.process, script, args.metrics)
        row = {'window': args.window, 'metrics': args.metrics, 'sample': i + 1}
        if obs is None:
            row.update(result='NOT RUN', reason=reason)
        else:
            valid += 1
            row.update(result='PASS', **obs)
            if previous is not None:
                if (obs['pid'], obs['start_ticks']) != (previous['pid'], previous['start_ticks']):
                    row['gap'] = 'new_generation'
                elif obs['cpu_ticks'] < previous['cpu_ticks'] or obs['uptime_s'] <= previous['uptime_s']:
                    row['gap'] = 'counter_or_clock_reset'
                else:
                    intervals += 1
                    row['elapsed_s'] = round(obs['uptime_s'] - previous['uptime_s'], 3)
                    row['cpu_delta_ticks'] = obs['cpu_ticks'] - previous['cpu_ticks']
        print(json.dumps(row), flush=True)
        previous = obs
        if i + 1 < args.samples:
            time.sleep(args.interval)
    complete = valid == args.samples and intervals == args.samples - 1
    print(json.dumps({'scope': 'sample continuity only; no budget or power verdict', 'result': 'PASS' if complete else 'NOT RUN',
                      'metrics': args.metrics, 'metric_fields': FIELDS[args.metrics],
                      'samples': valid, 'requested': args.samples, 'contiguous_intervals': intervals}), flush=True)
    return 0 if complete else 2


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--device', required=True, help='explicit authorized hdc target; never recorded')
    parser.add_argument('--process', required=True, help='exact app bundle process, optionally :vpn')
    parser.add_argument('--window', required=True, choices=['idle', 'traffic', 'unsubscribed', 'load', 'cleanup'])
    parser.add_argument('--metrics', choices=FIELDS, default='full', help='full includes fd count; basic never enumerates fds')
    parser.add_argument('--hdc', default='hdc')
    parser.add_argument('--samples', type=int, default=10)
    parser.add_argument('--interval', type=float, default=2.0)
    args = parser.parse_args(argv)
    if not re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+(?::vpn)?', args.process):
        parser.error('select an exact app process; wildcards, shell and system-wide sampling are not supported')
    if not 1 <= args.samples <= 120 or not 0.2 <= args.interval <= 30:
        parser.error('samples 1..120, interval 0.2..30 seconds')
    return run(args)


if __name__ == '__main__':
    sys.exit(main())
