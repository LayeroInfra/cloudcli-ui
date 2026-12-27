"""Regression tests for the deletion boundary of workspace-clean."""
import runpy
import subprocess
import tempfile
import time
import unittest
from pathlib import Path


class CleanupTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        module = runpy.run_path(str(Path(__file__).parents[1] / "bin/workspace-clean"))
        self.clean = module["clean_worktrees"]
        self.env = self.clean.__globals__
        self.env.update(ROOT=self.root, TEMP=self.root, active_paths=lambda: set(),
                        in_use=lambda path: False, CUTOFF=time.time() + 10)

    def test_worktree_guards(self):
        repo = self.root / "core"
        repo.mkdir()

        def git(*args):
            subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True)

        git("init", "-b", "main")
        (repo / ".gitignore").write_text(".env\n")
        git("add", ".gitignore")
        git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "base")
        git("update-ref", "refs/remotes/origin/main", "HEAD")
        wt = self.root / "core-wt-test"
        git("worktree", "add", "-b", "task", str(wt))
        self.clean(True, {wt})
        self.assertTrue(wt.exists())
        for name in (".env", "new.txt", ".gitignore"):
            path = wt / name
            path.write_text("pending")
            self.clean(True, set())
            self.assertEqual(path.read_text(), "pending")
            path.unlink()
        git("-C", str(wt), "restore", ".gitignore")
        self.env["active_paths"] = lambda: {wt}
        self.clean(True, set())
        self.assertTrue(wt.exists())
        self.env["active_paths"] = lambda: {self.root / "other-project"}
        self.clean(False, set())
        self.assertTrue(wt.exists())
        self.clean(True, set())
        self.assertFalse(wt.exists())
        git("rev-parse", "--verify", "refs/heads/task")

    def test_scratch_preserves_session_and_source(self):
        sid = "a" * 36
        scratch = self.root / "project" / sid / "scratchpad"
        scratch.mkdir(parents=True)
        cache = scratch / "compiled.pyc"
        cache.write_bytes(b"cache")
        source = scratch / "draft.py"
        source.write_text("pending")
        clean = self.env["clean_temp"]
        clean(True, {sid})
        self.assertTrue(cache.exists())
        clean(True, set())
        self.assertFalse(cache.exists())
        self.assertEqual(source.read_text(), "pending")
