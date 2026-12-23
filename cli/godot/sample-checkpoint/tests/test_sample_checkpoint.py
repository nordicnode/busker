import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Main:
    """Mirror of main.gd checkpoint/respawn logic."""
    SPAWNS = {"cp1": (400, 536), "cp2": (800, 536)}
    START = (100, 536)
    def __init__(self, saved=""):
        self.health, self.deaths, self.current = 100, 0, ""
        self.pos, self.velocity = self.START, (0, 0)
        self.active, self.signals, self.saves = set(), [], []
        if saved in self.SPAWNS:
            self._apply(saved, announce=False)
            self.pos = self.respawn_position()
    def respawn_position(self):
        return self.START if not self.current else self.SPAWNS[self.current]
    def _apply(self, cid, announce):
        self.current = cid
        self.active = {cid}
        if announce:
            self.saves.append(cid); self.signals.append(cid)
    def activate(self, cid):
        if cid not in self.SPAWNS: return "ERR_INVALID_PARAMETER"
        if cid == self.current: return "OK"
        self._apply(cid, announce=True); return "OK"
    def take_damage(self, amt):
        if amt <= 0: return 0
        dealt = min(amt, self.health); self.health -= dealt
        if self.health == 0:
            self.deaths += 1; self.respawn(manual=False)
        return dealt
    def fall(self):
        self.deaths += 1; self.respawn(manual=False)
    def respawn(self, manual):
        self.pos = self.respawn_position()
        self.velocity = (0, 0); self.health = 100

def load_id(value):
    """Mirror of load_checkpoint_id; None = missing file."""
    if value is None: return ""
    if not isinstance(value, str) or value not in Main.SPAWNS: return ""
    return value

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "checkpoint.gd", "checkpoint.tscn", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_checkpoint.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main.tscn"', t)
        for code in (32, 72, 82):  # jump Space, hurt H, respawn R
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_main_shape(self):
        m = (ROOT / "main.gd").read_text()
        for s in ["signal checkpoint_activated", "signal respawned",
                  '"user://checkpoint.cfg"', "func activate_checkpoint",
                  "func take_damage", "func respawn",
                  "func load_checkpoint_id", "ERR_INVALID_PARAMETER",
                  "KILL_Y", "ConfigFile.new()", "touched.connect"]:
            self.assertIn(s, m)
        c = (ROOT / "checkpoint.gd").read_text()
        for s in ["signal touched", "body_entered.connect",
                  'is_in_group("player")', "func set_active",
                  "func spawn_position", "@export var checkpoint_id"]:
            self.assertIn(s, c)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_CHECKPOINT_PASS", e)
        self.assertIn("SAMPLE_CHECKPOINT_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="Player" type="CharacterBody2D"',
                  'groups=["player"]', 'checkpoint_id = "cp1"',
                  'checkpoint_id = "cp2"',
                  'name="Floor" type="StaticBody2D"']:
            self.assertIn(s, t)
        c = (ROOT / "checkpoint.tscn").read_text()
        for s in ['name="Checkpoint" type="Area2D"',
                  'name="Spawn" type="Marker2D"',
                  'name="Flag" type="Polygon2D"']:
            self.assertIn(s, c)

class Mirror(unittest.TestCase):
    def test_fresh_start(self):
        m = Main()
        self.assertEqual((m.current, m.respawn_position()), ("", Main.START))
        self.assertEqual((m.health, m.deaths, m.active), (100, 0, set()))
    def test_activate_and_switch(self):
        m = Main()
        self.assertEqual(m.activate("cp1"), "OK")
        self.assertEqual((m.current, m.active), ("cp1", {"cp1"}))
        self.assertEqual(m.activate("cp2"), "OK")
        self.assertEqual((m.current, m.active), ("cp2", {"cp2"}))
        self.assertEqual(m.saves, ["cp1", "cp2"])
        self.assertEqual(m.signals, ["cp1", "cp2"])
    def test_unknown_and_reactivate_refusals(self):
        m = Main(); m.activate("cp1")
        self.assertEqual(m.activate("nope"), "ERR_INVALID_PARAMETER")
        self.assertEqual((m.current, m.saves), ("cp1", ["cp1"]))
        self.assertEqual(m.activate("cp1"), "OK")  # no-op, no re-save
        self.assertEqual((m.saves, m.signals), (["cp1"], ["cp1"]))
    def test_death_respawns_at_checkpoint(self):
        m = Main(); m.activate("cp2"); m.pos = (600, 536)
        self.assertEqual(m.take_damage(34), 34)
        self.assertEqual(m.health, 66)
        self.assertEqual(m.take_damage(1000), 66)  # clamped, lethal
        self.assertEqual((m.deaths, m.health), (1, 100))
        self.assertEqual(m.pos, Main.SPAWNS["cp2"])
        self.assertEqual(m.velocity, (0, 0))
    def test_death_before_checkpoint_respawns_at_start(self):
        m = Main(); m.pos = (500, 536); m.fall()
        self.assertEqual((m.deaths, m.pos), (1, Main.START))
    def test_manual_respawn_not_a_death(self):
        m = Main(); m.activate("cp1"); m.pos = (900, 536)
        m.health = 40; m.respawn(manual=True)
        self.assertEqual((m.deaths, m.health, m.pos),
                         (0, 100, Main.SPAWNS["cp1"]))
    def test_nonpositive_damage_refused(self):
        m = Main()
        self.assertEqual((m.take_damage(0), m.take_damage(-5)), (0, 0))
        self.assertEqual((m.health, m.deaths), (100, 0))
    def test_saved_id_resumes_silently(self):
        m = Main(saved="cp2")
        self.assertEqual((m.current, m.active, m.pos),
                         ("cp2", {"cp2"}, Main.SPAWNS["cp2"]))
        self.assertEqual((m.saves, m.signals), ([], []))
    def test_load_id_validation(self):
        self.assertEqual(load_id(None), "")
        self.assertEqual(load_id("cp1"), "cp1")
        for bad in ("ghost", "", 7, True, ["cp1"]):
            self.assertEqual(load_id(bad), "", bad)

if __name__ == "__main__":
    unittest.main()
