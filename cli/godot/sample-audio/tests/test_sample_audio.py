"""Static + mirror tests for sample-audio. No engine required.

Mirror of audio.gd bus logic: Music/SFX (+Master) known, volume
clamped -60..0, non-finite/unknown refused, ensure idempotent.
"""
import math
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore", "README.md", "audio.gd", "main.gd", "main.tscn",
    "project.godot",
    "tests/engine_test.gd", "tests/test_sample_audio.py",
}

BUSES = ("Music", "SFX")


class Mirror:
    def __init__(self):
        self.buses = {"Master": [0.0, False]}  # name -> [db, muted]

    def ensure_buses(self):
        for name in BUSES:
            self.buses.setdefault(name, [0.0, False])

    def set_volume(self, name, db):
        if name != "Master" and name not in BUSES:
            return "ERR_INVALID_PARAMETER"
        if not math.isfinite(db):
            return "ERR_INVALID_PARAMETER"
        self.ensure_buses()
        self.buses[name][0] = max(-60.0, min(0.0, db))
        return "OK"

    def set_muted(self, name, muted):
        if name != "Master" and name not in BUSES:
            return "ERR_INVALID_PARAMETER"
        self.ensure_buses()
        self.buses[name][1] = muted
        return "OK"


class TestSampleAudio(unittest.TestCase):
    def test_exact_file_set_trap_free(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for rel in EXPECTED:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"=", data, rel)

    def test_project_shape(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn('Audio="*res://audio.gd"', text)
        self.assertIn('run/main_scene="res://main.tscn"', text)

    def test_audio_shape(self):
        text = (ROOT / "audio.gd").read_text()
        for needle in ('BUS_NAMES: Array[String] = ["Music", "SFX"]',
                       "MIN_VOLUME_DB := -60.0", "MAX_VOLUME_DB := 0.0",
                       "AudioServer.add_bus", "AudioServer.set_bus_name",
                       'AudioServer.set_bus_send(idx, "Master")',
                       "ERR_INVALID_PARAMETER", "is_finite",
                       "AudioStreamWAV.FORMAT_16_BITS", "encode_s16"):
            self.assertIn(needle, text)

    def test_main_shape(self):
        text = (ROOT / "main.gd").read_text()
        for needle in ("Audio.ensure_buses()", 'music_player.bus = &"Music"',
                       'sfx_player.bus = &"SFX"', "Audio.make_tone",
                       "KEY_1", "KEY_2", "KEY_Q", "KEY_A", "KEY_W",
                       "KEY_S", "KEY_M", "KEY_N"):
            self.assertIn(needle, text)
        scene = (ROOT / "main.tscn").read_text()
        self.assertIn('bus = &"Music"', scene)
        self.assertIn('bus = &"SFX"', scene)
        self.assertIn('type="AudioStreamPlayer"', scene)

    def test_mirror_ensure_idempotent(self):
        m = Mirror()
        m.ensure_buses()
        snapshot = dict(m.buses)
        m.ensure_buses()
        self.assertEqual(m.buses, snapshot)
        self.assertEqual(set(m.buses), {"Master", "Music", "SFX"})

    def test_mirror_volume_clamp_and_mute(self):
        m = Mirror()
        self.assertEqual(m.set_volume("Music", -12.0), "OK")
        self.assertEqual(m.buses["Music"][0], -12.0)
        m.set_volume("Music", 30.0)
        self.assertEqual(m.buses["Music"][0], 0.0)
        m.set_volume("SFX", -999.0)
        self.assertEqual(m.buses["SFX"][0], -60.0)
        self.assertEqual(m.set_muted("SFX", True), "OK")
        self.assertTrue(m.buses["SFX"][1])

    def test_mirror_rejects_unknown_and_nonfinite(self):
        m = Mirror()
        self.assertEqual(m.set_volume("Nope", -6.0), "ERR_INVALID_PARAMETER")
        self.assertEqual(m.set_muted("Nope", True), "ERR_INVALID_PARAMETER")
        self.assertEqual(m.set_volume("Music", float("nan")),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(m.set_volume("Music", float("inf")),
                         "ERR_INVALID_PARAMETER")
        self.assertNotIn("Nope", m.buses)


if __name__ == "__main__":
    unittest.main()
