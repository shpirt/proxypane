"""change_scope must report each path class and refuse an unresolvable base."""

from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import change_scope  # noqa: E402


@unittest.skipUnless(shutil.which("git"), "git is required")
class ChangeScope(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.root = Path(self._directory.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "t@example.invalid")
        self.git("config", "user.name", "t")
        self.write("base.txt", "base\n")
        self.write("staged.txt", "one\n")
        self.write("unstaged.txt", "one\n")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.git("checkout", "-q", "-b", "topic")
        self.write("committed file.txt", "new\n")
        self.git("add", ".")
        self.git("commit", "-qm", "topic")
        self.write("staged.txt", "two\n")
        self.git("add", "staged.txt")
        self.write("unstaged.txt", "two\n")
        self.write("untracked.txt", "u\n")

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True)

    def write(self, name, text):
        (self.root / name).write_text(text, encoding="utf-8")

    def test_reports_each_path_class(self):
        data = change_scope.report(self.root, "main", "HEAD")
        self.assertEqual(data["formatVersion"], 1)
        self.assertEqual(data["paths"], {
            "committed": ["committed file.txt"],
            "staged": ["staged.txt"],
            "unstaged": ["unstaged.txt"],
            "untracked": ["untracked.txt"],
        })
        resolved = data["resolved"]
        self.assertEqual(resolved["mergeBaseSha"], resolved["baseSha"])
        self.assertNotEqual(resolved["headSha"], resolved["baseSha"])

    def test_unresolvable_base_is_refused(self):
        with self.assertRaises(change_scope.ScopeError):
            change_scope.report(self.root, "no-such-ref", "HEAD")

    def test_command_line_exit_codes(self):
        script = Path(change_scope.__file__)
        base = [sys.executable, str(script), "--root", str(self.root)]
        ok = subprocess.run([*base, "--base", "main"], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertIn('"untracked.txt"', ok.stdout)
        bad = subprocess.run([*base, "--base", "no-such-ref"], capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("ERROR", bad.stderr)


if __name__ == "__main__":
    unittest.main()
