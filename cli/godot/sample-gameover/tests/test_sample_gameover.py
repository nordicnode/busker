import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Game:
    """Mirror of game.gd + game_over.gd death/best/retry logic."""
    def __init__(self, best=0, retry_exists=True):
        self.health, self.score, self.dead = 100, 0, False
        self.shown, self.final, self.best = False, 0, best
        self.new_best, self.paused = False, False
        self.retry_exists, self.signals = retry_exists, []
    def add_score(self, pts):
        if pts <= 0 or self.dead: return 0
        self.score += pts; return pts
    def take_damage(self, amt):
        if amt <= 0 or self.dead: return 0
        dealt = min(amt, self.health); self.health -= dealt
        if self.health == 0:
            self.dead = True; self.show(self.score)
        return dealt
    def show(self, score):
        if score < 0: return "ERR_INVALID_PARAMETER"
        if self.shown: return "ERR_ALREADY_IN_USE"
        self.shown, self.final = True, score
        self.new_best = score > self.best
        if self.new_best: self.best = score
        self.paused = True; return "OK"
    def retry(self):
        if not self.shown: return "ERR_UNAVAILABLE"
        if not self.retry_exists: return "ERR_FILE_NOT_FOUND"
        self.signals.append("retry"); self.paused = False; return "OK"

def load_best(value):
    """Mirror of load_best validation; None = missing file."""
    if value is None: return ("OK", 0)
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        return ("ERR_INVALID_DATA", 0)
    return ("OK", value)

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "game.gd",
            "game.tscn", "game_over.gd", "game_over.tscn", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_gameover.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://game.tscn"', t)
        self.assertIn('"physical_keycode":72', t)  # hurt = physical H
        self.assertNotIn("[autoload]", t)
    def test_overlay_shape(self):
        m = (ROOT / "game_over.gd").read_text()
        for s in ["signal retry_requested", "signal quit_requested",
                  '"res://game.tscn"', '"user://best_score.cfg"',
                  "func load_best", "func show_game_over", "func retry",
                  "func confirm_quit", "ERR_INVALID_PARAMETER",
                  "ERR_ALREADY_IN_USE", "ERR_INVALID_DATA",
                  "ERR_FILE_NOT_FOUND", "ERR_UNAVAILABLE",
                  "ResourceLoader.exists", "get_tree().paused = true",
                  "get_tree().paused = false", "grab_focus()",
                  "ConfigFile.new()"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_GAMEOVER_PASS", e)
        self.assertIn("SAMPLE_GAMEOVER_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "game_over.tscn").read_text()
        for s in ['name="GameOver" type="CanvasLayer"', "process_mode = 3",
                  'name="Dim" type="ColorRect"',
                  'name="Panel" type="PanelContainer"',
                  'name="Score" type="Label"', 'name="Best" type="Label"',
                  'name="Retry" type="Button"', 'name="Quit" type="Button"',
                  'text = "Game Over"']:
            self.assertIn(s, t)
        self.assertEqual(t.count("visible = false"), 1)
        g = (ROOT / "game.tscn").read_text()
        self.assertIn('instance=ExtResource("2")', g)
        self.assertIn('"res://game_over.tscn"', g)
    def test_game_stub_dies(self):
        g = (ROOT / "game.gd").read_text()
        for s in ["func take_damage", "func add_score", "show_game_over(score)",
                  'event.is_action_pressed("hurt")',
                  'event.is_action_pressed("ui_accept")']:
            self.assertIn(s, g)

class Mirror(unittest.TestCase):
    def test_death_shows_overlay_and_pauses(self):
        g = Game(); g.add_score(30)
        self.assertEqual(g.take_damage(34), 34)
        self.assertFalse(g.shown)
        self.assertEqual(g.take_damage(999), 66)  # clamped at 0 HP
        self.assertTrue(g.dead and g.shown and g.paused)
        self.assertEqual(g.final, 30)
    def test_death_is_final(self):
        g = Game(); g.add_score(30); g.take_damage(999)
        self.assertEqual(g.take_damage(10), 0)
        self.assertEqual(g.add_score(10), 0)
        self.assertEqual(g.show(999), "ERR_ALREADY_IN_USE")
        self.assertEqual((g.final, g.best), (30, 30))
    def test_refusals_change_nothing(self):
        g = Game()
        self.assertEqual(g.take_damage(0), 0)
        self.assertEqual(g.add_score(-5), 0)
        self.assertEqual(g.show(-1), "ERR_INVALID_PARAMETER")
        self.assertFalse(g.shown or g.paused)
        self.assertEqual(g.retry(), "ERR_UNAVAILABLE")
    def test_best_only_grows(self):
        g = Game(best=50); g.add_score(30); g.take_damage(999)
        self.assertFalse(g.new_best); self.assertEqual(g.best, 50)
        g2 = Game(best=50); g2.add_score(80); g2.take_damage(999)
        self.assertTrue(g2.new_best); self.assertEqual(g2.best, 80)
        g3 = Game(best=50); g3.add_score(50); g3.take_damage(999)
        self.assertFalse(g3.new_best)  # tying is not a new best
    def test_load_best_validation(self):
        self.assertEqual(load_best(None), ("OK", 0))
        self.assertEqual(load_best(30), ("OK", 30))
        self.assertEqual(load_best("lots"), ("ERR_INVALID_DATA", 0))
        self.assertEqual(load_best(-1), ("ERR_INVALID_DATA", 0))
        self.assertEqual(load_best(3.5), ("ERR_INVALID_DATA", 0))
    def test_retry_paths(self):
        g = Game(retry_exists=False); g.take_damage(999)
        self.assertEqual(g.retry(), "ERR_FILE_NOT_FOUND")
        self.assertTrue(g.shown and g.paused); self.assertEqual(g.signals, [])
        g.retry_exists = True
        self.assertEqual(g.retry(), "OK")
        self.assertFalse(g.paused); self.assertEqual(g.signals, ["retry"])

if __name__ == "__main__": unittest.main()
