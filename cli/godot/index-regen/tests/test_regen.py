"""Tests for index-regen/regen.py (synthetic trees, no engine)."""

from __future__ import annotations

import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
GODOT = HERE.parent.parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


regen = _load("busker_index_regen", HERE.parent / "regen.py")
loader = _load("busker_loader", GODOT / "loader" / "loader.py")


def make_template(root: Path, name: str = "sample-alpha",
                  marker: str = "SAMPLE_ALPHA_PASS",
                  static_tests: int = 2) -> Path:
    template = root / name
    (template / "tests").mkdir(parents=True)
    (template / "project.godot").write_text("[application]\n")
    (template / "main.gd").write_text("extends Node\n")
    (template / "tests" / "engine_test.gd").write_text(
        f'print("{marker}")\n')
    (template / "tests" / "test_alpha.py").write_text(
        "".join(f"    def test_{i}(self): pass\n"
                for i in range(static_tests)))
    return template


class RegenTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_rows_totals_and_loader_parse_compat(self) -> None:
        make_template(self.root)
        make_template(self.root, "sample-beta", "SAMPLE_BETA_PASS", 3)
        rendered = regen.render_index(regen.collect_rows(self.root))
        self.assertIn("Totals: 2 templates,", rendered)
        self.assertIn("5 static tests.", rendered)
        index = self.root / "INDEX.md"
        index.write_text(rendered)
        rows = loader.parse_index(index)
        self.assertEqual(sorted(rows), ["sample-alpha", "sample-beta"])
        self.assertEqual(rows["sample-alpha"]["files"], 4)
        self.assertEqual(rows["sample-alpha"]["static_tests"], 2)
        self.assertEqual(rows["sample-beta"]["pass_marker"],
                         "SAMPLE_BETA_PASS")

    def test_deterministic_and_idempotent(self) -> None:
        make_template(self.root)
        first = regen.render_index(regen.collect_rows(self.root))
        second = regen.render_index(regen.collect_rows(self.root))
        self.assertEqual(first, second)
        self.assertEqual(
            regen.main(["--root", str(self.root), "--write"]), 0)
        self.assertEqual(
            regen.main(["--root", str(self.root), "--check"]), 0)
        self.assertEqual((self.root / "INDEX.md").read_text(), first)

    def test_check_fails_when_stale_or_missing(self) -> None:
        make_template(self.root)
        self.assertEqual(
            regen.main(["--root", str(self.root), "--check"]), 1)
        regen.main(["--root", str(self.root), "--write"])
        (self.root / "sample-alpha" / "extra.gd").write_text("x\n")
        self.assertEqual(
            regen.main(["--root", str(self.root), "--check"]), 1)

    def test_missing_pass_marker_fails_closed(self) -> None:
        template = make_template(self.root)
        (template / "tests" / "engine_test.gd").write_text("print(1)\n")
        with self.assertRaises(regen.RegenError):
            regen.collect_rows(self.root)
        self.assertEqual(
            regen.main(["--root", str(self.root), "--write"]), 2)
        self.assertFalse((self.root / "INDEX.md").exists())

    def test_multiple_pass_markers_fail_closed(self) -> None:
        template = make_template(self.root)
        (template / "tests" / "engine_test.gd").write_text(
            'print("SAMPLE_ALPHA_PASS SAMPLE_OTHER_PASS")\n')
        with self.assertRaises(regen.RegenError):
            regen.collect_rows(self.root)

    def test_pycache_and_pyc_excluded(self) -> None:
        template = make_template(self.root)
        cache = template / "__pycache__"
        cache.mkdir()
        (cache / "x.pyc").write_bytes(b"\0" * 99)
        (template / "stale.pyc").write_bytes(b"\0" * 99)
        (row,) = regen.collect_rows(self.root)
        self.assertEqual(row.files, 4)

    def test_missing_project_or_engine_test_fails(self) -> None:
        template = make_template(self.root)
        (template / "project.godot").unlink()
        with self.assertRaises(regen.RegenError):
            regen.collect_rows(self.root)
        (template / "project.godot").write_text("[application]\n")
        (template / "tests" / "engine_test.gd").unlink()
        with self.assertRaises(regen.RegenError):
            regen.collect_rows(self.root)

    def test_no_templates_or_bad_root_fails(self) -> None:
        with self.assertRaises(regen.RegenError):
            regen.collect_rows(self.root)
        self.assertEqual(
            regen.main(["--root", str(self.root / "nope"), "--check"]), 2)


if __name__ == "__main__":
    unittest.main()
