import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Main:
    """Mirror of main.gd pickup/collectible logic."""
    PICKUPS = {"coin1": ("coin", 10), "coin2": ("coin", 10),
               "gem1": ("gem", 50), "heart1": ("heart", 25)}
    KINDS = ("coin", "gem", "heart")
    def __init__(self, saved=(), pickups=None):
        self.pickups = dict(pickups or self.PICKUPS)
        self.score, self.health, self.deaths = 0, 100, 0
        self.collected, self.signals, self.saves = [], [], []
        self.all_collected = 0
        for pid in saved:
            self._apply(pid, announce=False)
    def remaining(self):
        return len(self.pickups) - len(self.collected)
    def _apply(self, pid, announce):
        kind, amount = self.pickups[pid]
        self.collected.append(pid)
        if kind == "heart":
            if announce:
                self.health = min(100, self.health + amount)
        else:
            self.score += amount
        if announce:
            self.saves.append(list(self.collected))
            self.signals.append(pid)
            if self.remaining() == 0:
                self.all_collected += 1
    def collect(self, pid):
        if pid not in self.pickups: return "ERR_INVALID_PARAMETER"
        if pid in self.collected: return "ERR_ALREADY_IN_USE"
        kind, amount = self.pickups[pid]
        if kind not in self.KINDS or amount <= 0:
            return "ERR_INVALID_DATA"
        if kind == "heart" and self.health >= 100:
            return "ERR_UNAVAILABLE"
        self._apply(pid, announce=True); return "OK"
    def take_damage(self, amt):
        if amt <= 0: return 0
        dealt = min(amt, self.health); self.health -= dealt
        if self.health == 0:
            self.deaths += 1; self.health = 100
        return dealt
    def reset(self):
        self.collected, self.score, self.health = [], 0, 100

def load_collected(value, known=Main.PICKUPS):
    """Mirror of load_collected; None = missing file."""
    if value is None: return []
    if not isinstance(value, list): return []
    ids = []
    for entry in value:
        if not isinstance(entry, str) or entry not in known \
                or entry in ids:
            return []
        ids.append(entry)
    return ids

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "main.gd", "main.tscn", "pickup.gd", "pickup.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_pickup.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main.tscn"', t)
        for code in (32, 72, 82):  # jump Space, hurt H, reset R
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_main_shape(self):
        m = (ROOT / "main.gd").read_text()
        for s in ["signal pickup_collected", "signal all_collected",
                  '"user://pickups.cfg"', "func collect_pickup",
                  "func take_damage", "func reset_pickups",
                  "func load_collected", "ERR_INVALID_PARAMETER",
                  "ERR_ALREADY_IN_USE", "ERR_UNAVAILABLE",
                  "ERR_INVALID_DATA", "ConfigFile.new()",
                  "touched.connect", "overlaps_body"]:
            self.assertIn(s, m)
        c = (ROOT / "pickup.gd").read_text()
        for s in ["signal touched", "body_entered.connect",
                  'is_in_group("player")', "func set_collected",
                  "@export var pickup_id", "@export var kind",
                  "@export var amount"]:
            self.assertIn(s, c)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_PICKUP_PASS", e)
        self.assertIn("SAMPLE_PICKUP_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="Player" type="CharacterBody2D"',
                  'groups=["player"]', 'pickup_id = "coin1"',
                  'pickup_id = "coin2"', 'pickup_id = "gem1"',
                  'pickup_id = "heart1"', 'kind = "heart"',
                  'name="Floor" type="StaticBody2D"']:
            self.assertIn(s, t)
        c = (ROOT / "pickup.tscn").read_text()
        for s in ['name="Pickup" type="Area2D"',
                  'name="Visual" type="Polygon2D"',
                  'type="CircleShape2D"']:
            self.assertIn(s, c)

class Mirror(unittest.TestCase):
    def test_fresh_start(self):
        m = Main()
        self.assertEqual((m.score, m.health, m.remaining()), (0, 100, 4))
    def test_coin_and_gem_score(self):
        m = Main()
        self.assertEqual(m.collect("coin1"), "OK")
        self.assertEqual(m.collect("gem1"), "OK")
        self.assertEqual((m.score, m.remaining()), (60, 2))
        self.assertEqual(m.saves, [["coin1"], ["coin1", "gem1"]])
    def test_unknown_and_recollect_refusals(self):
        m = Main(); m.collect("coin1")
        self.assertEqual(m.collect("nope"), "ERR_INVALID_PARAMETER")
        self.assertEqual(m.collect("coin1"), "ERR_ALREADY_IN_USE")
        self.assertEqual((m.score, m.collected), (10, ["coin1"]))
    def test_heart_refused_at_full_then_heals(self):
        m = Main()
        self.assertEqual(m.collect("heart1"), "ERR_UNAVAILABLE")
        self.assertEqual((m.health, m.collected), (100, []))
        self.assertEqual(m.take_damage(34), 34)
        self.assertEqual(m.collect("heart1"), "OK")
        self.assertEqual(m.health, 91)
    def test_heart_heal_clamped(self):
        m = Main(); m.take_damage(10)
        self.assertEqual(m.collect("heart1"), "OK")
        self.assertEqual(m.health, 100)  # 90 + 25 clamps, not 115
    def test_bad_kind_and_amount_refused(self):
        m = Main(pickups={"x": ("bomb", 10), "y": ("coin", 0),
                          "z": ("coin", -5)})
        for pid in ("x", "y", "z"):
            self.assertEqual(m.collect(pid), "ERR_INVALID_DATA", pid)
        self.assertEqual((m.score, m.collected), (0, []))
    def test_all_collected_once(self):
        m = Main(); m.take_damage(34)
        for pid in ("coin1", "coin2", "gem1", "heart1"):
            self.assertEqual(m.collect(pid), "OK", pid)
        self.assertEqual((m.score, m.remaining(), m.all_collected),
                         (70, 0, 1))
        self.assertEqual(m.collect("coin1"), "ERR_ALREADY_IN_USE")
        self.assertEqual(m.all_collected, 1)
    def test_saved_set_rederives_score_not_health(self):
        m = Main(saved=["coin1", "gem1", "heart1"])
        self.assertEqual((m.score, m.health, m.remaining()),
                         (60, 100, 1))
        self.assertEqual((m.saves, m.signals), ([], []))
    def test_reset_restores(self):
        m = Main(); m.take_damage(34)
        m.collect("coin1"); m.collect("heart1")
        m.reset()
        self.assertEqual((m.score, m.health, m.remaining()),
                         (0, 100, 4))
        self.assertEqual(m.collect("coin1"), "OK")
    def test_load_validation(self):
        self.assertEqual(load_collected(None), [])
        self.assertEqual(load_collected(["coin1", "gem1"]),
                         ["coin1", "gem1"])
        for bad in ("coin1", ["ghost"], ["coin1", "coin1"],
                    [7], [True], [["coin1"]], 7):
            self.assertEqual(load_collected(bad), [], bad)

if __name__ == "__main__":
    unittest.main()
