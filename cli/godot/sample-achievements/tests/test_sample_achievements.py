import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, NOT_FOUND = 0, 7
INVALID_DATA, INVALID_PARAMETER = 30, 31
STATS = ["coins", "jumps", "wins", "steps"]
ACHIEVEMENTS = [
    {"id": "first_coin", "stat": "coins", "target": 1,
     "points": 10, "hidden": False, "title": "First Coin",
     "description": "Collect your first coin."},
    {"id": "coin_collector", "stat": "coins", "target": 10,
     "points": 25, "hidden": False, "title": "Coin Collector",
     "description": "Collect 10 coins."},
    {"id": "coin_hoard", "stat": "coins", "target": 50,
     "points": 50, "hidden": False, "title": "Coin Hoard",
     "description": "Collect 50 coins."},
    {"id": "first_jump", "stat": "jumps", "target": 1,
     "points": 10, "hidden": False, "title": "First Jump",
     "description": "Jump for the first time."},
    {"id": "high_flyer", "stat": "jumps", "target": 25,
     "points": 25, "hidden": False, "title": "High Flyer",
     "description": "Jump 25 times."},
    {"id": "first_win", "stat": "wins", "target": 1,
     "points": 20, "hidden": False, "title": "First Win",
     "description": "Win for the first time."},
    {"id": "veteran", "stat": "wins", "target": 5,
     "points": 50, "hidden": True, "title": "Veteran",
     "description": "Win 5 times."},
    {"id": "explorer", "stat": "steps", "target": 100,
     "points": 25, "hidden": True, "title": "Explorer",
     "description": "Take 100 steps."},
]


class Achievements:
    def __init__(self):
        self.stats = {s: 0 for s in STATS}
        self.unlocked = []
        self.toasts = []
        self.log = []

    def definition(self, aid):
        for a in ACHIEVEMENTS:
            if a["id"] == aid:
                return dict(a)
        return {}

    def stat_value(self, stat):
        return self.stats.get(stat, -1)

    def is_unlocked(self, aid):
        return aid in self.unlocked

    def locked_ids(self):
        return [a["id"] for a in ACHIEVEMENTS
                if a["id"] not in self.unlocked]

    def points_earned(self):
        return sum(a["points"] for a in ACHIEVEMENTS
                   if a["id"] in self.unlocked)

    def points_total(self):
        return sum(a["points"] for a in ACHIEVEMENTS)

    def progress(self, aid):
        a = self.definition(aid)
        if not a:
            return {}
        value = self.stats[a["stat"]]
        return {"current": min(value, a["target"]),
                "target": a["target"],
                "fraction": min(max(value / a["target"], 0.0),
                                1.0)}

    def display_title(self, aid):
        a = self.definition(aid)
        if not a:
            return ""
        if a["hidden"] and not self.is_unlocked(aid):
            return "???"
        return a["title"]

    def display_description(self, aid):
        a = self.definition(aid)
        if not a:
            return ""
        if a["hidden"] and not self.is_unlocked(aid):
            return "Hidden achievement."
        return a["description"]

    def record(self, stat, amount=1):
        if stat not in self.stats or amount <= 0:
            return INVALID_PARAMETER
        self.stats[stat] += amount
        self.log.append(f"progress:{stat}:{self.stats[stat]}")
        newly = [a["id"] for a in ACHIEVEMENTS
                 if a["stat"] == stat
                 and a["id"] not in self.unlocked
                 and self.stats[stat] >= a["target"]]
        for aid in newly:
            self.unlocked.append(aid)
            self.toasts.append(aid)
            self.log.append(f"unlocked:{aid}")
        if newly and len(self.unlocked) == len(ACHIEVEMENTS):
            self.log.append("all_unlocked")
        return OK

    def pop_toast(self):
        return self.toasts.pop(0) if self.toasts else ""

    def reset(self):
        self.stats = {s: 0 for s in STATS}
        self.unlocked = []
        self.toasts = []

    def load_dict(self, data):
        allowed = {"unlocked"} | {f"stat_{s}" for s in STATS}
        if set(data) - allowed:
            return INVALID_DATA
        stats = {}
        for s in STATS:
            value = data.get(f"stat_{s}", 0)
            if not isinstance(value, int) \
                    or isinstance(value, bool) or value < 0:
                return INVALID_DATA
            stats[s] = value
        raw = data.get("unlocked", [])
        if not isinstance(raw, (list, tuple)):
            return INVALID_DATA
        unlocked = []
        for aid in raw:
            if not self.definition(aid) or aid in unlocked:
                return INVALID_DATA
            unlocked.append(aid)
        for a in ACHIEVEMENTS:
            met = stats[a["stat"]] >= a["target"]
            if met != (a["id"] in unlocked):
                return INVALID_DATA
        self.stats, self.unlocked = stats, unlocked
        self.toasts = []
        return OK


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(
            str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "achievements.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_achievements.py"])

    def test_no_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(b"\r\n", data, p)
                self.assertFalse(data.startswith(b"\xef\xbb\xbf"), p)
                self.assertNotIn(b"uid" + b"://", data, p)

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("show_achievements", text)
        self.assertIn('"physical_keycode":65', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)
        core = (ROOT / "achievements.gd").read_text()
        self.assertTrue(core.startswith("extends RefCounted"))

    def test_definitions_in_source(self):
        core = (ROOT / "achievements.gd").read_text()
        for a in ACHIEVEMENTS:
            for key in ("id", "stat", "title", "description"):
                self.assertIn(f'"{a[key]}"', core)
            self.assertIn(f'"target": {a["target"]}', core)
            self.assertIn(f'"points": {a["points"]}', core)
        for token in ("SAMPLE_ACHIEVEMENTS_PASS",
                      "SAMPLE_ACHIEVEMENTS_FAIL"):
            self.assertIn(
                token,
                (ROOT / "tests/engine_test.gd").read_text())

    def test_definition_invariants(self):
        ids = [a["id"] for a in ACHIEVEMENTS]
        self.assertEqual(len(ids), len(set(ids)))
        for a in ACHIEVEMENTS:
            self.assertIn(a["stat"], STATS)
            self.assertGreater(a["target"], 0)
            self.assertGreater(a["points"], 0)
        # Targets per stat strictly increase in list order,
        # so definition order is also unlock order.
        last = {}
        for a in ACHIEVEMENTS:
            self.assertGreater(a["target"],
                               last.get(a["stat"], 0))
            last[a["stat"]] = a["target"]


