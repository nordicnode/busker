#!/usr/bin/env python3
"""Loader tests — synthetic consolidated tree, no engine, no network."""

from __future__ import annotations

import hashlib
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import loader  # noqa: E402


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_template(godot: Path, name: str, marker: str, tests: int) -> None:
    base = godot / name
    write(base / "project.godot", "[application]\n")
    write(base / "README.md", f"# {name}\n")
    write(
        base / "tests" / "engine_test.gd",
        f'extends SceneTree\n# prints {marker} or {marker[:-5]}_FAIL\n',
    )
    body = "\n".join(f"    def test_{i}(self): pass" for i in range(tests))
    write(base / "tests" / f"test_{name}.py", f"class T:\n{body}\n")


def build_tree(root: Path) -> Path:
    """Consolidated layout: INDEX + MANIFEST + cli/godot/{2 templates,runner}."""
    godot = root / "cli" / "godot"
    make_template(godot, "sample-alpha", "SAMPLE_ALPHA_PASS", 2)
    make_template(godot, "sample-beta", "SAMPLE_BETA_PASS", 3)
    write(
        godot / "headless-runner" / "run_headless.py",
        'TEMPLATES = {"sample-alpha": "SAMPLE_ALPHA_PASS",'
        ' "sample-beta": "SAMPLE_BETA_PASS"}\n',
    )
    write(root / "cli" / "busker.py", "# cli placeholder\n")

    def stats(name: str) -> tuple[int, int]:
        files = [p for p in (godot / name).rglob("*") if p.is_file()]
        return len(files), sum(p.stat().st_size for p in files)

    a_files, a_bytes = stats("sample-alpha")
    b_files, b_bytes = stats("sample-beta")
    write(
        root / "INDEX.md",
        "# index\n\n"
        "| Template | Files | Bytes | Static tests | Engine PASS marker |\n"
        "|---|---:|---:|---:|---|\n"
        f"| `sample-alpha` | {a_files} | {a_bytes} | 2 | `SAMPLE_ALPHA_PASS` |\n"
        f"| `sample-beta` | {b_files} | {b_bytes} | 3 | `SAMPLE_BETA_PASS` |\n",
    )
    entries = []
    for path in sorted(root.rglob("*")):
        if path.is_file():
            rel = "./" + str(path.relative_to(root))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            entries.append(f"{digest}  {rel}")
    write(root / "MANIFEST.sha256", "\n".join(entries) + "\n")
    return root


def run_cli(argv: list[str]) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = loader.main(argv)
    return code, out.getvalue(), err.getvalue()


class LoaderTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = build_tree(Path(self.tmp.name) / "busker-consolidated-v1")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_discover_consolidated_and_godot_layouts(self) -> None:
        layout = loader.discover_layout(self.root)
        self.assertEqual(layout.kind, "consolidated")
        self.assertEqual(layout.manifest, self.root / "MANIFEST.sha256")
        godot_layout = loader.discover_layout(self.root / "cli" / "godot")
        self.assertEqual(godot_layout.kind, "godot")
        self.assertEqual(godot_layout.manifest, self.root / "MANIFEST.sha256")
        self.assertEqual(godot_layout.index, self.root / "INDEX.md")

    def test_discover_dev_layout_manifest_skips(self) -> None:
        dev = Path(self.tmp.name) / "dev"
        make_template(dev, "sample-alpha", "SAMPLE_ALPHA_PASS", 1)
        write(dev / "headless-runner" / "run_headless.py", "TEMPLATES = {}\n")
        layout = loader.discover_layout(dev)
        self.assertEqual(layout.kind, "dev")
        self.assertIsNone(layout.manifest)
        result = loader.verify_manifest(layout)
        self.assertEqual(result.status, "SKIP")

    def test_discover_rejects_empty_dir(self) -> None:
        empty = Path(self.tmp.name) / "empty"
        empty.mkdir()
        with self.assertRaises(loader.LoaderError):
            loader.discover_layout(empty)
        code, _, err = run_cli(["--root", str(empty), "list"])
        self.assertEqual(code, 2)
        self.assertIn("no Busker layout", err)

    def test_list_totals_and_markers(self) -> None:
        code, out, _ = run_cli(["--root", str(self.root), "list", "--json"])
        self.assertEqual(code, 0)
        data = json.loads(out)
        self.assertEqual(data["totals"]["templates"], 2)
        self.assertEqual(data["totals"]["static_tests"], 5)
        markers = {t["name"]: t["pass_marker"] for t in data["templates"]}
        self.assertEqual(
            markers,
            {"sample-alpha": "SAMPLE_ALPHA_PASS",
             "sample-beta": "SAMPLE_BETA_PASS"},
        )

    def test_show_and_unknown_template(self) -> None:
        code, out, _ = run_cli(
            ["--root", str(self.root), "show", "sample-alpha", "--json"]
        )
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["static_tests"], 2)
        code, _, err = run_cli(["--root", str(self.root), "show", "sample-nope"])
        self.assertEqual(code, 2)
        self.assertIn("unknown template", err)
        code, _, _ = run_cli(["--root", str(self.root), "show", "../etc"])
        self.assertEqual(code, 2)

    def test_verify_pass_then_tamper_and_missing(self) -> None:
        layout = loader.discover_layout(self.root)
        result = loader.verify_manifest(layout, strict=True)
        self.assertEqual(result.status, "PASS")
        self.assertEqual(result.ok, result.entries)

        target = self.root / "cli" / "godot" / "sample-alpha" / "README.md"
        target.write_text("tampered\n", encoding="utf-8")
        result = loader.verify_manifest(layout)
        self.assertEqual(result.status, "FAIL")
        self.assertEqual(len(result.mismatched), 1)

        target.unlink()
        result = loader.verify_manifest(layout)
        self.assertEqual(result.status, "FAIL")
        self.assertEqual(len(result.missing), 1)

    def test_verify_extra_strict_only(self) -> None:
        write(self.root / "cli" / "godot" / "sample-alpha" / "extra.txt", "x\n")
        layout = loader.discover_layout(self.root)
        self.assertEqual(loader.verify_manifest(layout).status, "PASS")
        strict = loader.verify_manifest(layout, strict=True)
        self.assertEqual(strict.status, "FAIL")
        self.assertEqual(len(strict.extras), 1)

    def test_verify_malformed_duplicate_unsafe(self) -> None:
        manifest = self.root / "MANIFEST.sha256"
        lines = manifest.read_text(encoding="utf-8").splitlines()
        lines.append("not a manifest line")
        lines.append(lines[0])  # duplicate
        lines.append("0" * 64 + "  ./../escape.txt")
        lines.append("0" * 64 + "  /etc/passwd")
        manifest.write_text("\n".join(lines) + "\n", encoding="utf-8")
        result = loader.verify_manifest(loader.discover_layout(self.root))
        self.assertEqual(result.status, "FAIL")
        self.assertEqual(len(result.malformed), 1)
        self.assertEqual(len(result.duplicates), 1)
        self.assertEqual(len(result.unsafe), 2)

    def test_check_pass_and_index_mismatch(self) -> None:
        code, out, _ = run_cli(["--root", str(self.root), "check"])
        self.assertEqual(code, 0)
        self.assertIn("OVERALL PASS", out)

        index = self.root / "INDEX.md"
        index.write_text(
            index.read_text(encoding="utf-8").replace("| 2 |", "| 99 |"),
            encoding="utf-8",
        )
        code, out, _ = run_cli(["--root", str(self.root), "check"])
        self.assertEqual(code, 1)
        self.assertIn("OVERALL FAIL", out)
        self.assertIn("static_tests=99", out)

    def test_check_runner_registry_mismatch(self) -> None:
        runner = self.root / "cli" / "godot" / "headless-runner" / "run_headless.py"
        runner.write_text(
            'TEMPLATES = {"sample-alpha": "SAMPLE_WRONG_PASS"}\n',
            encoding="utf-8",
        )
        layout = loader.discover_layout(self.root)
        problems = loader.cross_check(layout, loader.discover_templates(layout))
        self.assertTrue(any("absent from runner registry" in p for p in problems))
        self.assertTrue(any("SAMPLE_WRONG_PASS" in p for p in problems))

    def test_template_problems_missing_project_and_marker(self) -> None:
        godot = self.root / "cli" / "godot"
        (godot / "sample-beta" / "project.godot").unlink()
        write(
            godot / "sample-beta" / "tests" / "engine_test.gd",
            "extends SceneTree\n# no marker here\n",
        )
        templates = {
            t.name: t
            for t in loader.discover_templates(loader.discover_layout(self.root))
        }
        problems = templates["sample-beta"].problems
        self.assertTrue(any("project.godot" in p for p in problems))
        self.assertTrue(any("PASS markers" in p for p in problems))

    def test_run_dry_run_and_unknown_refused(self) -> None:
        code, out, _ = run_cli(
            ["--root", str(self.root), "run", "--static", "--dry-run",
             "sample-alpha"]
        )
        self.assertEqual(code, 0)
        self.assertIn("run_headless.py --static sample-alpha", out)
        code, _, err = run_cli(
            ["--root", str(self.root), "run", "--dry-run", "sample-nope"]
        )
        self.assertEqual(code, 2)
        self.assertIn("unknown template", err)


if __name__ == "__main__":
    unittest.main()
