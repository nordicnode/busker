import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
MAX_LEVEL, POINTS = 20, 3
STATS = ["attack", "defense", "vitality"]
OK, INVALID, UNAVAILABLE, NOT_FOUND, INVALID_DATA = 0, 1, 2, 3, 4

def xp_for_level(l):
    l = max(1, min(l, MAX_LEVEL)); return 50 * l * (l - 1)

class Levelup:
    def __init__(self):
        self.total_xp = 0; self.spent = {s: 0 for s in STATS}; self.events = []
    def level(self):
        l = 1
        while l < MAX_LEVEL and self.total_xp >= xp_for_level(l + 1): l += 1
        return l
    def is_max(self): return self.level() >= MAX_LEVEL
    def into(self): return self.total_xp - xp_for_level(self.level())
    def to_next(self):
        return 0 if self.is_max() else xp_for_level(self.level() + 1) - self.total_xp
    def fraction(self):
        if self.is_max(): return 1.0
        span = xp_for_level(self.level() + 1) - xp_for_level(self.level())
        return self.into() / span
    def earned(self): return POINTS * (self.level() - 1)
    def unspent(self): return self.earned() - sum(self.spent.values())
    def max_health(self): return 100 + 10 * (self.level() - 1) + 5 * self.spent["vitality"]
    def attack(self): return 10 + 2 * (self.level() - 1) + self.spent["attack"]
    def defense(self): return 5 + (self.level() - 1) + self.spent["defense"]
    def gain_xp(self, amount):
        if amount <= 0: return 0
        applied = min(amount, xp_for_level(MAX_LEVEL) - self.total_xp)
        if applied <= 0: return 0
        before, before_pts = self.level(), self.unspent()
        self.total_xp += applied
        for gained in range(before + 1, self.level() + 1):
            self.events.append(("level_up", gained))
        self.events.append(("xp", self.total_xp, self.level()))
        if self.unspent() != before_pts:
            self.events.append(("points", self.unspent()))
        return applied
    def spend(self, stat):
        if stat not in STATS: return INVALID
        if self.unspent() <= 0: return UNAVAILABLE
        self.spent[stat] += 1; self.events.append(("points", self.unspent()))
        return OK
    def load_dict(self, data):
        # Mirror of load_from validation over a parsed dict.
        if data is None: return NOT_FOUND
        if set(data) - {"progress", "spent"}: return INVALID_DATA
        prog = data.get("progress", {})
        if "total_xp" not in prog or not isinstance(prog["total_xp"], int) \
                or isinstance(prog["total_xp"], bool):
            return INVALID_DATA
        new_xp = prog["total_xp"]
        if new_xp < 0 or new_xp > xp_for_level(MAX_LEVEL): return INVALID_DATA
        new_spent = {s: 0 for s in STATS}
        for k, v in data.get("spent", {}).items():
            if k not in STATS or not isinstance(v, int) \
                    or isinstance(v, bool) or v < 0:
                return INVALID_DATA
            new_spent[k] = v
        probe = 1
        while probe < MAX_LEVEL and new_xp >= xp_for_level(probe + 1): probe += 1
        if sum(new_spent.values()) > POINTS * (probe - 1): return INVALID_DATA
        self.total_xp, self.spent = new_xp, new_spent
        return OK

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "levelup.gd",
            "main.gd", "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_levelup.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_inputmap_no_autoload(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":88', t); self.assertIn("gain_xp=", t)
        self.assertNotIn("[autoload]", t)
    def test_shape(self):
        h = (ROOT / "levelup.gd").read_text()
        for s in ["signal level_up", "signal xp_changed", "signal points_changed",
                  "func gain_xp", "func spend_point", "func load_from",
                  "MAX_LEVEL := 20", "ERR_INVALID_DATA", "ERR_UNAVAILABLE"]:
            self.assertIn(s, h)
        self.assertIn("SAMPLE_LEVELUP_PASS",
                      (ROOT / "tests/engine_test.gd").read_text())

class Mirror(unittest.TestCase):
    def test_curve(self):
        self.assertEqual([xp_for_level(l) for l in (1, 2, 3, 4, 5, 20)],
                         [0, 100, 300, 600, 1000, 19000])
        p = Levelup(); self.assertEqual((p.level(), p.to_next()), (1, 100))
        p.gain_xp(99); self.assertEqual(p.level(), 1)
        p.gain_xp(1); self.assertEqual((p.level(), p.into(), p.to_next()), (2, 0, 200))
    def test_refusals_unchanged(self):
        p = Levelup()
        self.assertEqual(p.gain_xp(0), 0); self.assertEqual(p.gain_xp(-50), 0)
        self.assertEqual(p.spend("attack"), UNAVAILABLE)
        self.assertEqual(p.spend("luck"), INVALID)
        self.assertEqual((p.total_xp, p.events), (0, []))
    def test_fraction(self):
        p = Levelup(); p.gain_xp(60); self.assertAlmostEqual(p.fraction(), 0.6)
        p.gain_xp(140)  # 200 total: 100 into level 2, span 200
        self.assertAlmostEqual(p.fraction(), 0.5)
    def test_multi_level_and_points(self):
        p = Levelup(); p.gain_xp(1000)
        self.assertEqual(p.level(), 5)
        self.assertEqual([e[1] for e in p.events if e[0] == "level_up"],
                         [2, 3, 4, 5])
        self.assertEqual(p.unspent(), 12)
        self.assertEqual(p.spend("vitality"), OK)
        self.assertEqual((p.max_health(), p.attack(), p.defense()), (145, 18, 9))
        self.assertEqual(p.unspent(), 11)
    def test_spend_until_empty(self):
        p = Levelup(); p.gain_xp(100)
        for _ in range(3): self.assertEqual(p.spend("defense"), OK)
        self.assertEqual(p.spend("defense"), UNAVAILABLE)
        self.assertEqual(p.defense(), 9)
    def test_cap_discards_excess(self):
        p = Levelup()
        self.assertEqual(p.gain_xp(999999), 19000)
        self.assertTrue(p.is_max()); self.assertEqual(p.to_next(), 0)
        self.assertEqual(p.fraction(), 1.0)
        self.assertEqual(p.gain_xp(100), 0)
        self.assertEqual(p.unspent(), 57)
    def test_load_roundtrip_and_defaults(self):
        p = Levelup()
        self.assertEqual(p.load_dict({"progress": {"total_xp": 1000},
                                      "spent": {"attack": 1}}), OK)
        self.assertEqual((p.level(), p.attack(), p.unspent()), (5, 19, 11))
        self.assertEqual(p.load_dict(None), NOT_FOUND)
    def test_corrupt_loads_unchanged(self):
        p = Levelup(); p.gain_xp(1000); p.spend("attack")
        bad = [
            {"progress": {"total_xp": -1}},
            {"progress": {"total_xp": 19001}},
            {"progress": {"total_xp": "1000"}},
            {"progress": {}},
            {"progress": {"total_xp": 100}, "spent": {"attack": 99}},
            {"progress": {"total_xp": 1000}, "spent": {"luck": 1}},
            {"progress": {"total_xp": 1000}, "spent": {"attack": -1}},
            {"progress": {"total_xp": 1000}, "other": {}},
        ]
        for data in bad:
            self.assertEqual(p.load_dict(data), INVALID_DATA, data)
            self.assertEqual((p.total_xp, p.spent["attack"]), (1000, 1))

if __name__ == "__main__": unittest.main()
