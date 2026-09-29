#!/usr/bin/env python3
"""Report the committed and worktree scope of a change as versioned JSON.

Read-only: never fetches, never guesses a base. The caller names the base ref
after verifying it (for example the branch or PR parent).
"""

import argparse
import json
from pathlib import Path
import subprocess
import sys

FORMAT_VERSION = 1


class ScopeError(Exception):
    pass


def git(root, *args):
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args], capture_output=True, check=False)
    except OSError as error:
        raise ScopeError(f"cannot run git: {error}") from error
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", "replace").strip()
        raise ScopeError(f"git {' '.join(args)} failed: {detail}")
    return result.stdout


def paths(root, *args):
    """Split NUL-terminated `-z` output; names stay unquoted and may contain spaces."""
    return sorted(name.decode("utf-8", "surrogateescape")
                  for name in git(root, *args).split(b"\0") if name)


def resolve(root, ref):
    try:
        return git(root, "rev-parse", "--verify", "--quiet", ref + "^{commit}").decode().strip()
    except ScopeError as error:
        raise ScopeError(f"cannot resolve {ref!r} to a commit; pass a verified ref") from error


def report(root, base, head):
    base_sha, head_sha = resolve(root, base), resolve(root, head)
    merge_base = git(root, "merge-base", base_sha, head_sha).decode().strip()
    return {
        "formatVersion": FORMAT_VERSION,
        "input": {"base": base, "head": head},
        "resolved": {"baseSha": base_sha, "headSha": head_sha, "mergeBaseSha": merge_base},
        "paths": {
            "committed": paths(root, "diff", "--name-only", "--no-renames", "-z", merge_base, head_sha),
            "staged": paths(root, "diff", "--cached", "--name-only", "--no-renames", "-z"),
            "unstaged": paths(root, "diff", "--name-only", "--no-renames", "-z"),
            "untracked": paths(root, "ls-files", "--others", "--exclude-standard", "-z"),
        },
    }


def main():
    parser = argparse.ArgumentParser(
        description="Print committed (relative to the merge base), staged, unstaged and "
        "untracked paths as JSON. Does not fetch or guess a base.")
    parser.add_argument("--base", required=True, help="verified base ref (branch, tag or commit)")
    parser.add_argument("--head", default="HEAD", help="head ref (default: HEAD)")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent,
                        help="repository directory (default: parent of scripts/)")
    args = parser.parse_args()
    try:
        data = report(args.root.resolve(), args.base, args.head)
    except ScopeError as error:
        print(f"ERROR {error}", file=sys.stderr)
        return 1
    json.dump(data, sys.stdout, ensure_ascii=False, indent=2)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
