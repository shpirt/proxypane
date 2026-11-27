#!/usr/bin/env python3
"""Failure controls for profile & subscription management: each mutation removes one guard
in an isolated copy of the tracked tree and must make tests/profile/run_tests.py fail.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
STORE = 'modules/profile-store/ProfileStore.ts'
MANAGER = 'modules/profile-store/ProfileManager.ts'

MUTATIONS = [
    ('rollback ignores missing previous', STORE,
     '      if (previous === null) {\n        throw new StoreError(\'not_found\', \'profile has no previous revision\');\n      }',
     '      if (previous === null) {\n        return copyMeta(meta);\n      }', 'profile'),
    ('rollback skips validation', STORE,
     '      if (!result.ok) {\n        throw new StoreError(\'invalid_profile\', `profile failed validation: ${result.code}`);\n      }',
     '      if (false) {}', 'profile'),
    ('strict utf8 allows surrogates', MANAGER,
     '      (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {',
     '      cp > 0x10ffff) {', 'profile'),
    ('redirect allows non-https scheme', MANAGER,
     '    if (!/^https:\\/\\//i.test(trimmed)) {\n      throw new ProfileActionError(\'redirect_refused\', \'redirect_non_https\');\n    }',
     '    if (false) {}', 'profile'),
    ('downloader ignores redirect limit', MANAGER,
     '        if (hop >= maxRedirects) {\n          throw new ProfileActionError(\'redirect_refused\', \'redirect_limit\');\n        }',
     '        if (false) {}', 'profile'),
    ('downloader ignores maxBytes', MANAGER,
     '      if (response.body.length > maxBytes) {\n        throw new ProfileActionError(\'too_large\', \'response_too_large\');\n      }',
     '      if (false) {}', 'profile'),
    ('downloader leaks raw transport error', MANAGER,
     "        throw new ProfileActionError('network_error', 'fetch_failed');",
     "        throw new ProfileActionError('network_error', (error as Error).message);", 'profile'),
    ('addSubscription skips VPN active guard', MANAGER,
     '    validateSubscriptionUrl(url);\n    this.requireDisconnected();\n    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };\n    const body = await this.downloader.download(url, downloadOpts);',
     '    validateSubscriptionUrl(url);\n    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };\n    const body = await this.downloader.download(url, downloadOpts);', 'profile'),
    ('refreshSubscription skips VPN active guard', MANAGER,
     '  async refreshSubscription(id: string): Promise<ProfileOperationResult> {\n    this.requireDisconnected();',
     '  async refreshSubscription(id: string): Promise<ProfileOperationResult> {', 'profile'),
    ('rollback skips VPN active guard', MANAGER,
     '  async rollback(id: string): Promise<ProfileOperationResult> {\n    this.requireDisconnected();',
     '  async rollback(id: string): Promise<ProfileOperationResult> {', 'profile'),
    ('deleteProfile skips VPN active guard', MANAGER,
     '  async deleteProfile(id: string): Promise<void> {\n    this.requireDisconnected();',
     '  async deleteProfile(id: string): Promise<void> {', 'profile'),
    ('deleteProfile skips core directory cleanup', MANAGER,
     '      await this.store.remove(id, this.coreIds);',
     '      await this.store.remove(id, []);', 'profile'),
    ('update reuses rolled-back revision', STORE,
     'const next = Math.max(meta.nextRev, (meta.current?.rev ?? 0) + 1, (meta.previous?.rev ?? 0) + 1);',
     'const next = Math.max(meta.current?.rev ?? 0, meta.previous?.rev ?? 0) + 1;', 'profile'),
    ('manager forwards unsanitized check code', MANAGER,
     "const cleaned = trimmed.replace(/[^a-z0-9_:.\\[\\]$+-]/gi, '_').slice(0, 96);",
     'const cleaned = trimmed;', 'profile'),
    ('refreshSubscription misclassifies missing profile as url_unreadable', MANAGER,
     "if (existing === undefined) {\n      throw new ProfileActionError('not_found', 'profile_not_found');\n    }",
     'if (false) {}', 'profile'),
]


def tracked_tree(destination):
    listing = subprocess.run(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd=ROOT,
                             check=True, capture_output=True).stdout.decode().split('\0')
    for name in filter(None, listing):
        source = ROOT / name
        if source.is_file():
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)


def run_suite(root, node, tsc):
    try:
        return subprocess.run(
            [sys.executable, 'tests/profile/run_tests.py', '--node', node, '--tsc', tsc],
            cwd=root, capture_output=True, timeout=120,
        ).returncode
    except subprocess.TimeoutExpired:
        return 124


def run_single_mutation(worker_queue, node, tsc, item):
    index, name, path, original, mutated, _ = item
    worker_dir = worker_queue.get()
    try:
        target = worker_dir / path
        text = target.read_text(encoding='utf-8')
        target.write_text(text.replace(original, mutated), encoding='utf-8')
        try:
            code = run_suite(worker_dir, node, tsc)
        finally:
            target.write_text(text, encoding='utf-8')
        if code == 0:
            return index, False, f'FAIL: mutation survived: {name}'
        return index, True, f'PASS: mutation rejected: {name}'
    finally:
        worker_queue.put(worker_dir)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True)
    parser.add_argument('--jobs', type=int, default=None)
    args = parser.parse_args()
    jobs = args.jobs if args.jobs is not None else min(max(1, os.cpu_count() or 1), 8, len(MUTATIONS))
    failures = 0
    results = [None] * len(MUTATIONS)
    with tempfile.TemporaryDirectory(prefix='proxypane-profile-mutations-') as directory:
        base = Path(directory) / 'tree'
        tracked_tree(base)
        if run_suite(base, args.node, args.tsc) != 0:
            print('FAIL: unmutated profile suite does not pass')
            return 1
        valid = []
        for index, (name, path, original, mutated, kind) in enumerate(MUTATIONS):
            text = (base / path).read_text(encoding='utf-8')
            if text.count(original) != 1:
                results[index] = (False, f'FAIL: mutation "{name}" does not match {path} exactly once')
                failures += 1
            else:
                valid.append((index, name, path, original, mutated, kind))
        if valid:
            worker_count = min(jobs, len(valid))
            wq = queue.Queue()
            if worker_count == 1:
                wq.put(base)
            else:
                for wi in range(worker_count):
                    wd = Path(directory) / f'worker-{wi}'
                    shutil.copytree(base, wd, symlinks=True)
                    wq.put(wd)
            with ThreadPoolExecutor(max_workers=worker_count) as pool:
                for future in [pool.submit(run_single_mutation, wq, args.node, args.tsc, item) for item in valid]:
                    idx, passed, msg = future.result()
                    results[idx] = (passed, msg)
                    if not passed:
                        failures += 1
        for _, msg in results:
            print(msg)
    print(f'{"FAIL" if failures else "PASS"}: {len(MUTATIONS) - failures}/{len(MUTATIONS)} mutations rejected')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
