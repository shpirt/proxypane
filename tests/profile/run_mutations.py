#!/usr/bin/env python3
"""Failure controls for profile & subscription management: each mutation removes one guard
in an isolated copy of the tracked tree and must make its targeted test fail.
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
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tests'))
from mutation_outcome import check_target, classify_outcome  # noqa: E402
STORE = 'modules/profile-store/ProfileStore.ts'
MANAGER = 'modules/profile-store/ProfileManager.ts'

# (name, file, original text, mutated text, target test script)
MUTATIONS = [
    ('rollback ignores missing previous', STORE,
     '      if (previous === null) {\n        throw new StoreError(\'not_found\', \'profile has no previous revision\');\n      }',
     '      if (previous === null) {\n        return copyMeta(meta);\n      }', 'manager.test.cjs'),
    ('rollback skips validation', STORE,
     '      if (!result.ok) {\n        throw new StoreError(\'invalid_profile\', `profile failed validation: ${result.code}`);\n      }',
     '      if (false) {}', 'manager.test.cjs'),
    ('strict utf8 allows surrogates', MANAGER,
     '      (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {',
     '      cp > 0x10ffff) {', 'manager.test.cjs'),
    ('redirect allows non-https scheme', MANAGER,
     '    if (!/^https:\\/\\//i.test(trimmed)) {\n      throw new ProfileActionError(\'redirect_refused\', \'redirect_non_https\');\n    }',
     '    if (false) {}', 'manager.test.cjs'),
    ('downloader ignores redirect limit', MANAGER,
     '        if (hop >= maxRedirects) {\n          throw new ProfileActionError(\'redirect_refused\', \'redirect_limit\');\n        }',
     '        if (false) {}', 'manager.test.cjs'),
    ('downloader ignores maxBytes', MANAGER,
     '      if (response.body.length > maxBytes) {\n        throw new ProfileActionError(\'too_large\', \'response_too_large\');\n      }',
     '      if (false) {}', 'manager.test.cjs'),
    ('downloader leaks raw transport error', MANAGER,
     "        throw new ProfileActionError('network_error', 'fetch_failed');",
     "        throw new ProfileActionError('network_error', (error as Error).message);", 'manager.test.cjs'),
    ('addSubscription skips VPN active guard', MANAGER,
     '    validateSubscriptionUrl(url);\n    this.requireDisconnected();\n    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };\n    const downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);',
     '    validateSubscriptionUrl(url);\n    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };\n    const downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);', 'manager.test.cjs'),
    ('addSubscription skips post-download VPN active guard', MANAGER,
     '    const downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);\n    this.requireDisconnected();\n    const input = new NewProfile();',
     '    const downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);\n    const input = new NewProfile();', 'manager.test.cjs'),
    ('refreshSubscription skips VPN active guard', MANAGER,
     '  async refreshSubscription(id: string): Promise<ProfileOperationResult> {\n    this.requireDisconnected();',
     '  async refreshSubscription(id: string): Promise<ProfileOperationResult> {', 'manager.test.cjs'),
    ('refreshSubscription skips post-download VPN active guard', MANAGER,
     '    this.requireDisconnected();\n    let notes: string[] = [];\n    let checkFailed = false;\n    let checkCode = \'\';\n    const summary: ProfileSummaryPatch = { quota: downloaded.quota };',
     '    let notes: string[] = [];\n    let checkFailed = false;\n    let checkCode = \'\';\n    const summary: ProfileSummaryPatch = { quota: downloaded.quota };', 'manager.test.cjs'),
    ('rollback skips VPN active guard', MANAGER,
     '  async rollback(id: string): Promise<ProfileOperationResult> {\n    this.requireDisconnected();',
     '  async rollback(id: string): Promise<ProfileOperationResult> {', 'manager.test.cjs'),
    ('deleteProfile skips VPN active guard', MANAGER,
     '  async deleteProfile(id: string): Promise<void> {\n    this.requireDisconnected();',
     '  async deleteProfile(id: string): Promise<void> {', 'manager.test.cjs'),
    ('deleteProfile skips core directory cleanup', MANAGER,
     '      await this.store.remove(id, this.coreIds);',
     '      await this.store.remove(id, []);', 'manager.test.cjs'),
    ('update reuses rolled-back revision', STORE,
     'const next = Math.max(meta.nextRev, (meta.current?.rev ?? 0) + 1, (meta.previous?.rev ?? 0) + 1);',
     'const next = Math.max(meta.current?.rev ?? 0, meta.previous?.rev ?? 0) + 1;', 'manager.test.cjs'),
    ('manager forwards unsanitized check code', MANAGER,
     "const cleaned = trimmed.replace(/[^a-z0-9_:.\\[\\]$+-]/gi, '_').slice(0, 96);",
     'const cleaned = trimmed;', 'manager.test.cjs'),
    ('refreshSubscription misclassifies missing profile as url_unreadable', MANAGER,
     "    if (existing === undefined) {\n      throw new ProfileActionError('not_found', 'profile_not_found');\n    }\n    if (existing.source !== 'subscription') {",
     "    if (existing === undefined) {\n      throw new ProfileActionError('url_unreadable', 'not_found');\n    }\n    if (existing.source !== 'subscription') {", 'manager.test.cjs'),
    ('setSubscriptionUrl overwrites old URL before index commit', STORE,
     '      const oldUrlRev = meta.urlRev;\n      const nextUrlRev = oldUrlRev + 1;\n      const nextPath = urlPath(id, nextUrlRev);\n      await this.files.writeAtomic(nextPath, await this.box.seal(\'url\', id, nextUrlRev, this.text.encode(url)));\n      meta.urlRev = nextUrlRev;\n      meta.host = host;\n      if (meta.status === \'url_unreadable\') {\n        meta.status = \'ok\';\n      }\n      meta.updatedAt = this.clock();\n      try {\n        await this.save(index);\n      } catch (error) {\n        await this.bestEffortRemove(nextPath);\n        throw error as Error;\n      }\n      await this.bestEffortRemove(urlPath(id, oldUrlRev));',
     '      const oldUrlRev = meta.urlRev;\n      const nextPath = urlPath(id, oldUrlRev);\n      await this.files.writeAtomic(nextPath, await this.box.seal(\'url\', id, oldUrlRev, this.text.encode(url)));\n      meta.host = host;\n      if (meta.status === \'url_unreadable\') {\n        meta.status = \'ok\';\n      }\n      meta.updatedAt = this.clock();\n      await this.save(index);', 'store.test.cjs'),
    ('update throws on post-commit old revision cleanup failure', STORE,
     '      if (dropped !== null) {\n        await this.bestEffortRemove(bodyPath(id, dropped.rev));\n      }',
     '      if (dropped !== null) {\n        await this.files.remove(bodyPath(id, dropped.rev));\n      }', 'store.test.cjs'),
    ('rollback throws on post-commit old revision cleanup failure', STORE,
     '      if (oldCurrent !== null) {\n        await this.bestEffortRemove(bodyPath(id, oldCurrent.rev));\n      }',
     '      if (oldCurrent !== null) {\n        await this.files.remove(bodyPath(id, oldCurrent.rev));\n      }', 'store.test.cjs'),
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


def run_step(root, cmd, timeout):
    try:
        return subprocess.run(cmd, cwd=root, capture_output=True, timeout=timeout).returncode
    except subprocess.TimeoutExpired:
        return 124


def run_single_mutation(worker_queue, node, tsc, item):
    index, name, path, original, mutated, target_test = item
    worker_dir = worker_queue.get()
    try:
        target = worker_dir / path
        text = target.read_text(encoding='utf-8')
        target.write_text(text.replace(original, mutated), encoding='utf-8')
        compiled_dir = worker_dir / '.compiled-profile-mut'
        try:
            shutil.rmtree(compiled_dir, ignore_errors=True)
            compile_code = run_step(
                worker_dir,
                [sys.executable, 'tests/profile/run_tests.py', '--node', node, '--tsc', tsc,
                 '--compile-only', str(compiled_dir)],
                timeout=60,
            )
            if compile_code != 0:
                passed, message = classify_outcome('compile', compile_code, name)
                return index, passed, message
            passed, message = check_target(
                worker_dir,
                [sys.executable, 'tests/profile/run_tests.py', '--node', node, '--tsc', tsc,
                 '--compiled-ts', str(compiled_dir), '--only', target_test],
                60, name, target_test, worker_dir / 'tests/profile',
            )
            return index, passed, message
        finally:
            shutil.rmtree(compiled_dir, ignore_errors=True)
            target.write_text(text, encoding='utf-8')
    finally:
        worker_queue.put(worker_dir)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--tsc', required=True)
    parser.add_argument('--jobs', type=int, default=None)
    args = parser.parse_args()
    if args.jobs is not None and args.jobs < 1:
        print('FAIL: --jobs must be >= 1', file=sys.stderr)
        return 2
    jobs = args.jobs if args.jobs is not None else min(max(1, os.cpu_count() or 1), 8, len(MUTATIONS))
    failures = 0
    results = [None] * len(MUTATIONS)
    t_start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='proxypane-profile-mutations-') as directory:
        base = Path(directory) / 'tree'
        tracked_tree(base)
        t_base0 = time.monotonic()
        if run_step(base, [sys.executable, 'tests/profile/run_tests.py', '--node', args.node, '--tsc', args.tsc], 120) != 0:
            print('FAIL: unmutated profile suite does not pass')
            return 1
        t_baseline = time.monotonic() - t_base0

        valid = []
        for index, (name, path, original, mutated, target_test) in enumerate(MUTATIONS):
            text = (base / path).read_text(encoding='utf-8')
            if text.count(original) != 1:
                results[index] = (False, f'FAIL: mutation "{name}" does not match {path} exactly once')
                failures += 1
            else:
                valid.append((index, name, path, original, mutated, target_test))

        t_mut0 = time.monotonic()
        worker_count = 0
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
        t_mut = time.monotonic() - t_mut0
        for _, msg in results:
            print(msg)
    t_total = time.monotonic() - t_start
    print(f'Timing: baseline={t_baseline:.2f}s mutations={t_mut:.2f}s total={t_total:.2f}s workers={worker_count}')
    print(f'{"FAIL" if failures else "PASS"}: {len(MUTATIONS) - failures}/{len(MUTATIONS)} mutations rejected')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
