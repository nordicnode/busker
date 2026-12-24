#!/usr/bin/env python3
"""Installer -> first Godot task end-to-end smoke.

Synthetic path (always runs): build a consolidated-style tarball from
the repo's sample-save template, install it with ../install.py, copy
the installed template to a fresh project dir, and verify the
documented first-task files are present (project.godot, save_system.gd,
tests/test_save_system.gd, tests/engine_test.gd). If a Godot binary is
available (GODOT_BIN or `godot` on PATH), run both headless engine
tests and require their PASS markers.

Real path (skipped unless the tarball exists): install the pinned
consolidated-v8 tarball (cli/godot/busker-consolidated-v8.tar.gz, or
$BUSKER_E2E_TARBALL), then run the installed CLI's first-task flow in
a copied sample-save project with a fresh HOME: init --project,
doctor (exit 3 = no key yet, must name the project), context list,
ask --dry-run (nothing sent). No network, no real key, no spend.
"""

import hashlib
import io
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
INSTALLER = HERE.parent / "install.py"
GODOT_DIR = HERE.parent.parent
SAMPLE_SAVE = GODOT_DIR / "sample-save"
REAL_TARBALL = Path(os.environ.get(
    "BUSKER_E2E_TARBALL",
    str(GODOT_DIR / "busker-consolidated-v8.tar.gz")))
FIRST_TASK_FILES = (
    "project.godot", "save_system.gd", "player.gd", "game.gd",
    "tests/test_save_system.gd", "tests/engine_test.gd",
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def build_tarball(path, files):
    manifest = "".join(
        f"{sha(data)}  ./{rel}\n" for rel, data in sorted(files.items())
    ).encode()
    payload = dict(files)
    payload["MANIFEST.sha256"] = manifest
    with tarfile.open(path, "w:gz") as tar:
        root = tarfile.TarInfo("pkg/")
        root.type = tarfile.DIRTYPE
        tar.addfile(root)
        for rel, data in sorted(payload.items()):
            info = tarfile.TarInfo(f"pkg/{rel}")
            info.size = len(data)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(data))
    return sha(path.read_bytes())


def run(cmd, cwd=None, env=None, timeout=120):
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True,
                          text=True, timeout=timeout)


def godot_bin():
    candidate = os.environ.get("GODOT_BIN") or shutil.which("godot")
    return candidate if candidate and Path(candidate).is_file() else None


