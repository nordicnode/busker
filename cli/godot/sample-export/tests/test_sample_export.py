"""Static + mirror tests for sample-export. No engine required.

Mirror of export_presets.gd validate_presets(): unique non-empty
names, known platform, matching extension, relative build/ path
without .., bool runnable. Also parses the shipped cfg directly.
"""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore", "README.md", "export_presets.cfg",
    "export_presets.gd", "main.gd", "main.tscn", "project.godot",
    "tests/engine_test.gd", "tests/test_sample_export.py",
}

PLATFORM_EXTENSIONS = {
    "Linux": ".x86_64", "Windows Desktop": ".exe", "Web": ".html",
}


def parse_presets(text):
    presets, current = [], None
    for line in text.splitlines():
        line = line.strip()
        m = re.fullmatch(r"\[preset\.(\d+)\]", line)
        if m:
            current = {}
            presets.append(current)
            continue
        if line.startswith("["):
            current = None
            continue
        if current is not None and "=" in line:
            key, _, value = line.partition("=")
            value = value.strip()
            if value.startswith('"') and value.endswith('"'):
                value = value[1:-1]
            elif value in ("true", "false"):
                value = value == "true"
            current[key.strip()] = value
    return presets


def mirror_validate(presets):
    problems = []
    if not presets:
        problems.append("no presets defined")
    seen = set()
    for p in presets:
        name, platform = p.get("name", ""), p.get("platform", "")
        path = p.get("export_path", "")
        if not name:
            problems.append("preset with empty name")
        elif name in seen:
            problems.append("duplicate preset name: " + name)
        seen.add(name)
        if platform not in PLATFORM_EXTENSIONS:
            problems.append("unknown platform: " + platform)
        elif not path.endswith(PLATFORM_EXTENSIONS[platform]):
            problems.append(name + ": export_path must end "
                            + PLATFORM_EXTENSIONS[platform])
        if not path.startswith("build/"):
            problems.append(name + ": export_path must be under build/")
        if ".." in path or path.startswith("/"):
            problems.append(name + ": export_path must be relative, no ..")
        if not isinstance(p.get("runnable"), bool):
            problems.append(name + ": runnable must be bool")
    return problems


class TestSampleExport(unittest.TestCase):
    def test_exact_file_set_trap_free(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for rel in EXPECTED:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"://", data, rel)

    def test_project_and_gitignore_shape(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertIn("build/", (ROOT / ".gitignore").read_text())

    def test_shipped_presets_parse_and_validate(self):
        presets = parse_presets((ROOT / "export_presets.cfg").read_text())
        self.assertEqual([p["name"] for p in presets],
                         ["Linux", "Windows Desktop", "Web"])
        self.assertEqual(mirror_validate(presets), [])
        for p in presets:
            self.assertTrue(p["runnable"])

    def test_validator_shape(self):
        text = (ROOT / "export_presets.gd").read_text()
        for needle in ('PRESETS_PATH := "res://export_presets.cfg"',
                       "PLATFORM_EXTENSIONS", "ConfigFile.new()",
                       "validate_presets", "duplicate preset name",
                       "unknown platform", "must be under build/"):
            self.assertIn(needle, text)
        # Validator must not export or fetch templates.
        for banned in ("OS.execute", "HTTPRequest", "request("):
            self.assertNotIn(banned, text)

    def test_main_shape(self):
        text = (ROOT / "main.gd").read_text()
        self.assertIn("ExportPresets.load_presets()", text)
        scene = (ROOT / "main.tscn").read_text()
        self.assertIn('path="res://main.gd"', scene)
        self.assertNotIn("uid=", scene)

    def test_engine_test_shape(self):
        text = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_EXPORT_PASS", text)
        self.assertIn("SAMPLE_EXPORT_FAIL", text)

    def test_mirror_rejects_bad_presets(self):
        bad = [
            {"name": "Linux", "platform": "Linux", "runnable": True,
             "export_path": "build/linux/game.exe"},
            {"name": "Linux", "platform": "Plan9", "runnable": "yes",
             "export_path": "../escape.x86_64"},
        ]
        self.assertGreaterEqual(len(mirror_validate(bad)), 5)

    def test_mirror_empty_and_escape(self):
        self.assertEqual(mirror_validate([]), ["no presets defined"])
        escape = [{"name": "Web", "platform": "Web", "runnable": True,
                   "export_path": "/abs/index.html"}]
        problems = mirror_validate(escape)
        self.assertTrue(any("under build/" in p for p in problems))
        self.assertTrue(any("relative" in p for p in problems))


if __name__ == "__main__":
    unittest.main()
