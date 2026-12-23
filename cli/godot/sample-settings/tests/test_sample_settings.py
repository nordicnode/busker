"""Static + mirror tests for sample-settings. No engine required.

Mirror of settings.gd load validation: volume numeric+finite clamped
-60..0, muted/fullscreen strictly bool, missing -> defaults.
"""
import math
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore", "README.md", "main.gd", "main.tscn",
    "project.godot", "settings.gd",
    "tests/engine_test.gd", "tests/test_sample_settings.py",
}


def mirror_load(values):
    """values: dict or None (missing file). Returns (err, state)."""
    if values is None:
        return ("OK", (0.0, False, False))
    vol = values.get("volume_db", 0.0)
    mute = values.get("muted", False)
    full = values.get("fullscreen", False)
    if isinstance(vol, bool) or not isinstance(vol, (int, float)):
        return ("ERR_INVALID_DATA", None)
    if isinstance(vol, float) and not math.isfinite(vol):
        return ("ERR_INVALID_DATA", None)
    if not isinstance(mute, bool) or not isinstance(full, bool):
        return ("ERR_INVALID_DATA", None)
    return ("OK", (max(-60.0, min(0.0, float(vol))), mute, full))


class TestSampleSettings(unittest.TestCase):
    def test_exact_file_set_trap_free(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for rel in EXPECTED:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)

    def test_project_shape(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn('Settings="*res://settings.gd"', text)
        self.assertIn('run/main_scene="res://main.tscn"', text)

    def test_settings_shape(self):
        text = (ROOT / "settings.gd").read_text()
        for needle in ('SETTINGS_PATH := "user://settings.cfg"',
                       "MIN_VOLUME_DB := -60.0", "MAX_VOLUME_DB := 0.0",
                       "ConfigFile.new()", "ERR_FILE_NOT_FOUND",
                       "ERR_INVALID_DATA", "is_finite",
                       "AudioServer.set_bus_volume_db(0,",
                       "AudioServer.set_bus_mute(0, muted)",
                       "DisplayServer.window_set_mode"):
            self.assertIn(needle, text)

    def test_main_shape(self):
        text = (ROOT / "main.gd").read_text()
        for needle in ("Settings.load_settings()", "Settings.apply_settings()",
                       "Settings.save_settings()", "KEY_M", "KEY_F",
                       "KEY_UP", "KEY_DOWN"):
            self.assertIn(needle, text)
        scene = (ROOT / "main.tscn").read_text()
        self.assertIn('path="res://main.gd"', scene)
        self.assertNotIn("uid=", scene)

    def test_mirror_defaults_and_roundtrip(self):
        self.assertEqual(mirror_load(None), ("OK", (0.0, False, False)))
        self.assertEqual(
            mirror_load({"volume_db": -12.5, "muted": True, "fullscreen": True}),
            ("OK", (-12.5, True, True)))
        self.assertEqual(mirror_load({}), ("OK", (0.0, False, False)))

    def test_mirror_clamps(self):
        self.assertEqual(mirror_load({"volume_db": 30})[1][0], 0.0)
        self.assertEqual(mirror_load({"volume_db": -999})[1][0], -60.0)

    def test_mirror_rejects_invalid(self):
        bad = [
            {"volume_db": "loud"}, {"volume_db": True},
            {"volume_db": float("nan")}, {"volume_db": float("inf")},
            {"muted": 1}, {"muted": "yes"}, {"fullscreen": 0},
            {"fullscreen": None},
        ]
        for values in bad:
            self.assertEqual(mirror_load(values)[0], "ERR_INVALID_DATA", values)


if __name__ == "__main__":
    unittest.main()