class MirrorTests(unittest.TestCase):
    def test_defaults(self):
        a = Achievements()
        self.assertEqual(a.unlocked, [])
        self.assertEqual(len(a.locked_ids()), 8)
        self.assertEqual(a.points_earned(), 0)
        self.assertEqual(a.points_total(), 215)
        self.assertEqual(a.stat_value("coins"), 0)
        self.assertEqual(a.stat_value("bogus"), -1)
        self.assertEqual(a.progress("bogus"), {})
        self.assertEqual(a.display_title("bogus"), "")
        self.assertEqual(a.pop_toast(), "")

    def test_record_refusals_unchanged(self):
        a = Achievements()
        a.record("coins", 3)
        before = (dict(a.stats), list(a.unlocked),
                  list(a.toasts), list(a.log))
        for stat, amount in [("bogus", 1), ("", 1),
                             ("coins", 0), ("coins", -5)]:
            self.assertEqual(a.record(stat, amount),
                             INVALID_PARAMETER)
        self.assertEqual(
            (a.stats, a.unlocked, a.toasts, a.log), before)

    def test_unlock_once_and_progress_clamp(self):
        a = Achievements()
        self.assertEqual(a.record("coins"), OK)
        self.assertTrue(a.is_unlocked("first_coin"))
        self.assertEqual(a.log, ["progress:coins:1",
                                 "unlocked:first_coin"])
        a.record("coins", 99)
        # first_coin does not re-fire; the rest unlock in
        # definition order; progress clamps at the target.
        self.assertEqual(
            [e for e in a.log if e.startswith("unlocked:")],
            ["unlocked:first_coin", "unlocked:coin_collector",
             "unlocked:coin_hoard"])
        self.assertEqual(a.progress("coin_hoard"),
                         {"current": 50, "target": 50,
                          "fraction": 1.0})
        self.assertEqual(a.points_earned(), 85)

    def test_multi_unlock_signal_order(self):
        a = Achievements()
        a.record("coins", 10)
        self.assertEqual(a.log, [
            "progress:coins:10", "unlocked:first_coin",
            "unlocked:coin_collector"])
        self.assertEqual(a.progress("coin_hoard")["current"],
                         10)
        self.assertAlmostEqual(
            a.progress("coin_hoard")["fraction"], 0.2)

    def test_hidden_masking(self):
        a = Achievements()
        self.assertEqual(a.display_title("veteran"), "???")
        self.assertEqual(a.display_description("veteran"),
                         "Hidden achievement.")
        self.assertEqual(a.display_title("first_win"),
                         "First Win")
        a.record("wins", 5)
        self.assertEqual(a.display_title("veteran"), "Veteran")
        self.assertEqual(a.display_description("explorer"),
                         "Hidden achievement.")

    def test_toast_queue_fifo(self):
        a = Achievements()
        a.record("coins", 10)
        a.record("jumps")
        self.assertEqual(
            [a.pop_toast() for _ in range(4)],
            ["first_coin", "coin_collector", "first_jump", ""])

    def test_all_unlocked_once(self):
        a = Achievements()
        a.record("coins", 50)
        a.record("jumps", 25)
        a.record("wins", 5)
        self.assertNotIn("all_unlocked", a.log)
        a.record("steps", 100)
        self.assertEqual(a.log.count("all_unlocked"), 1)
        self.assertEqual(a.locked_ids(), [])
        self.assertEqual(a.points_earned(), a.points_total())
        a.record("coins")
        self.assertEqual(a.log.count("all_unlocked"), 1)
        self.assertEqual(len(a.unlocked), 8)

    def test_reset(self):
        a = Achievements()
        a.record("coins", 10)
        a.reset()
        self.assertEqual(a.unlocked, [])
        self.assertEqual(a.toasts, [])
        self.assertEqual(a.stat_value("coins"), 0)
        self.assertEqual(a.display_title("veteran"), "???")
        # Unlocks can fire again after a reset.
        a.record("coins")
        self.assertIn("unlocked:first_coin", a.log)

    def test_load_roundtrip_and_defaults(self):
        a = Achievements()
        self.assertEqual(a.load_dict({}), OK)
        self.assertEqual(a.unlocked, [])
        self.assertEqual(a.load_dict({
            "stat_coins": 12, "stat_jumps": 1,
            "unlocked": ["first_coin", "coin_collector",
                         "first_jump"]}), OK)
        self.assertEqual(a.stat_value("coins"), 12)
        self.assertEqual(a.points_earned(), 45)
        # Loading never re-queues toasts.
        self.assertEqual(a.pop_toast(), "")
        self.assertEqual(a.load_dict({
            "stat_coins": 50, "stat_jumps": 25,
            "stat_wins": 5, "stat_steps": 100,
            "unlocked": [x["id"] for x in ACHIEVEMENTS]}), OK)
        self.assertEqual(a.locked_ids(), [])

    def test_corrupt_loads_unchanged(self):
        a = Achievements()
        a.record("coins", 3)
        before = (dict(a.stats), list(a.unlocked))
        corrupt = [
            {"unknown_key": 1},
            {"stat_coins": -1},
            {"stat_coins": "3"},
            {"stat_coins": True},
            {"unlocked": "first_coin"},
            {"unlocked": ["bogus"]},
            {"stat_coins": 1,
             "unlocked": ["first_coin", "first_coin"]},
            # Unlock the stats do not justify.
            {"stat_coins": 0, "unlocked": ["first_coin"]},
            # Target met but not unlocked.
            {"stat_coins": 10, "unlocked": ["first_coin"]},
            {"stat_wins": 5, "unlocked": ["first_win"]},
        ]
        for data in corrupt:
            self.assertEqual(a.load_dict(data), INVALID_DATA,
                             data)
            self.assertEqual((a.stats, a.unlocked), before,
                             data)


if __name__ == "__main__":
    unittest.main()