class FirstTaskE2ETest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def install(self, tarball, target, digest=None):
        cmd = [sys.executable, str(INSTALLER), str(tarball), str(target)]
        if digest:
            cmd += ["--expect-sha256", digest]
        result = run(cmd)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def assert_first_task_project(self, project):
        for rel in FIRST_TASK_FILES:
            self.assertTrue((project / rel).is_file(),
                            f"installed first-task file missing: {rel}")
        binary = godot_bin()
        if not binary:
            return
        for script, marker in (
                ("tests/test_save_system.gd", "PASS save system round-trip"),
                ("tests/engine_test.gd", "SAMPLE_SAVE_PASS")):
            result = run([binary, "--headless", "--path", str(project),
                          "--script", script], timeout=180)
            self.assertEqual(result.returncode, 0,
                             result.stdout + result.stderr)
            self.assertIn(marker, result.stdout + result.stderr)

    def test_synthetic_install_to_first_godot_task(self):
        files = {"INDEX.md": b"synthetic\n"}
        for path in sorted(SAMPLE_SAVE.rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts:
                rel = path.relative_to(SAMPLE_SAVE).as_posix()
                files[f"cli/godot/sample-save/{rel}"] = path.read_bytes()
        tarball = self.dir / "pkg.tar.gz"
        digest = build_tarball(tarball, files)
        target = self.dir / "installed"
        self.install(tarball, target, digest)
        project = self.dir / "project"
        shutil.copytree(target / "cli/godot/sample-save", project)
        self.assert_first_task_project(project)

    @unittest.skipUnless(REAL_TARBALL.is_file(),
                         "consolidated tarball absent")
    def test_real_install_to_first_godot_task(self):
        target = self.dir / "installed"
        self.install(REAL_TARBALL, target)  # pinned checksum, no override
        busker = target / "cli/busker.py"
        self.assertTrue(busker.is_file(), "installed cli/busker.py missing")
        project = self.dir / "project"
        shutil.copytree(target / "cli/godot/sample-save", project)
        self.assert_first_task_project(project)

        home = self.dir / "home"
        home.mkdir()
        env = dict(os.environ, HOME=str(home),
                   PYTHONDONTWRITEBYTECODE="1")
        env.pop("BUSKER_PROVIDER_KEY", None)

        init = run([sys.executable, str(busker), "init", "--project"],
                   cwd=project, env=env)
        self.assertEqual(init.returncode, 0, init.stdout + init.stderr)
        self.assertTrue((project / ".busker.toml").is_file())

        doctor = run([sys.executable, str(busker), "doctor"],
                     cwd=project, env=env)
        # Fresh HOME has no key: doctor must fail closed (exit 3) while
        # still naming the detected Godot project.
        self.assertEqual(doctor.returncode, 3, doctor.stdout + doctor.stderr)
        self.assertIn("Godot 4 detected", doctor.stdout + doctor.stderr)

        context = run([sys.executable, str(busker), "context", "list",
                       "player.gd"], cwd=project, env=env)
        self.assertEqual(context.returncode, 0,
                         context.stdout + context.stderr)
        self.assertIn("include player.gd", context.stdout)

        ask = run([sys.executable, str(busker), "ask", "add delete_save",
                   "player.gd", "--dry-run"], cwd=project, env=env)
        self.assertEqual(ask.returncode, 0, ask.stdout + ask.stderr)
        self.assertIn("nothing sent", ask.stdout + ask.stderr)
        self.assertIn("add delete_save", ask.stdout)

        # Installed-layout regressions (v8): the same first task from
        # a project subdirectory. doctor/init resolve the root
        # up-tree; context/ask must fall back to the root for
        # project-root file names instead of "file not found".
        subdir = project / "sub" / "deep"
        subdir.mkdir(parents=True)
        context_sub = run([sys.executable, str(busker), "context", "list",
                           "player.gd"], cwd=subdir, env=env)
        self.assertEqual(context_sub.returncode, 0,
                         context_sub.stdout + context_sub.stderr)
        self.assertIn("include player.gd", context_sub.stdout)
        ask_sub = run([sys.executable, str(busker), "ask",
                       "add delete_save", "player.gd", "--dry-run"],
                      cwd=subdir, env=env)
        self.assertEqual(ask_sub.returncode, 0,
                         ask_sub.stdout + ask_sub.stderr)
        self.assertIn("add delete_save", ask_sub.stdout)
        # Traversal out of the project stays refused from a subdir.
        escape = run([sys.executable, str(busker), "context", "list",
                      "../../../home"], cwd=subdir, env=env)
        self.assertIn("outside project root", escape.stdout)

        # Doctor must not report green over a key-bearing
        # .busker.toml that init/context/ask refuse (exit 2).
        toml = project / ".busker.toml"
        original = toml.read_bytes()
        toml.write_text('key = "must-not-be-here"\n')
        doctor_key = run([sys.executable, str(busker), "doctor"],
                         cwd=project, env=dict(env, BUSKER_PROVIDER_KEY="fake"))
        self.assertEqual(doctor_key.returncode, 2,
                         doctor_key.stdout + doctor_key.stderr)
        self.assertIn(".busker.toml contains", doctor_key.stderr)
        toml.write_bytes(original)

        # init --project must refuse a .busker.toml symlink instead
        # of writing through it outside the project.
        toml.unlink()
        outside = self.dir / "outside.toml"
        toml.symlink_to(outside)
        init_link = run([sys.executable, str(busker), "init", "--project"],
                        cwd=project, env=env)
        self.assertEqual(init_link.returncode, 2,
                         init_link.stdout + init_link.stderr)
        self.assertFalse(outside.exists())
        toml.unlink()
        init_clean = run([sys.executable, str(busker), "init", "--project"],
                         cwd=subdir, env=env)
        self.assertEqual(init_clean.returncode, 0,
                         init_clean.stdout + init_clean.stderr)
        self.assertTrue(toml.is_file())


if __name__ == "__main__":
    unittest.main()
