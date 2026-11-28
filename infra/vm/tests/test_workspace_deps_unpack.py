"""Tests of infra/vm/bin/workspace-deps-unpack: a node_modules set from another
machine must only ever write inside its own new directory.

    python3 -m unittest discover -s infra/vm/tests      (step vm-scripts of the checks)

Each case builds an archive in a temporary directory, unpacks it into a fresh
set next to a sentinel directory, and checks both the result and that nothing
outside the set changed.
"""
import io
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest

UNPACK = os.path.join(os.path.dirname(__file__), "..", "bin", "workspace-deps-unpack")


def add_file(tar, name, data=b"x", mode=0o644):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = mode
    info.mtime = 499162500
    tar.addfile(info, io.BytesIO(data))


def add_dir(tar, name, mode=0o755):
    info = tarfile.TarInfo(name)
    info.type = tarfile.DIRTYPE
    info.mode = mode
    tar.addfile(info)


def add_symlink(tar, name, target):
    info = tarfile.TarInfo(name)
    info.type = tarfile.SYMTYPE
    info.linkname = target
    tar.addfile(info)


def add_special(tar, name, kind, linkname=""):
    info = tarfile.TarInfo(name)
    info.type = kind
    info.linkname = linkname
    tar.addfile(info)


class UnpackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)
        self.dest = os.path.join(self.root, "store", "new-set")
        self.outside = os.path.join(self.root, "outside")
        os.makedirs(self.outside)
        with open(os.path.join(self.outside, "secret"), "w") as handle:
            handle.write("do not touch")
        self.before = self.snapshot(self.outside)

    def tearDown(self):
        self.assertEqual(self.snapshot(self.outside), self.before, "something outside the set changed")
        self.tmp.cleanup()

    @staticmethod
    def snapshot(top):
        found = {}
        for dirpath, dirnames, filenames in os.walk(top):
            for name in dirnames + filenames:
                path = os.path.join(dirpath, name)
                info = os.lstat(path)
                found[os.path.relpath(path, top)] = (info.st_mode, info.st_size, info.st_ino)
        return found

    def archive(self, build):
        path = os.path.join(self.root, "set.tgz")
        with tarfile.open(path, "w:gz") as tar:
            build(tar)
        return path

    def unpack(self, build, *bases):
        return subprocess.run([sys.executable, UNPACK, self.archive(build), self.dest, *bases],
                              capture_output=True, text=True)

    def assert_refused(self, build, why):
        result = self.unpack(build)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("refused", result.stderr + result.stdout)
        self.assertIn(why, result.stderr + result.stdout)

    def test_a_normal_set_unpacks_with_bins_and_modes(self):
        def build(tar):
            add_dir(tar, "node_modules")
            add_dir(tar, "node_modules/pkg")
            add_file(tar, "node_modules/pkg/cli.js", b"#!/usr/bin/env node\n", 0o4755)
            add_dir(tar, "node_modules/.bin")
            add_symlink(tar, "node_modules/.bin/pkg", "../pkg/cli.js")
            add_file(tar, "./package-lock.json", b"{}")
        result = self.unpack(build)
        self.assertEqual(result.returncode, 0, result.stderr)
        cli = os.path.join(self.dest, "node_modules/pkg/cli.js")
        self.assertEqual(stat.S_IMODE(os.lstat(cli).st_mode), 0o755, "setuid must be dropped")
        self.assertEqual(os.readlink(os.path.join(self.dest, "node_modules/.bin/pkg")), "../pkg/cli.js")
        self.assertTrue(os.path.isfile(os.path.join(self.dest, "package-lock.json")))

    def test_unchanged_files_become_links_to_the_base(self):
        base = os.path.join(self.root, "base")
        os.makedirs(os.path.join(base, "node_modules/pkg"))
        with open(os.path.join(base, "node_modules/pkg/same.js"), "wb") as handle:
            handle.write(b"same")
        os.chmod(os.path.join(base, "node_modules/pkg/same.js"), 0o644)
        def build(tar):
            add_file(tar, "node_modules/pkg/same.js", b"same")
            add_file(tar, "node_modules/pkg/other.js", b"new")
        result = self.unpack(build, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        same = os.lstat(os.path.join(self.dest, "node_modules/pkg/same.js"))
        self.assertEqual(same.st_ino, os.lstat(os.path.join(base, "node_modules/pkg/same.js")).st_ino)
        self.assertIn("1 files written", result.stdout)

    def test_a_base_with_stricter_group_and_other_bits_is_still_shared(self):
        base = os.path.join(self.root, "base")
        os.makedirs(os.path.join(base, "node_modules/pkg"))
        for name, mode in (("lib.js", 0o600), ("cli", 0o700)):
            with open(os.path.join(base, "node_modules/pkg", name), "wb") as handle:
                handle.write(name.encode())
            os.chmod(os.path.join(base, "node_modules/pkg", name), mode)
        def build(tar):
            add_file(tar, "node_modules/pkg/lib.js", b"lib.js", 0o644)
            add_file(tar, "node_modules/pkg/cli", b"cli", 0o755)
            add_file(tar, "node_modules/pkg/run", b"run", 0o644)
        result = self.unpack(build, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2 shared with the base", result.stdout)
        cli = os.lstat(os.path.join(self.dest, "node_modules/pkg/cli"))
        self.assertEqual(cli.st_ino, os.lstat(os.path.join(base, "node_modules/pkg/cli")).st_ino)
        self.assertTrue(cli.st_mode & stat.S_IXUSR, "the owner can still run it")

    def test_a_more_permissive_base_is_not_shared(self):
        base = os.path.join(self.root, "base")
        os.makedirs(base)
        path = os.path.join(base, "private")
        with open(path, "wb") as handle:
            handle.write(b"x")
        os.chmod(path, 0o644)
        result = self.unpack(lambda tar: add_file(tar, "private", b"x", 0o600), base)
        self.assertEqual(result.returncode, 0, result.stderr)
        made = os.stat(os.path.join(self.dest, "private"))
        self.assertEqual(stat.S_IMODE(made.st_mode), 0o600)
        self.assertNotEqual(made.st_ino, os.stat(path).st_ino)

    def test_a_base_with_other_owner_bits_is_not_shared(self):
        base = os.path.join(self.root, "base")
        os.makedirs(os.path.join(base, "node_modules/pkg"))
        with open(os.path.join(base, "node_modules/pkg/cli"), "wb") as handle:
            handle.write(b"cli")
        os.chmod(os.path.join(base, "node_modules/pkg/cli"), 0o644)
        result = self.unpack(lambda tar: add_file(tar, "node_modules/pkg/cli", b"cli", 0o755), base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 files written", result.stdout)

    def test_a_base_symlink_out_of_the_base_is_never_linked(self):
        base = os.path.join(self.root, "base")
        os.makedirs(os.path.join(base, "node_modules"))
        os.symlink(self.outside, os.path.join(base, "node_modules/evil"))
        def build(tar):
            add_file(tar, "node_modules/evil/secret", b"do not touch")
        result = self.unpack(build, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        made = os.lstat(os.path.join(self.dest, "node_modules/evil/secret"))
        self.assertNotEqual(made.st_ino, os.lstat(os.path.join(self.outside, "secret")).st_ino)

    def test_writing_through_a_symlink_from_the_archive_is_refused(self):
        def build(tar):
            add_symlink(tar, "node_modules/escape", "../../../outside")
        self.assert_refused(build, "points outside the set")

    def test_a_file_under_an_inside_symlink_is_refused(self):
        def build(tar):
            add_dir(tar, "node_modules/real")
            add_symlink(tar, "node_modules/alias", "real")
            add_file(tar, "node_modules/alias/file", b"x")
        self.assert_refused(build, "which is a symlink")

    def test_absolute_and_dotdot_names_are_refused(self):
        self.assert_refused(lambda tar: add_file(tar, "/etc/evil"), "absolute path")
        self.tearDown(); self.setUp()
        self.assert_refused(lambda tar: add_file(tar, "node_modules/../../evil"), "'..' component")

    def test_absolute_symlink_targets_are_refused(self):
        self.assert_refused(lambda tar: add_symlink(tar, "node_modules/x", "/etc/passwd"), "only relative targets")

    def test_a_path_written_twice_is_refused(self):
        def build(tar):
            add_file(tar, "node_modules/a.js", b"one")
            add_file(tar, "node_modules/a.js", b"two")
        self.assert_refused(build, "appears twice")

    def test_a_directory_declared_twice_is_refused(self):
        def build(tar):
            add_dir(tar, "node_modules")
            add_dir(tar, "node_modules")
        self.assert_refused(build, "appears twice")

    def test_a_file_cannot_become_a_parent(self):
        def build(tar):
            add_file(tar, "node_modules/a", b"file")
            add_file(tar, "node_modules/a/b", b"under a file")
        self.assert_refused(build, "which is a file")

    def test_hard_links_and_devices_are_refused(self):
        def build(tar):
            add_file(tar, "node_modules/a", b"x")
            add_special(tar, "node_modules/b", tarfile.LNKTYPE, "node_modules/a")
        self.assert_refused(build, "unsupported member type")
        self.tearDown(); self.setUp()
        self.assert_refused(lambda tar: add_special(tar, "node_modules/fifo", tarfile.FIFOTYPE), "unsupported member type")

    def test_a_non_empty_destination_is_refused(self):
        os.makedirs(self.dest)
        with open(os.path.join(self.dest, "already"), "w") as handle:
            handle.write("x")
        self.assert_refused(lambda tar: add_file(tar, "node_modules/a"), "is not empty")


if __name__ == "__main__":
    unittest.main()
