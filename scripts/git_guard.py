#!/usr/bin/env python3
"""Git guards shared by every contributor, human or agent (docs/workflow.md#分支与提交).

install      point core.hooksPath at .githooks so the hooks below run
branch       the branch is a live task branch or a small-change branch, never main
pre-commit   branch rule (task not closed on main) and whitespace errors in the staged change
pre-push     no push to main, no rewrite of pushed commits, delete only branches merged into main
"""

import argparse
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
TASK_BRANCH = re.compile(r"^(m\d+)-(\d{3})-[a-z0-9]+(?:-[a-z0-9]+)*$")
SMALL_BRANCH = re.compile(r"^(?:chore|fix|docs)/[a-z0-9]+(?:-[a-z0-9]+)*$")
PROTECTED = ("main",)
MERGED_INTO = "refs/remotes/origin/main"
STATUS = "- 状态："


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def find_task(root, task, rev):
    """Text of the task file at rev; from the working tree when rev is HEAD or None and the file is new."""
    if rev:
        listing = git(root, "ls-tree", "--name-only", rev, "docs/tasks/")
        for path in sorted(listing.stdout.splitlines()):
            if Path(path).name.startswith(f"{task}-") and path.endswith(".md"):
                return git(root, "show", f"{rev}:{path}").stdout
    if rev in (None, "HEAD"):
        for path in sorted((root / "docs" / "tasks").glob(f"{task}-*.md")):
            return path.read_text(encoding="utf-8")
    return None


def branch_problem(root, name, allow_done=False, rev=None):
    """Check existence at rev, but only main can close a task branch."""
    if name in PROTECTED:
        return f"{name} changes only through a merged pull request; create a task branch"
    if SMALL_BRANCH.match(name):
        return None
    match = TASK_BRANCH.match(name)
    if not match:
        return (f"branch {name!r} is neither <task-id>-<topic> (for example m2-002-session-coordinator) "
                "nor chore/, fix/ or docs/<topic>")
    task = f"{match.group(1).upper()}-{match.group(2)}"
    text = find_task(root, task, rev)
    if text is None:
        return f"branch {name!r} names task {task}, but docs/tasks/{task}-*.md does not exist"
    if allow_done:
        return None
    # Local only. A review fix can follow a closing commit until it reaches main.
    for base in (MERGED_INTO, "refs/heads/main"):
        if git(root, "rev-parse", "--verify", "--quiet", base + "^{commit}").returncode == 0:
            break
    else:
        return "cannot check task completion; fetch origin main"
    merged = find_task(root, task, base) or ""
    status = next((line[len(STATUS):] for line in merged.splitlines() if line.startswith(STATUS)), "")
    if status.strip().startswith("done"):
        return f"task {task} is done on {base}; use a fix branch or a new task"
    return None


def current_branch(root):
    result = git(root, "symbolic-ref", "--short", "-q", "HEAD")
    return result.stdout.strip() if result.returncode == 0 else None  # None while detached (rebase, bisect)


def pre_commit_problems(root):
    problems = []
    name = current_branch(root)
    if name is not None:
        problem = branch_problem(root, name, rev="HEAD")
        if problem:
            problems.append(problem)
    check = git(root, "diff", "--cached", "--check")
    if check.returncode != 0:
        problems.append("whitespace errors in the staged change:\n" + check.stdout.strip())
    return problems


def is_ancestor(root, older, newer):
    return git(root, "merge-base", "--is-ancestor", older, newer).returncode == 0


def push_problems(root, lines):
    """Lines as git passes them on stdin: <local ref> <local sha> <remote ref> <remote sha>."""
    problems = []
    for line in lines:
        fields = line.split()
        if len(fields) != 4:
            continue
        _, local_sha, remote_ref, remote_sha = fields
        if not remote_ref.startswith("refs/heads/"):
            continue
        name = remote_ref[len("refs/heads/"):]
        deleting, creating = set(local_sha) == {"0"}, set(remote_sha) == {"0"}
        if name in PROTECTED:
            problems.append(f"{name} changes only through a merged pull request")
        elif deleting:
            if not is_ancestor(root, remote_sha, MERGED_INTO):
                problems.append(f"{name} is not merged into main (or not fetched); keep it")
        elif creating:
            problem = branch_problem(root, name, allow_done=True, rev=local_sha)
            if problem:
                problems.append(problem)
        elif not is_ancestor(root, remote_sha, local_sha):
            problems.append(f"push to {name} rewrites pushed commits; evidence cites commit SHAs")
    return problems


def report(problems):
    for problem in problems:
        print(f"FAIL: {problem}", file=sys.stderr)
    if problems:
        print("See docs/workflow.md#分支与提交.", file=sys.stderr)
    return 1 if problems else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("install", "branch", "pre-commit", "pre-push"))
    parser.add_argument("--name", help="branch to check instead of the current one (branch)")
    parser.add_argument("--allow-done", action="store_true", help="accept a done task (pull request checks)")
    parser.add_argument("rest", nargs="*", help="arguments git passes to the hook")
    args = parser.parse_args()
    if args.command == "install":
        result = git(ROOT, "config", "core.hooksPath", ".githooks")
        print("PASS: core.hooksPath=.githooks" if result.returncode == 0 else f"FAIL: {result.stderr.strip()}")
        return result.returncode
    if args.command == "branch":
        name = args.name or current_branch(ROOT)
        if not name:
            return report(["no branch name (detached HEAD)"])
        return report([p for p in [branch_problem(ROOT, name, args.allow_done)] if p])
    if args.command == "pre-commit":
        return report(pre_commit_problems(ROOT))
    return report(push_problems(ROOT, sys.stdin.read().splitlines()))


if __name__ == "__main__":
    sys.exit(main())
