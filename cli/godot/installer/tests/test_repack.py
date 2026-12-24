#!/usr/bin/env python3
"""Repack patch guards (synthetic, always runs).

The real v8 tarball is absent in CI, so the exact-anchor patching
that produces it is tested here against a fixture payload built
from the patch anchors themselves: every patch must apply exactly
once, a second application must abort, and a missing file must
abort instead of silently shipping an unpatched CLI.
"""

import importlib.util
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location(
    "repack", HERE.parent / "repack.py")
repack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repack)


def fixture_payload():
    files = {}
    for rel, old, _new in repack.PATCHES:
        files[rel] = files.get(rel, b"") + old.encode()
    return files


class RepackPatchTest(unittest.TestCase):
    def test_patches_apply_once_with_markers(self):
        files = repack.apply_patches(fixture_payload())
        context = files["cli/context.py"].decode()
        busker = files["cli/busker.py"].decode()
        # context/ask project-root fallback from subdirectories.
        self.assertIn("rooted = os.path.join(root, named)", context)
        # doctor refuses key-bearing .busker.toml like other commands.
        self.assertIn("keystore.project_config_has_key(root)", busker)
        # init --project refuses symlinks, creates O_EXCL|O_NOFOLLOW.
        self.assertIn("os.path.islink(p)", busker)
        self.assertIn("os.O_EXCL", busker)
        self.assertIn("O_NOFOLLOW", busker)

    def test_double_patch_aborts(self):
        files = repack.apply_patches(fixture_payload())
        with self.assertRaises(SystemExit):
            repack.apply_patches(files)

    def test_missing_file_aborts(self):
        files = fixture_payload()
        del files["cli/context.py"]
        with self.assertRaises(SystemExit):
            repack.apply_patches(files)

    def test_v8_pin_shape(self):
        self.assertEqual(repack.V8_ROOT, "busker-consolidated-v8")
        self.assertEqual(len(repack.V7_SHA256), 64)


if __name__ == "__main__":
    unittest.main()
