import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, UNAVAILABLE, NOT_FOUND, INVALID_DATA = 0, 1, 2, 3, 4
EPS = 0.000001
DEFS = {
    "might":  dict(duration=10.0, max_stacks=3, mode="stack",
                   tick_interval=0.0, tick_amount=0, stat="attack",
                   power=5, tags=["buff"]),
    "regen":  dict(duration=6.0, max_stacks=1, mode="refresh",
                   tick_interval=1.0, tick_amount=4, stat="",
                   power=0, tags=["buff", "hot"]),
    "poison": dict(duration=4.0, max_stacks=5, mode="stack",
                   tick_interval=0.5, tick_amount=-3, stat="",
                   power=0, tags=["debuff", "poison"]),
    "shield": dict(duration=8.0, max_stacks=1, mode="strongest",
                   tick_interval=0.0, tick_amount=0, stat="defense",
                   power=8, tags=["buff"]),
    "weaken": dict(duration=6.0, max_stacks=1, mode="ignore",
                   tick_interval=0.0, tick_amount=0, stat="attack",
                   power=-4, tags=["debuff"]),
    "haste":  dict(duration=5.0, max_stacks=2, mode="stack",
                   tick_interval=0.0, tick_amount=0, stat="speed",
                   power=10, tags=["buff"]),
}

