import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, UNAVAILABLE, NOT_FOUND, INVALID_DATA = 0, 1, 2, 3, 4
ORDER = ["power", "cleave", "whirlwind", "spark", "fireball",
         "meteor", "dash", "shadowstep"]
# id: (branch, cost, max_rank, requires)
SKILLS = {
    "power": ("might", 1, 3, {}),
    "cleave": ("might", 2, 2, {"power": 1}),
    "whirlwind": ("might", 3, 1, {"cleave": 1}),
    "spark": ("magic", 1, 3, {}),
    "fireball": ("magic", 2, 2, {"spark": 2}),
    "meteor": ("magic", 3, 1, {"fireball": 1}),
    "dash": ("agility", 1, 2, {}),
    "shadowstep": ("agility", 2, 1, {"dash": 1}),
}

class Tree:
    def __init__(self, starting=6):
        self.total = max(starting, 0)
        self.ranks = {i: 0 for i in ORDER}
        self.events = []
    def rank(self, i): return self.ranks.get(i, 0)
    def spent(self):
        return sum(self.ranks[i] * SKILLS[i][1] for i in ORDER)
    def available(self): return self.total - self.spent()
    def blocker(self, i):
        if i not in SKILLS: return "unknown"
        if self.rank(i) >= SKILLS[i][2]: return "maxed"
        for req, need in SKILLS[i][3].items():
            if self.rank(req) < need: return "prerequisite"
        if self.available() < SKILLS[i][1]: return "points"
        return ""
    def unlockable(self): return [i for i in ORDER if not self.blocker(i)]
    def unlock(self, i):
        if i not in SKILLS: return INVALID
        if self.blocker(i): return UNAVAILABLE
        self.ranks[i] += 1
        self.events += [("unlocked", i, self.ranks[i]),
                        ("points", self.available())]
        return OK
    def refund(self, i):
        if i not in SKILLS: return INVALID
        if self.rank(i) <= 0: return UNAVAILABLE
        for other in ORDER:
            req = SKILLS[other][3]
            if self.rank(other) > 0 and i in req \
                    and self.rank(i) - 1 < req[i]:
                return UNAVAILABLE
        self.ranks[i] -= 1
        self.events += [("refunded", i, self.ranks[i]),
                        ("points", self.available())]
        return OK
    def respec(self):
        refunded = self.spent()
        if refunded == 0: return 0
        self.ranks = {i: 0 for i in ORDER}
        self.events += [("respec", refunded), ("points", self.available())]
        return refunded
    def grant(self, n):
        if n <= 0: return 0
        self.total += n
        self.events.append(("points", self.available()))
        return n
    def bonuses(self):
        r = self.rank
        return (r("power") * 2 + r("cleave") * 3 + r("whirlwind") * 8,
                r("spark") * 2 + r("fireball") * 4 + r("meteor") * 10,
                r("dash") * 5 + r("shadowstep") * 10)
    def load_dict(self, data):
        if data is None: return NOT_FOUND
        if set(data) - {"points", "ranks"}: return INVALID_DATA
        pts = data.get("points", {})
        if set(pts) - {"total"} or "total" not in pts \
                or not isinstance(pts["total"], int) \
                or isinstance(pts["total"], bool) or pts["total"] < 0:
            return INVALID_DATA
        new = {i: 0 for i in ORDER}
        for k, v in data.get("ranks", {}).items():
            if k not in SKILLS or not isinstance(v, int) \
                    or isinstance(v, bool) or v < 0 or v > SKILLS[k][2]:
                return INVALID_DATA
            new[k] = v
        spent = sum(new[i] * SKILLS[i][1] for i in ORDER)
        for i in ORDER:
            if new[i] > 0:
                for req, need in SKILLS[i][3].items():
                    if new[req] < need: return INVALID_DATA
        if spent > pts["total"]: return INVALID_DATA
        self.total, self.ranks = pts["total"], new
        return OK

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "skills.gd",
            "main.gd", "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_skills.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd"})
    def test_inputmap_no_autoload(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":71', t)
        self.assertIn("grant_point=", t)
        self.assertNotIn("[autoload]", t)
    def test_shape(self):
        h = (ROOT / "skills.gd").read_text()
        for s in ["signal skill_unlocked", "signal skill_refunded",
                  "signal respec_done", "func unlock_blocker",
                  "func refund_skill", "func respec", "func load_from",
                  "ERR_INVALID_DATA", "ERR_UNAVAILABLE"]:
            self.assertIn(s, h)
        for i in ORDER: self.assertIn('"%s"' % i, h)
        self.assertIn("SAMPLE_SKILLS_PASS",
                      (ROOT / "tests/engine_test.gd").read_text())
    def test_tree_invariants(self):
        for i, (branch, cost, max_rank, req) in SKILLS.items():
            self.assertGreater(cost, 0); self.assertGreater(max_rank, 0)
            for r, need in req.items():
                self.assertIn(r, SKILLS)
                self.assertLessEqual(need, SKILLS[r][2])
                self.assertEqual(SKILLS[r][0], branch)
        # Acyclic: every prerequisite chain terminates.
        for i in ORDER:
            seen, stack = set(), [i]
            while stack:
                cur = stack.pop()
                self.assertNotIn(cur, seen); seen.add(cur)
                stack += list(SKILLS[cur][3])

class Mirror(unittest.TestCase):
    def test_start_unlockable(self):
        t = Tree()
        self.assertEqual(t.unlockable(), ["power", "spark", "dash"])
        self.assertEqual(t.available(), 6)
        self.assertEqual(Tree(-5).total, 0)
    def test_prereq_and_rank_gate(self):
        t = Tree()
        self.assertEqual(t.blocker("fireball"), "prerequisite")
        self.assertEqual(t.unlock("fireball"), UNAVAILABLE)
        self.assertEqual(t.unlock("spark"), OK)
        self.assertEqual(t.blocker("fireball"), "prerequisite")  # needs 2
        self.assertEqual(t.unlock("spark"), OK)
        self.assertEqual(t.blocker("fireball"), "")
        self.assertEqual(t.unlock("fireball"), OK)
        self.assertEqual((t.spent(), t.available()), (4, 2))
    def test_unknown_and_maxed(self):
        t = Tree(99)
        self.assertEqual(t.unlock("luck"), INVALID)
        self.assertEqual(t.blocker("luck"), "unknown")
        for _ in range(3): self.assertEqual(t.unlock("power"), OK)
        self.assertEqual(t.blocker("power"), "maxed")
        self.assertEqual(t.unlock("power"), UNAVAILABLE)
        self.assertEqual(t.rank("power"), 3)
    def test_points_gate(self):
        t = Tree(1)
        self.assertEqual(t.unlock("power"), OK)
        self.assertEqual(t.blocker("spark"), "points")
        self.assertEqual(t.unlock("spark"), UNAVAILABLE)
        self.assertEqual(t.grant(0), 0); self.assertEqual(t.grant(-2), 0)
        self.assertEqual(t.grant(2), 2)
        self.assertEqual(t.unlock("spark"), OK)
    def test_refund_guard(self):
        t = Tree(99)
        t.unlock("power"); t.unlock("cleave")
        self.assertEqual(t.refund("power"), UNAVAILABLE)  # cleave needs it
        self.assertEqual(t.rank("power"), 1)
        self.assertEqual(t.refund("cleave"), OK)
        self.assertEqual(t.refund("power"), OK)
        self.assertEqual(t.refund("power"), UNAVAILABLE)  # rank 0
        self.assertEqual(t.refund("luck"), INVALID)
        # Rank above the requirement can refund down to it.
        t.unlock("spark"); t.unlock("spark"); t.unlock("spark")
        t.unlock("fireball")
        self.assertEqual(t.refund("spark"), OK)       # 3 -> 2, still meets
        self.assertEqual(t.refund("spark"), UNAVAILABLE)  # 2 -> 1 breaks
    def test_respec(self):
        t = Tree()
        self.assertEqual(t.respec(), 0); self.assertEqual(t.events, [])
        t.unlock("power"); t.unlock("cleave")
        self.assertEqual(t.respec(), 3)
        self.assertEqual(t.available(), 6)
        self.assertEqual(t.unlockable(), ["power", "spark", "dash"])
    def test_bonuses(self):
        t = Tree(99)
        for i in ["power", "power", "cleave", "whirlwind",
                  "spark", "spark", "fireball", "meteor",
                  "dash", "dash", "shadowstep"]:
            self.assertEqual(t.unlock(i), OK, i)
        self.assertEqual(t.bonuses(), (15, 18, 20))
    def test_signals_only_on_mutation(self):
        t = Tree()
        t.unlock("fireball"); t.unlock("luck"); t.grant(0); t.respec()
        self.assertEqual(t.events, [])
        t.unlock("power")
        self.assertEqual(t.events,
                         [("unlocked", "power", 1), ("points", 5)])
    def test_load_roundtrip_and_defaults(self):
        t = Tree()
        self.assertEqual(t.load_dict({"points": {"total": 10},
            "ranks": {"power": 1, "cleave": 1}}), OK)
        self.assertEqual((t.spent(), t.available()), (3, 7))
        self.assertEqual(t.load_dict(None), NOT_FOUND)
        self.assertEqual(t.load_dict({"points": {"total": 4}}), OK)
        self.assertEqual(t.rank("power"), 0)
    def test_corrupt_loads_unchanged(self):
        t = Tree(); t.unlock("power")
        bad = [
            {"points": {"total": -1}},
            {"points": {"total": "6"}},
            {"points": {}},
            {"points": {"total": 6, "extra": 1}},
            {"points": {"total": 6}, "ranks": {"luck": 1}},
            {"points": {"total": 6}, "ranks": {"power": 4}},
            {"points": {"total": 6}, "ranks": {"power": -1}},
            {"points": {"total": 1}, "ranks": {"power": 2}},   # overspent
            {"points": {"total": 9}, "ranks": {"cleave": 1}},  # no prereq
            {"points": {"total": 9}, "other": {}},
        ]
        for data in bad:
            self.assertEqual(t.load_dict(data), INVALID_DATA, data)
            self.assertEqual((t.total, t.rank("power")), (6, 1))

if __name__ == "__main__":
    unittest.main()
