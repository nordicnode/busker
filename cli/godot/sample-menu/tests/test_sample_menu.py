import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

def clamp(v): return max(-60.0, min(0.0, v))

class Menu:
    """Mirror of settings.gd store + settings_menu.gd staging."""
    DEFAULTS = (0.0, False, False)
    def __init__(self):
        self.committed = list(self.DEFAULTS)
        self.staged = list(self.DEFAULTS)
        self.visible = False
        self.saved = None
    def open(self):
        self.staged = list(self.committed); self.visible = True
    def is_dirty(self):
        return self.visible and (
            clamp(self.staged[0]) != self.committed[0]
            or self.staged[1] != self.committed[1]
            or self.staged[2] != self.committed[2])
    def apply(self):
        if not self.visible: return False
        self.committed = [clamp(self.staged[0]), self.staged[1], self.staged[2]]
        self.saved = list(self.committed); self.visible = False; return True
    def cancel(self):
        if not self.visible: return
        self.staged = list(self.committed); self.visible = False
    def stage_defaults(self):
        self.staged = list(self.DEFAULTS)

def load_cfg(values, committed):
    """Mirror load_settings validation: wrong type/non-finite rejects."""
    vol, mute, full = values
    if not isinstance(vol, (int, float)) or isinstance(vol, bool): return None
    if vol != vol or vol in (float("inf"), float("-inf")): return None
    if not isinstance(mute, bool) or not isinstance(full, bool): return None
    return [clamp(float(vol)), mute, full]

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "main.gd", "main.tscn",
            "project.godot", "settings.gd", "settings_menu.gd",
            "tests/engine_test.gd", "tests/test_sample_menu.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_inputmap(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":79', t); self.assertIn("open_settings=", t)
        self.assertNotIn("[autoload]", t)
    def test_menu_shape(self):
        m = (ROOT / "settings_menu.gd").read_text()
        for s in ["signal settings_applied", "signal menu_closed", "func open_menu",
                  "func apply_changes", "func cancel_changes", "func stage_defaults",
                  "func is_dirty", "set_value_no_signal", "set_pressed_no_signal",
                  'event.is_action_pressed("ui_cancel")',
                  "key.keycode == KEY_ESCAPE",
                  "key.physical_keycode == KEY_ESCAPE",
                  "func _is_cancel_event"]:
            self.assertIn(s, m)
        self.assertIn("SAMPLE_MENU_PASS", (ROOT / "tests/engine_test.gd").read_text())
        self.assertIn("SAMPLE_MENU_FAIL", (ROOT / "tests/engine_test.gd").read_text())
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="SettingsMenu" type="CanvasLayer"', 'name="VolumeSlider" type="HSlider"',
                  "min_value = -60.0", "max_value = 0.0", 'name="MuteCheck" type="CheckBox"',
                  'name="FullscreenCheck" type="CheckBox"', 'name="Apply" type="Button"',
                  'name="Cancel" type="Button"', 'name="Reset" type="Button"',
                  'name="OpenButton" type="Button"']:
            self.assertIn(s, t)
    def test_store_shape(self):
        s = (ROOT / "settings.gd").read_text()
        for x in ['"user://menu_settings.cfg"', "ERR_INVALID_DATA", "is_finite",
                  "func save_settings", "func load_settings", "func apply_settings",
                  "func reset_defaults", "AudioServer.set_bus_volume_db(0"]:
            self.assertIn(x, s)

class Mirror(unittest.TestCase):
    def test_open_not_dirty(self):
        m = Menu(); m.committed = [-12.0, True, False]; m.open()
        self.assertEqual(m.staged, [-12.0, True, False]); self.assertFalse(m.is_dirty())
    def test_stage_then_cancel_discards(self):
        m = Menu(); m.open(); m.staged = [-20.0, True, False]
        self.assertTrue(m.is_dirty()); self.assertEqual(m.committed, [0.0, False, False])
        m.cancel(); self.assertFalse(m.visible)
        self.assertEqual(m.committed, [0.0, False, False]); self.assertIsNone(m.saved)
        m.open(); self.assertEqual(m.staged, [0.0, False, False])
    def test_apply_commits_and_saves(self):
        m = Menu(); m.open(); m.staged = [-12.0, True, False]
        self.assertTrue(m.apply()); self.assertFalse(m.visible)
        self.assertEqual(m.committed, [-12.0, True, False])
        self.assertEqual(m.saved, [-12.0, True, False])
    def test_apply_clamps_volume(self):
        m = Menu(); m.open(); m.staged = [-999.0, False, False]; m.apply()
        self.assertEqual(m.committed[0], -60.0)
        m.open(); m.staged = [30.0, False, False]; m.apply()
        self.assertEqual(m.committed[0], 0.0)
    def test_reset_stages_only(self):
        m = Menu(); m.committed = [-12.0, True, True]; m.open(); m.stage_defaults()
        self.assertEqual(m.staged, [0.0, False, False]); self.assertTrue(m.is_dirty())
        self.assertEqual(m.committed, [-12.0, True, True])
        m.apply(); self.assertEqual(m.committed, [0.0, False, False])
    def test_apply_closed_refused(self):
        m = Menu(); self.assertFalse(m.apply())
        self.assertEqual(m.committed, [0.0, False, False]); self.assertIsNone(m.saved)
    def test_load_validation(self):
        cur = [-12.0, True, False]
        self.assertEqual(load_cfg((-6, False, True), cur), [-6.0, False, True])
        self.assertEqual(load_cfg((-999.0, False, False), cur), [-60.0, False, False])
        for bad in [("loud", False, False), (float("nan"), False, False),
                    (float("inf"), False, False), (-6.0, "yes", False),
                    (-6.0, False, 1), (True, False, False)]:
            self.assertIsNone(load_cfg(bad, cur), bad)

if __name__ == "__main__": unittest.main()
