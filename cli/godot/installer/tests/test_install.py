#!/usr/bin/env python3
"""Temp-only tests for ../install.py. No network, no sudo, no PATH edits."""

import hashlib
import io
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
INSTALLER = HERE.parent / "install.py"
REAL_TARBALL = HERE.parent.parent / "busker-consolidated-v8.tar.gz"
PINNED = "8d67d66124e12dc773153e6288623b809b4839b2a2799a99c0550af2dc4d84f2"
sys.path.insert(0, str(HERE.parent))
import install as installer  # noqa: E402


def sha(data):
    return hashlib.sha256(data).hexdigest()


def make_tarball(path, files, manifest_files=None, extra_members=()):
    """files: {relpath: bytes} under root 'pkg/'. Manifest covers
    manifest_files (default: files) unless manifest_files == 'omit'."""
    if manifest_files == "omit":
        manifest = None
    else:
        covered = files if manifest_files is None else manifest_files
        manifest = "".join(
            f"{sha(data)}  ./{rel}\n" for rel, data in sorted(covered.items())
        ).encode()
    with tarfile.open(path, "w:gz") as tar:
        root = tarfile.TarInfo("pkg/")
        root.type = tarfile.DIRTYPE
        tar.addfile(root)
        payload = dict(files)
        if manifest is not None:
            payload["MANIFEST.sha256"] = manifest
        for rel, data in sorted(payload.items()):
            info = tarfile.TarInfo(f"pkg/{rel}")
            info.size = len(data)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(data))
        for info, data in extra_members:
            tar.addfile(info, io.BytesIO(data) if data is not None else None)
    return sha(path.read_bytes())


class InstallTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.tarball = self.dir / "pkg.tar.gz"
        self.target = self.dir / "target"
        self.files = {"INDEX.md": b"index\n", "cli/tool.py": b"print(1)\n"}

    def tearDown(self):
        self.tmp.cleanup()

    def build(self, **kwargs):
        return make_tarball(self.tarball, self.files, **kwargs)

    def test_install_success(self):
        digest = self.build()
        files, entries, actual = installer.install(
            self.tarball, self.target, digest)
        self.assertEqual((files, entries, actual), (3, 2, digest))
        self.assertEqual((self.target / "INDEX.md").read_bytes(), b"index\n")
        self.assertEqual((self.target / "cli/tool.py").read_bytes(), b"print(1)\n")
        self.assertTrue((self.target / "MANIFEST.sha256").is_file())
        leftovers = [p.name for p in self.dir.iterdir()
                     if p.name.startswith(".busker-")]
        self.assertEqual(leftovers, [])

    def test_checksum_mismatch_aborts(self):
        self.build()
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, "0" * 64)
        self.assertEqual(ctx.exception.code, 3)
        self.assertFalse(self.target.exists())

    def test_manifest_hash_mismatch_aborts(self):
        wrong = {"INDEX.md": b"other\n", "cli/tool.py": self.files["cli/tool.py"]}
        digest = self.build(manifest_files=wrong)
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 4)
        self.assertFalse(self.target.exists())

    def test_unmanifested_file_aborts(self):
        digest = self.build(manifest_files={"INDEX.md": self.files["INDEX.md"]})
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 4)
        self.assertFalse(self.target.exists())

    def test_missing_manifest_aborts(self):
        digest = self.build(manifest_files="omit")
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 4)

    def test_unsafe_member_aborts(self):
        info = tarfile.TarInfo("pkg/../escape.txt")
        info.size = 1
        digest = self.build(extra_members=[(info, b"x")])
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 4)
        self.assertFalse((self.dir / "escape.txt").exists())
        self.assertFalse(self.target.exists())

    def test_symlink_member_aborts(self):
        info = tarfile.TarInfo("pkg/link")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        digest = self.build(extra_members=[(info, None)])
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 4)
        self.assertFalse(self.target.exists())

    def test_existing_target_refused_then_force_replaces(self):
        digest = self.build()
        self.target.mkdir()
        (self.target / "old.txt").write_text("old")
        with self.assertRaises(installer.InstallError) as ctx:
            installer.install(self.tarball, self.target, digest)
        self.assertEqual(ctx.exception.code, 5)
        self.assertEqual((self.target / "old.txt").read_text(), "old")
        installer.install(self.tarball, self.target, digest, force=True)
        self.assertFalse((self.target / "old.txt").exists())
        self.assertTrue((self.target / "INDEX.md").is_file())
        leftovers = [p.name for p in self.dir.iterdir()
                     if p.name.startswith(".busker-")]
        self.assertEqual(leftovers, [])

    def test_dry_run_installs_nothing(self):
        digest = self.build()
        files, entries, _ = installer.install(
            self.tarball, self.target, digest, dry_run=True)
        self.assertEqual((files, entries), (3, 2))
        self.assertFalse(self.target.exists())

    def test_no_sudo_or_path_edits_in_source(self):
        source = INSTALLER.read_text()
        for banned in ("sudo", "os.environ", "PATH", ".bashrc", ".zshrc",
                       "subprocess", "urllib", "socket"):
            self.assertNotIn(banned, source.replace(
                "no sudo, no PATH edits", "").replace(
                "Never invokes sudo/elevation", "").replace(
                "No PATH, shell-rc, or environment edits", ""))

    def test_cli_exit_codes(self):
        digest = self.build()
        ok = subprocess.run(
            [sys.executable, str(INSTALLER), str(self.tarball),
             str(self.target), "--expect-sha256", digest],
            capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertIn("manifest: 2/2 OK", ok.stdout)
        again = subprocess.run(
            [sys.executable, str(INSTALLER), str(self.tarball),
             str(self.target), "--expect-sha256", digest],
            capture_output=True, text=True)
        self.assertEqual(again.returncode, 5)

    def test_pinned_hash_is_v8_everywhere(self):
        # Stale-pin guard: installer, its README, and the loader README
        # must all name the same consolidated-v8 tarball and hash.
        self.assertEqual(installer.PINNED_SHA256, PINNED)
        godot = HERE.parent.parent
        for rel in ("installer/README.md", "loader/README.md",
                    "installer/install.py", "loader/loader.py"):
            text = (godot / rel).read_text()
            self.assertIn("busker-consolidated-v8", text, rel)
            self.assertNotIn("busker-consolidated-v1", text, rel)
            self.assertNotIn("busker-consolidated-v5", text, rel)
            self.assertNotIn("busker-consolidated-v6", text, rel)
            self.assertNotIn("busker-consolidated-v7", text, rel)
        for rel in ("installer/README.md", "loader/README.md"):
            self.assertIn(PINNED, (godot / rel).read_text(), rel)

    def test_default_expect_sha256_is_the_pin(self):
        # The CLI default must be the pin, not a stale copy: a synthetic
        # tarball without --expect-sha256 fails the checksum (exit 3).
        self.build()
        run = subprocess.run(
            [sys.executable, str(INSTALLER), str(self.tarball),
             str(self.target)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 3, run.stdout + run.stderr)
        self.assertIn(PINNED, run.stderr)
        self.assertFalse(self.target.exists())

    @unittest.skipUnless(REAL_TARBALL.is_file(), "consolidated tarball absent")
    def test_real_consolidated_tarball(self):
        files, entries, digest = installer.install(
            REAL_TARBALL, self.target, PINNED)
        self.assertEqual(digest, PINNED)
        self.assertEqual((files, entries), (534, 533))
        self.assertTrue((self.target / "INDEX.md").is_file())
        self.assertTrue((self.target / "cli/godot/headless-runner"
                         / "run_headless.py").is_file())
        count = sum(1 for p in self.target.rglob("*") if p.is_file())
        self.assertEqual(count, 534)


if __name__ == "__main__":
    unittest.main()
