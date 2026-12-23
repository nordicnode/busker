import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Menu:
    """Mirror of main_menu.gd panel/continue/start logic."""
    NONE, SETTINGS, QUIT = "none", "settings", "quit_confirm"
    def __init__(self, has_save=False, game_exists=True):
        self.panel = self.NONE
        self.has_save = has_save
        self.game_exists = game_exists
        self.signals = []
    @property
    def continue_enabled(self):
        return self.panel == self.NONE and self.has_save
    @property
    def menu_enabled(self):
        return self.panel == self.NONE
    def escape(self):
        self.panel = self.NONE if self.panel != self.NONE else self.QUIT
    def open_settings(self): self.panel = self.SETTINGS
    def open_quit(self): self.panel = self.QUIT
    def close(self): self.panel = self.NONE
    def start(self):
        if not self.game_exists: return "ERR_FILE_NOT_FOUND"
        self.signals.append("start"); return "OK"
    def continue_game(self):
        if not self.has_save: return "ERR_UNAVAILABLE"
        self.signals.append("continue"); return self.start()

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "game.gd",
            "game.tscn", "main_menu.gd", "main_menu.tscn", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_mainmenu.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main_menu.tscn"', t)
        self.assertIn('config/version="0.1.0-prototype"', t)
        self.assertNotIn("[autoload]", t); self.assertNotIn("[input]", t)
    def test_menu_shape(self):
        m = (ROOT / "main_menu.gd").read_text()
        for s in ["signal start_requested", "signal continue_requested",
                  "signal quit_requested", "enum MenuPanel",
                  '"res://game.tscn"', '"user://save.json"',
                  "func refresh_continue", "func start_game",
                  "func continue_game", "func open_settings",
                  "func open_quit_confirm", "func close_panel",
                  "func confirm_quit", "ERR_FILE_NOT_FOUND",
                  "ERR_UNAVAILABLE", "ResourceLoader.exists",
                  'event.is_action_pressed("ui_cancel")',
                  "key.keycode == KEY_ESCAPE",
                  "key.physical_keycode == KEY_ESCAPE",
                  "AudioServer.set_bus_volume_db(0",
                  "AudioServer.set_bus_mute(0", "grab_focus()"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_MAINMENU_PASS", e)
        self.assertIn("SAMPLE_MAINMENU_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main_menu.tscn").read_text()
        for s in ['name="Start" type="Button"', 'name="Continue" type="Button"',
                  'name="Settings" type="Button"', 'name="Quit" type="Button"',
                  'name="SettingsPanel" type="PanelContainer"',
                  'name="QuitPanel" type="PanelContainer"',
                  'name="VolumeSlider" type="HSlider"',
                  "min_value = -60.0", "max_value = 0.0",
                  'name="MuteCheck" type="CheckBox"',
                  'name="Yes" type="Button"', 'name="No" type="Button"',
                  'name="Version" type="Label"', "disabled = true"]:
            self.assertIn(s, t)
        self.assertEqual(t.count("visible = false"), 2)
    def test_game_stub_returns(self):
        g = (ROOT / "game.gd").read_text()
        self.assertIn('"res://main_menu.tscn"', g)
        self.assertIn("change_scene_to_file", g)

class Mirror(unittest.TestCase):
    def test_continue_gated_on_save(self):
        m = Menu(has_save=False)
        self.assertFalse(m.continue_enabled)
        self.assertEqual(m.continue_game(), "ERR_UNAVAILABLE")
        self.assertEqual(m.signals, [])
        m.has_save = True
        self.assertTrue(m.continue_enabled)
        self.assertEqual(m.continue_game(), "OK")
        self.assertEqual(m.signals, ["continue", "start"])
    def test_start_missing_scene_refused(self):
        m = Menu(game_exists=False)
        self.assertEqual(m.start(), "ERR_FILE_NOT_FOUND")
        self.assertEqual(m.signals, [])
    def test_escape_priority(self):
        m = Menu()
        m.escape(); self.assertEqual(m.panel, Menu.QUIT)
        m.escape(); self.assertEqual(m.panel, Menu.NONE)
        m.open_settings(); m.escape()
        self.assertEqual(m.panel, Menu.NONE)  # closes panel, no quit
    def test_one_panel_disables_menu(self):
        m = Menu(has_save=True)
        m.open_settings()
        self.assertFalse(m.menu_enabled); self.assertFalse(m.continue_enabled)
        m.open_quit()  # replaces, never stacks
        self.assertEqual(m.panel, Menu.QUIT)
        m.close()
        self.assertTrue(m.menu_enabled); self.assertTrue(m.continue_enabled)
    def test_quit_cancel_keeps_menu(self):
        m = Menu(); m.open_quit(); m.close()
        self.assertEqual(m.panel, Menu.NONE); self.assertEqual(m.signals, [])

if __name__ == "__main__": unittest.main()