class Buffs:
    # Mirror of buffs.gd: same modes, order, tick/expiry rules.
    def __init__(self):
        self.active = {}; self.events = []
    def is_active(self, i): return i in self.active
    def stacks(self, i): return self.active[i]["stacks"] if i in self.active else 0
    def remaining(self, i):
        return self.active[i]["remaining"] if i in self.active else 0.0
    def active_ids(self): return sorted(self.active)
    def modifier(self, stat):
        return sum(e["power"] * e["stacks"] for i, e in self.active.items()
                   if DEFS[i]["stat"] == stat and stat != "")
    def apply(self, i, power=0):
        if i not in DEFS: return INVALID
        d = DEFS[i]; use = power if power > 0 else d["power"]
        if i not in self.active:
            self.active[i] = dict(stacks=1, remaining=d["duration"],
                                  tick_acc=0.0, power=use)
            self.events.append(("applied", i, 1)); return OK
        e = self.active[i]
        if d["mode"] == "ignore": return UNAVAILABLE
        if d["mode"] == "strongest":
            if use < e["power"]: return UNAVAILABLE
            e["power"] = use; e["remaining"] = d["duration"]
        elif d["mode"] == "stack":
            e["stacks"] = min(e["stacks"] + 1, d["max_stacks"])
            e["remaining"] = d["duration"]; e["power"] = use
        else:
            e["remaining"] = d["duration"]; e["power"] = use
        self.events.append(("applied", i, e["stacks"])); return OK
    def advance(self, delta):
        if delta <= 0: return 0
        total = 0
        for i in self.active_ids():
            if i not in self.active: continue
            d, e = DEFS[i], self.active[i]
            alive = min(delta, e["remaining"])
            e["remaining"] -= delta
            if d["tick_interval"] > 0:
                acc = e["tick_acc"] + alive
                while acc + EPS >= d["tick_interval"]:
                    acc -= d["tick_interval"]
                    amount = d["tick_amount"] * e["stacks"]
                    total += amount; self.events.append(("ticked", i, amount))
                e["tick_acc"] = max(acc, 0.0)
            if e["remaining"] <= EPS:
                del self.active[i]; self.events.append(("expired", i))
        return total
    def dispel_tag(self, tag):
        removed = 0
        for i in self.active_ids():
            if tag in DEFS[i]["tags"]:
                del self.active[i]; removed += 1
                self.events.append(("dispelled", i))
        return removed
    def clear(self): self.active.clear()
    def save_dict(self):
        return {"effects": {i: [e["stacks"], e["remaining"],
                                e["tick_acc"], e["power"]]
                            for i, e in self.active.items()}}
    def load_dict(self, data):
        if data is None: return NOT_FOUND
        if set(data) - {"effects"}: return INVALID_DATA
        new = {}
        for i, row in data.get("effects", {}).items():
            if i not in DEFS or not isinstance(row, list) or len(row) != 4:
                return INVALID_DATA
            stacks, remaining, acc, power = row
            if not isinstance(stacks, int) or isinstance(stacks, bool) \
                    or not isinstance(power, int) or isinstance(power, bool) \
                    or not isinstance(remaining, (int, float)) \
                    or isinstance(remaining, bool) \
                    or not isinstance(acc, (int, float)) \
                    or isinstance(acc, bool):
                return INVALID_DATA
            d = DEFS[i]
            if not (1 <= stacks <= d["max_stacks"]): return INVALID_DATA
            if not (0 < remaining <= d["duration"] + EPS): return INVALID_DATA
            if d["tick_interval"] > 0:
                if not (0 <= acc < d["tick_interval"]): return INVALID_DATA
            elif acc != 0: return INVALID_DATA
            if not (-99 <= power <= 99): return INVALID_DATA
            new[i] = dict(stacks=stacks, remaining=float(remaining),
                          tick_acc=float(acc), power=power)
        self.active = new; return OK

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts
                     and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "buffs.gd",
            "main.gd", "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_buffs.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd"})
    def test_inputmap_no_autoload(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":77', t)
        self.assertIn("apply_might=", t); self.assertNotIn("[autoload]", t)
    def test_shape(self):
        h = (ROOT / "buffs.gd").read_text()
        for s in ["signal applied", "signal ticked", "signal expired",
                  "signal dispelled", "func apply", "func advance",
                  "func dispel_tag", "func load_from", "ERR_INVALID_DATA"]:
            self.assertIn(s, h)
        self.assertIn("SAMPLE_BUFFS_PASS",
                      (ROOT / "tests/engine_test.gd").read_text())

class Mirror(unittest.TestCase):
    def test_unknown_and_empty_advance(self):
        b = Buffs()
        self.assertEqual(b.apply("nope"), INVALID)
        self.assertEqual(b.active_ids(), [])
        self.assertEqual((b.advance(1.0), b.advance(0), b.advance(-2)),
                         (0, 0, 0))
    def test_stack_cap_refreshes_duration(self):
        b = Buffs()
        for _ in range(3): b.apply("might")
        self.assertEqual((b.stacks("might"), b.modifier("attack")), (3, 15))
        b.advance(9.0); self.assertAlmostEqual(b.remaining("might"), 1.0)
        b.apply("might")
        self.assertEqual(b.stacks("might"), 3)
        self.assertAlmostEqual(b.remaining("might"), 10.0)
    def test_expiry_once(self):
        b = Buffs(); b.apply("might"); b.advance(10.0); b.advance(10.0)
        self.assertFalse(b.is_active("might"))
        self.assertEqual([e for e in b.events if e[0] == "expired"],
                         [("expired", "might")])
        self.assertEqual(b.modifier("attack"), 0)
    def test_refresh_preserves_accumulator(self):
        b = Buffs(); b.apply("regen")
        self.assertEqual(b.advance(0.4), 0)
        self.assertEqual(b.advance(0.4), 0)
        self.assertEqual(b.advance(0.4), 4)
        b.apply("regen")
        self.assertAlmostEqual(b.remaining("regen"), 6.0)
        self.assertEqual(b.advance(0.8), 4)
    def test_stacked_dot_exact(self):
        b = Buffs(); b.apply("poison"); b.apply("poison")
        self.assertEqual(b.advance(1.0), -12)
        self.assertEqual(b.advance(100.0), -36)  # no over-tick
        self.assertFalse(b.is_active("poison"))
    def test_dot_full_lifetime_total(self):
        b = Buffs(); b.apply("poison")
        self.assertEqual(b.advance(100.0), -24)  # 8 ticks x -3
    def test_ignore_refusal_unchanged(self):
        b = Buffs(); b.apply("might"); b.apply("weaken")
        self.assertEqual(b.modifier("attack"), 1)
        b.advance(2.0)
        self.assertEqual(b.apply("weaken"), UNAVAILABLE)
        self.assertAlmostEqual(b.remaining("weaken"), 4.0)
    def test_strongest(self):
        b = Buffs(); b.apply("shield", 12)
        self.assertEqual(b.apply("shield", 8), UNAVAILABLE)
        self.assertEqual(b.modifier("defense"), 12)
        b.advance(3.0); b.apply("shield", 12)
        self.assertAlmostEqual(b.remaining("shield"), 8.0)
        b.apply("shield", 20)
        self.assertEqual(b.modifier("defense"), 20)
    def test_modifier_aggregation(self):
        b = Buffs(); b.apply("might"); b.apply("might")
        b.apply("haste"); b.apply("haste"); b.apply("haste")
        b.apply("shield")
        self.assertEqual((b.modifier("attack"), b.modifier("speed"),
                          b.modifier("defense"), b.modifier("luck")),
                         (10, 20, 8, 0))
        self.assertEqual(b.stacks("haste"), 2)  # cap
    def test_dispel_by_tag(self):
        b = Buffs()
        for i in ("might", "poison", "weaken", "regen"): b.apply(i)
        self.assertEqual(b.dispel_tag("debuff"), 2)
        self.assertEqual(b.active_ids(), ["might", "regen"])
        self.assertEqual(b.dispel_tag("debuff"), 0)
        self.assertEqual(b.dispel_tag("buff"), 2)
        self.assertEqual(b.active_ids(), [])
    def test_sorted_processing_order(self):
        b = Buffs(); b.apply("regen"); b.apply("poison")
        b.advance(1.0)
        ticks = [e[1] for e in b.events if e[0] == "ticked"]
        self.assertEqual(ticks, ["poison", "poison", "regen"])
    def test_clear(self):
        b = Buffs(); b.apply("might"); b.clear()
        self.assertEqual((b.active_ids(), b.modifier("attack")), ([], 0))
    def test_save_load_roundtrip(self):
        b = Buffs(); b.apply("might"); b.apply("might"); b.apply("poison")
        b.advance(0.25)
        q = Buffs()
        self.assertEqual(q.load_dict(b.save_dict()), OK)
        self.assertEqual((q.stacks("might"), q.modifier("attack")), (2, 10))
        self.assertAlmostEqual(q.remaining("poison"), 3.75)
        self.assertEqual(q.load_dict(None), NOT_FOUND)
    def test_corrupt_loads_unchanged(self):
        b = Buffs(); b.apply("might"); b.apply("might")
        bad = [
            {"effects": {"might": [99, 5.0, 0.0, 5]}},
            {"effects": {"might": [0, 5.0, 0.0, 5]}},
            {"effects": {"might": [1, 0.0, 0.0, 5]}},
            {"effects": {"might": [1, 11.0, 0.0, 5]}},
            {"effects": {"might": [1, 5.0, 0.5, 5]}},   # acc, no tick
            {"effects": {"poison": [1, 2.0, 0.5, 0]}},  # acc == interval
            {"effects": {"might": [1, 5.0, 0.0, 100]}},
            {"effects": {"nope": [1, 5.0, 0.0, 5]}},
            {"effects": {"might": [1, 5.0, 0.0]}},
            {"effects": {"might": "x"}},
            {"other": {}},
        ]
        for data in bad:
            self.assertEqual(b.load_dict(data), INVALID_DATA, data)
            self.assertEqual(b.stacks("might"), 2)

if __name__ == "__main__": unittest.main()
