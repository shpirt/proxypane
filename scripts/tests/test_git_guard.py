"""scripts/git_guard.py must refuse mismatched branches, pushes to main, rewrites and unmerged deletes."""

import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("git_guard", ROOT / "scripts" / "git_guard.py")
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)
ZERO = "0" * 40


class Repo:
    def __init__(self, path):
        self.path = path
        self.git("init", "-q", "-b", "main")

    def git(self, *args):
        result = subprocess.run(["git", "-C", str(self.path), "-c", "user.name=test", "-c",
                                 "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
                                 "-c", "core.hooksPath=/dev/null", *args],
                                capture_output=True, text=True, check=True)
        return result.stdout.strip()

    def commit(self, name, text, message="change"):
        path = self.path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        self.git("add", name)
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def task(self, status):
        return self.commit("docs/tasks/M2-002-session.md", f"# M2-002\n\n- 状态：{status}\n", "task")


class Branches(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.repo = Repo(Path(self.directory.name))
        self.repo.task("in_progress")

    def tearDown(self):
        self.directory.cleanup()

    def problem(self, name, **options):
        return guard.branch_problem(self.repo.path, name, **options)

    def test_accepts_live_task_and_small_change_branches(self):
        for name in ("m2-002-session-coordinator", "chore/git-guards", "fix/ci-path", "docs/branch-rule"):
            self.assertIsNone(self.problem(name, rev="HEAD"), name)

    def test_rejects_main_and_names_without_a_task(self):
        for name in ("main", "docs-refactor", "codex/m2-session-coordinator", "m2-2-x", "M2-002-x", "chore/Bad_Name"):
            self.assertIsNotNone(self.problem(name, rev="HEAD"), name)

    def test_rejects_unknown_task(self):
        self.assertIn("does not exist", self.problem("m2-003-other", rev="HEAD"))

    def test_done_task_takes_no_new_commits_but_its_closing_commit_passes(self):
        self.repo.path.joinpath("docs/tasks/M2-002-session.md").write_text("- 状态：done\n")
        self.assertIsNone(self.problem("m2-002-session", rev="HEAD"))  # HEAD still in_progress
        self.repo.git("commit", "-q", "-am", "close")
        self.assertIn("is done", self.problem("m2-002-session", rev="HEAD"))
        self.assertIsNone(self.problem("m2-002-session", rev="HEAD", allow_done=True))

    def test_review_fixes_until_main_closes_task(self):
        name = "m2-002-session"
        self.repo.git("switch", "-q", "-c", name)
        closed = self.repo.task("done")
        self.assertEqual(guard.pre_commit_problems(self.repo.path), [])
        self.repo.git("update-ref", guard.MERGED_INTO, closed)
        reopened = self.repo.task("in_progress")
        self.assertIn("is done", self.problem(name, rev="HEAD"))
        self.repo.git("update-ref", guard.MERGED_INTO, reopened)
        self.assertIsNone(self.problem(name, rev="HEAD"))

    def test_new_task_absent_on_main_and_missing_main(self):
        self.repo.git("switch", "-q", "-c", "m2-003-new")
        self.repo.commit("docs/tasks/M2-003-new.md", "- 状态：done\n")
        self.assertEqual(guard.pre_commit_problems(self.repo.path), [])
        self.repo.git("branch", "-D", "main")
        self.assertIn("fetch", self.problem("m2-003-new", rev="HEAD"))

    def test_task_is_looked_up_in_the_pushed_commit(self):
        pushed = self.repo.git("rev-parse", "HEAD")
        self.repo.git("rm", "-q", "docs/tasks/M2-002-session.md")
        self.repo.git("commit", "-q", "-m", "drop")
        self.assertIsNone(self.problem("m2-002-session", rev=pushed, allow_done=True))
        self.assertIsNotNone(self.problem("m2-002-session", rev="HEAD"))

    def test_pre_commit_reports_whitespace_errors_and_branch(self):
        self.repo.git("switch", "-q", "-c", "chore/clean")
        self.assertEqual(guard.pre_commit_problems(self.repo.path), [])
        self.repo.path.joinpath("note.md").write_text("trailing   \n")
        self.repo.git("add", "note.md")
        self.assertTrue(any("whitespace" in p for p in guard.pre_commit_problems(self.repo.path)))
        self.repo.git("switch", "-q", "main")
        self.assertTrue(any("merged pull request" in p for p in guard.pre_commit_problems(self.repo.path)))


class Pushes(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.repo = Repo(Path(self.directory.name))
        self.base = self.repo.task("in_progress")
        self.repo.git("update-ref", guard.MERGED_INTO, self.base)
        self.repo.git("switch", "-q", "-c", "m2-002-session")
        self.first = self.repo.commit("a.txt", "a\n")
        self.second = self.repo.commit("a.txt", "b\n")

    def tearDown(self):
        self.directory.cleanup()

    def push(self, local, remote, ref="refs/heads/m2-002-session"):
        return guard.push_problems(self.repo.path, [f"{ref} {local} {ref} {remote}"])

    def test_fast_forward_and_new_branch_pass(self):
        self.assertEqual(self.push(self.second, self.first), [])
        self.assertEqual(self.push(self.second, ZERO), [])

    def test_rewrite_is_refused(self):
        self.repo.git("reset", "-q", "--hard", self.first)
        amended = self.repo.commit("a.txt", "c\n")
        self.assertTrue(any("rewrites" in p for p in self.push(amended, self.second)))

    def test_main_is_refused(self):
        self.assertTrue(self.push(self.second, self.base, "refs/heads/main"))

    def test_new_branch_with_bad_name_is_refused(self):
        self.assertTrue(self.push(self.second, ZERO, "refs/heads/docs-refactor"))

    def test_delete_only_when_merged(self):
        self.assertTrue(any("not merged" in p for p in self.push(ZERO, self.second)))
        self.repo.git("update-ref", guard.MERGED_INTO, self.second)
        self.assertEqual(self.push(ZERO, self.second), [])

    def test_tags_are_not_checked(self):
        self.assertEqual(guard.push_problems(self.repo.path, [f"refs/tags/v1 {self.second} refs/tags/v1 {ZERO}"]), [])


if __name__ == "__main__":
    unittest.main()
