import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, NOT_FOUND, INVALID_DATA = 0, 1, 3, 4
MODES = ["none", "protan", "deutan", "tritan"]
PALETTES = {
    "none": {"background": "1a1d29", "text": "e8eaf2",
             "accent": "5aa9e6", "danger": "e4572e",
             "success": "3fae6a"},
    "protan": {"background": "1a1d29", "text": "e8eaf2",
               "accent": "5aa9e6", "danger": "f2b705",
               "success": "3e7cb1"},
    "deutan": {"background": "1a1d29", "text": "e8eaf2",
               "accent": "7b6fd6", "danger": "f2b705",
               "success": "2a9d8f"},
    "tritan": {"background": "1a1d29", "text": "e8eaf2",
               "accent": "e4572e", "danger": "d64570",
               "success": "2a9d8f"},
}
HIGH_CONTRAST = {"background": "000000", "text": "ffffff",
                 "accent": "ffff00", "danger": "ff8000",
                 "success": "00ffff"}


class Access:
    def __init__(self):
        self.tenths, self.contrast = 10, False
        self.mode, self.motion = "none", False
        self.shake, self.subs = 100, True
        self.events = []

    def text_scale(self):
        return self.tenths / 10.0

    def set_text_scale(self, value):
        if not math.isfinite(value):
            return INVALID
        tenths = round(value * 10)
        if tenths < 8 or tenths > 20:
            return INVALID
        if abs(value - tenths / 10.0) > 1e-9:
            return INVALID
        if tenths == self.tenths:
            return OK
        self.tenths = tenths
        self.events.append("text_scale")
        return OK

    def adjust_text_scale(self, steps):
        tenths = max(8, min(20, self.tenths + steps))
        if tenths == self.tenths:
            return OK
        self.tenths = tenths
        self.events.append("text_scale")
        return OK

    def _set_bool(self, attr, value, name):
        if value == getattr(self, attr):
            return OK
        setattr(self, attr, value)
        self.events.append(name)
        return OK

    def set_high_contrast(self, v):
        return self._set_bool("contrast", v, "high_contrast")

    def set_reduce_motion(self, v):
        return self._set_bool("motion", v, "reduce_motion")

    def set_subtitles(self, v):
        return self._set_bool("subs", v, "subtitles")

    def set_colorblind_mode(self, mode):
        if mode not in MODES:
            return INVALID
        if mode == self.mode:
            return OK
        self.mode = mode
        self.events.append("colorblind")
        return OK

    def cycle_colorblind(self):
        self.set_colorblind_mode(
            MODES[(MODES.index(self.mode) + 1) % len(MODES)])
        return self.mode

    def set_shake_percent(self, value):
        if value < 0 or value > 100 or value % 10 != 0:
            return INVALID
        if value == self.shake:
            return OK
        self.shake = value
        self.events.append("shake")
        return OK

    def reset_defaults(self):
        self.__init__()
        self.events.append("reset")

    def color(self, role):
        table = HIGH_CONTRAST if self.contrast \
            else PALETTES[self.mode]
        return table.get(role, "ff00ff")

    def scaled_font_size(self, base):
        if base <= 0:
            return 8
        return max(8, round(base * self.text_scale()))

    def shake_amplitude(self, base):
        if self.motion or base <= 0 or not math.isfinite(base):
            return 0.0
        return base * self.shake / 100.0

    def flash_allowed(self):
        return not self.motion

    def load_dict(self, data):
        known = {"scale_tenths", "high_contrast", "colorblind",
                 "reduce_motion", "shake_percent", "subtitles"}
        if set(data) - known:
            return INVALID_DATA
        tenths = data.get("scale_tenths", 10)
        contrast = data.get("high_contrast", False)
        mode = data.get("colorblind", "none")
        motion = data.get("reduce_motion", False)
        shake = data.get("shake_percent", 100)
        subs = data.get("subtitles", True)
        if not isinstance(tenths, int) \
                or isinstance(tenths, bool) \
                or tenths < 8 or tenths > 20:
            return INVALID_DATA
        if not all(isinstance(x, bool)
                   for x in (contrast, motion, subs)):
            return INVALID_DATA
        if mode not in MODES:
            return INVALID_DATA
        if not isinstance(shake, int) \
                or isinstance(shake, bool) \
                or shake < 0 or shake > 100 or shake % 10:
            return INVALID_DATA
        self.tenths, self.contrast, self.mode = \
            tenths, contrast, mode
        self.motion, self.shake, self.subs = motion, shake, subs
        self.events.append("load")
        return OK


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "access.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_access.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"://", data, rel)

    def test_project_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("config_version=5", project)
        self.assertIn("cycle_colorblind={", project)
        self.assertIn('"physical_keycode":66', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertNotIn("[autoload]", project)
        self.assertIn('run/main_scene="res://main.tscn"', project)

    def test_source_shape_and_palette_hexes(self):
        src = read("access.gd")
        for token in ["extends RefCounted", "signal changed",
                      "func set_text_scale",
                      "func cycle_colorblind",
                      "func scaled_font_size",
                      "func shake_amplitude",
                      "func flash_allowed",
                      "ERR_INVALID_PARAMETER",
                      "ERR_INVALID_DATA", "Color.MAGENTA"]:
            self.assertIn(token, src)
        for table in list(PALETTES.values()) + [HIGH_CONTRAST]:
            for hex_value in table.values():
                self.assertIn(f'"{hex_value}"', src)
        main = read("main.gd")
        for token in ['preload("res://access.gd")',
                      "user://access.cfg",
                      'event.is_action_pressed("cycle_colorblind")']:
            self.assertIn(token, main)
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_ACCESS_PASS", engine)
        self.assertIn("SAMPLE_ACCESS_FAIL", engine)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        a = Access()
        self.assertEqual(a.text_scale(), 1.0)
        self.assertEqual(a.mode, "none")
        self.assertEqual(a.scaled_font_size(20), 20)
        self.assertEqual(a.shake_amplitude(10.0), 10.0)
        self.assertTrue(a.flash_allowed())
        self.assertTrue(a.subs)

    def test_refusals_unchanged(self):
        a = Access()
        for bad in (0.5, 2.5, 1.25, float("nan"),
                    float("inf")):
            self.assertEqual(a.set_text_scale(bad), INVALID)
        self.assertEqual(a.set_colorblind_mode("achroma"),
                         INVALID)
        for bad in (33, 110, -10):
            self.assertEqual(a.set_shake_percent(bad), INVALID)
        self.assertEqual(
            (a.tenths, a.mode, a.shake, a.events),
            (10, "none", 100, []))

    def test_same_value_silent(self):
        a = Access()
        self.assertEqual(a.set_text_scale(1.0), OK)
        self.assertEqual(a.set_high_contrast(False), OK)
        self.assertEqual(a.set_colorblind_mode("none"), OK)
        self.assertEqual(a.set_shake_percent(100), OK)
        self.assertEqual(a.events, [])

    def test_scale_and_font(self):
        a = Access()
        a.set_text_scale(1.5)
        self.assertEqual(a.scaled_font_size(20), 30)
        self.assertEqual(a.scaled_font_size(0), 8)
        a.adjust_text_scale(99)
        self.assertEqual(a.text_scale(), 2.0)
        a.adjust_text_scale(-99)
        self.assertEqual(a.text_scale(), 0.8)
        self.assertEqual(a.scaled_font_size(20), 16)

    def test_palettes_distinct_and_contrast(self):
        a = Access()
        for mode in MODES:
            a.set_colorblind_mode(mode)
            self.assertNotEqual(a.color("danger"),
                                a.color("success"), mode)
            self.assertNotEqual(a.color("text"),
                                a.color("background"), mode)
        self.assertEqual(a.cycle_colorblind(), "none")
        a.set_high_contrast(True)
        self.assertEqual(a.color("background"), "000000")
        self.assertEqual(a.color("text"), "ffffff")
        self.assertEqual(a.color("no_such_role"), "ff00ff")

    def test_cycle_order(self):
        a = Access()
        self.assertEqual(
            [a.cycle_colorblind() for _ in range(4)],
            ["protan", "deutan", "tritan", "none"])

    def test_motion_shake_flash(self):
        a = Access()
        a.set_shake_percent(50)
        self.assertEqual(a.shake_amplitude(10.0), 5.0)
        a.set_reduce_motion(True)
        self.assertEqual(a.shake_amplitude(10.0), 0.0)
        self.assertFalse(a.flash_allowed())
        a.set_reduce_motion(False)
        self.assertEqual(a.shake_amplitude(-1.0), 0.0)
        self.assertEqual(a.shake_amplitude(float("nan")), 0.0)

    def test_load_roundtrip_and_defaults(self):
        a = Access()
        self.assertEqual(a.load_dict({
            "scale_tenths": 13, "colorblind": "deutan",
            "subtitles": False, "shake_percent": 50}), OK)
        self.assertEqual(
            (a.text_scale(), a.mode, a.subs, a.shake,
             a.contrast, a.motion),
            (1.3, "deutan", False, 50, False, False))

    def test_corrupt_loads_unchanged(self):
        a = Access()
        a.load_dict({"scale_tenths": 13, "colorblind": "deutan"})
        before = (a.tenths, a.mode, a.shake)
        for bad in ({"colorblind": "achroma"},
                    {"scale_tenths": 99},
                    {"scale_tenths": "13"},
                    {"high_contrast": 1},
                    {"shake_percent": 33},
                    {"unknown_key": True}):
            self.assertEqual(a.load_dict(bad), INVALID_DATA, bad)
            self.assertEqual((a.tenths, a.mode, a.shake), before)

    def test_reset(self):
        a = Access()
        a.set_text_scale(2.0)
        a.set_colorblind_mode("tritan")
        a.set_subtitles(False)
        a.reset_defaults()
        self.assertEqual(
            (a.text_scale(), a.mode, a.subs, a.shake),
            (1.0, "none", True, 100))
        self.assertEqual(a.events, ["reset"])


if __name__ == "__main__":
    unittest.main()
