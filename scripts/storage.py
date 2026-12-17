"""Preview local storage reclamation. Only --apply removes the listed generated files."""
import argparse
import collections
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import time

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ('entry-default-unsigned.hap', 'entry-ohosTest-unsigned.hap')
PROTECTED = {'.git', '.keep', 'local-evidence', 'release', 'releases', 'outputs'}


def protected(name):
    folded = name.casefold()
    return folded in PROTECTED or folded.startswith('release')


def generated(root, before):
    """Historical archive copies only. Never walk the checkout's own apps/harmony."""
    if root.is_symlink() or root.name not in ('build', 'private-evidence'):
        return
    for directory, children, files in os.walk(root, followlinks=False):
        path = Path(directory)
        if {'.git', '.keep'}.intersection(children + files):
            children.clear()
            continue
        if path.parts[-2:] == ('apps', 'harmony') and len(path.relative_to(root).parts) >= 3:
            children.clear()
            if not (path / 'build-profile.json5').is_file():
                continue
            for module in ('entry', 'vpn'):
                target = path / module / 'build/default'
                if any(p.is_symlink() or (p / '.keep').exists() or (p / '.git').exists() for p in
                       (target, target.parent, target.parent.parent)):
                    continue
                for name in ('cache', 'intermediates'):
                    folder = target / name
                    if folder.is_dir() and safe_generated(folder, before):
                        yield folder
            continue
        children[:] = [c for c in children if not protected(c)]


def safe_generated(folder, before):
    if folder.is_symlink():
        return False
    for item in (folder, *folder.rglob('*')):
        info = item.lstat()
        if (not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
                or info.st_mtime >= before or protected(item.name)
                or (item.suffix.lower() in {'.jpg', '.jpeg', '.png', '.webp'}
                    and 'res' not in item.relative_to(folder).parts)
                or item.suffix.lower() in {'.hap', '.app', '.har', '.p12', '.cer', '.mp4', '.zip'}):
            return False
    return True


def ui_packages(root, now):
    """Only disposable pairs produced by the managed builder, never reports."""
    if root.is_symlink() or not root.is_dir() or (root / '.keep').exists():
        return
    groups = collections.defaultdict(list)
    for pair in root.glob('pair-*'):
        manifest = pair / 'manifest.json'
        if pair.is_symlink() or (pair / '.git').exists() or not manifest.is_file() or manifest.is_symlink():
            continue
        try:
            data = json.loads(manifest.read_bytes())
            if not isinstance(data, dict) or data.get('storage') != 'ui-cache-v1':
                continue
            hashes = data.get('packages')
            if not isinstance(hashes, dict) or set(hashes) != set(PACKAGES):
                continue
            if not isinstance(data.get('fixture'), str) or (pair / '.keep').exists():
                continue
            paths = [pair / name for name in PACKAGES]
            if not all(p.is_file() and not p.is_symlink() for p in paths):
                continue
            groups[data['fixture']].append((pair.stat().st_mtime, pair, hashes))
        except (OSError, ValueError):
            continue
    for group in groups.values():
        retained = 0
        for modified, pair, hashes in sorted(group, reverse=True):
            paths = [pair / name for name in PACKAGES]
            if any(hashlib.sha256(p.read_bytes()).hexdigest() != hashes[p.name] for p in paths):
                continue
            if retained < 2 or now - modified < 7 * 86400:
                retained += 1
                continue
            yield from paths


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archives-before', type=datetime.date.fromisoformat, metavar='YYYY-MM-DD',
                        help='Select historical build copies older than local midnight')
    parser.add_argument('--include-evidence', action='store_true', help='Include archived compiler caches only')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.include_evidence and not args.archives_before:
        parser.error('--include-evidence requires --archives-before')
    build = ROOT / 'build'
    if build.is_symlink():
        parser.error('Refusing symlinked build directory')
    build.mkdir(exist_ok=True)
    with (build / '.ui-run.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.archives_before:
            before = time.mktime(args.archives_before.timetuple())
            if before > time.time():
                parser.error('Cutoff must not be in the future')
            targets = list(generated(build, before))
            if args.include_evidence:
                targets.extend(generated(ROOT / 'private-evidence', before))
        else:
            targets = [] if (build / '.keep').exists() else list(ui_packages(build / 'ui', time.time()))
        total = 0
        for path in targets:
            files = path.rglob('*') if path.is_dir() else [path]
            size = sum(s.st_blocks * 512 for s in (p.lstat() for p in files)
                       if stat.S_ISREG(s.st_mode) and s.st_nlink == 1)
            total += size
            print(f'{size / 2**20:8.1f} MiB  {path.relative_to(ROOT)}')
            if args.apply:
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink()
        print('Removed' if args.apply else 'Preview', len(targets), 'targets,',
              f'{total / 2**30:.2f} GiB excluding hard-linked files')


if __name__ == '__main__':
    main()
