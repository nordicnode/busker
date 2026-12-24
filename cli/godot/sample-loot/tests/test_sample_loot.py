import copy, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
PITY_LIMIT, MAX_ROLL_MANY = 50, 20
TIERS = ["common", "uncommon", "rare", "epic",
         "legendary"]


def entry(i, t, tier, w, lo=1, hi=1, uniq=True):
    return dict(id=i, title=t, tier=tier,
                weight=w, count_min=lo,
                count_max=hi, unique=uniq)


DEFAULT_TABLE = [
    entry("rusty_sword", "Rusty Sword",
          "common", 30),
    entry("wooden_shield", "Wooden Shield",
          "common", 30),
    entry("health_potion", "Health Potion",
          "common", 40, 1, 3, False),
    entry("iron_sword", "Iron Sword",
          "uncommon", 20),
    entry("chainmail", "Chainmail",
          "uncommon", 20),
    entry("mana_potion", "Mana Potion",
          "uncommon", 20, 1, 3, False),
    entry("flame_blade", "Flame Blade",
          "rare", 10),
    entry("frost_bow", "Frost Bow", "rare", 10),
    entry("dragon_armor", "Dragon Armor",
          "epic", 4),
    entry("storm_staff", "Storm Staff",
          "epic", 4),
    entry("excalibur", "Excalibur",
          "legendary", 1),
    entry("aegis", "Aegis", "legendary", 1),
]


def validate_entries(entries):
    if not entries:
        return INVALID_DATA
    seen, has_top = set(), False
    for e in entries:
        if not isinstance(e, dict) or set(e) != {
                "id", "title", "tier", "weight",
                "count_min", "count_max",
                "unique"}:
            return INVALID_DATA
        if not isinstance(e["id"], str) \
                or not e["id"] or e["id"] in seen:
            return INVALID_DATA
        seen.add(e["id"])
        if not isinstance(e["title"], str) \
                or not e["title"]:
            return INVALID_DATA
        if e["tier"] not in TIERS:
            return INVALID_DATA
        has_top = has_top \
            or e["tier"] == "legendary"
        if type(e["weight"]) is not int \
                or e["weight"] < 1:
            return INVALID_DATA
        if type(e["count_min"]) is not int \
                or type(e["count_max"]) is not int \
                or e["count_min"] < 1 \
                or e["count_max"] < e["count_min"] \
                or e["count_max"] > 99:
            return INVALID_DATA
        if type(e["unique"]) is not bool:
            return INVALID_DATA
    return OK if has_top else INVALID_DATA


class Loot:
    """Python mirror of loot.gd."""

    def __init__(self, seed=1):
        self.table = copy.deepcopy(DEFAULT_TABLE)
        self.rng_state = seed & 0xFFFFFFFF
        self.pity = 0
        self.total_rolls = 0
        self.owned = set()
        self.dup_protection = True
        self.log = []

    def total_weight(self):
        return sum(e["weight"] for e in self.table)

    def set_table(self, entries):
        if validate_entries(entries) != OK:
            return INVALID_DATA
        self.table = copy.deepcopy(entries)
        self.owned = {
            e["id"] for e in self.table
            if e["unique"]
            and e["id"] in self.owned}
        return OK

    def set_seed(self, seed):
        if seed < 0 or seed > 0xFFFFFFFF:
            return INVALID_PARAMETER
        self.rng_state = seed
        return OK

    def reset(self, seed=1):
        err = self.set_seed(seed)
        if err != OK:
            return err
        self.pity = self.total_rolls = 0
        self.owned = set()
        self.dup_protection = True
        return OK

    def mark_owned(self, item_id):
        for e in self.table:
            if e["id"] == item_id:
                if not e["unique"]:
                    return INVALID_PARAMETER
                self.owned.add(item_id)
                return OK
        return INVALID_PARAMETER

    def _next_int(self, bound):
        self.rng_state = (self.rng_state
                          * 1664525 + 1013904223) \
            & 0xFFFFFFFF
        return self.rng_state % bound

    def _pool(self, top_only):
        return [e for e in self.table
                if not (top_only
                        and e["tier"]
                        != "legendary")
                and not (self.dup_protection
                         and e["unique"]
                         and e["id"] in self.owned)]

    def roll(self):
        pool = self._pool(False)
        if not pool:
            return dict(ok=False,
                        error=UNAVAILABLE,
                        item_id="", title="",
                        tier="", count=0,
                        pity_triggered=False,
                        roll_number=self.total_rolls,
                        pity_counter=self.pity)
        triggered = False
        if self.pity + 1 >= PITY_LIMIT:
            top = self._pool(True)
            if top:
                pool, triggered = top, True
        pick = self._next_int(
            sum(e["weight"] for e in pool))
        chosen, acc = pool[-1], 0
        for e in pool:
            acc += e["weight"]
            if pick < acc:
                chosen = e
                break
        count = chosen["count_min"] \
            + self._next_int(
                chosen["count_max"]
                - chosen["count_min"] + 1)
        self.total_rolls += 1
        if chosen["tier"] == "legendary":
            self.pity = 0
        elif self.pity + 1 >= PITY_LIMIT:
            self.pity = PITY_LIMIT - 1
        else:
            self.pity += 1
        if chosen["unique"]:
            self.owned.add(chosen["id"])
        result = dict(
            ok=True, error=OK,
            item_id=chosen["id"],
            title=chosen["title"],
            tier=chosen["tier"], count=count,
            pity_triggered=triggered,
            roll_number=self.total_rolls,
            pity_counter=self.pity)
        self.log.append("rolled:" + chosen["id"])
        if triggered:
            self.log.append(
                "pity:" + chosen["id"])
        return result

    def roll_many(self, count):
        if count < 1 or count > MAX_ROLL_MANY:
            return []
        out = []
        for _ in range(count):
            result = self.roll()
            if not result["ok"]:
                break
            out.append(result)
        return out

    def save_data(self):
        return dict(pity=self.pity,
                    total_rolls=self.total_rolls,
                    rng_state=self.rng_state,
                    owned=sorted(self.owned),
                    dup_protection=
                    self.dup_protection)

    def load_data(self, data):
        if set(data) != {"pity", "total_rolls",
                         "rng_state", "owned",
                         "dup_protection"}:
            return INVALID_DATA
        if type(data["pity"]) is not int \
                or type(data["total_rolls"]) \
                    is not int \
                or type(data["rng_state"]) is not int \
                or not isinstance(data["owned"],
                                  list) \
                or type(data["dup_protection"]) \
                    is not bool:
            return INVALID_DATA
        if not 0 <= data["pity"] < PITY_LIMIT \
                or data["total_rolls"] < 0 \
                or not 0 <= data["rng_state"] \
                    <= 0xFFFFFFFF:
            return INVALID_DATA
        owned = set()
        for item_id in data["owned"]:
            if not isinstance(item_id, str) \
                    or item_id in owned \
                    or not any(
                        e["id"] == item_id
                        and e["unique"]
                        for e in self.table):
                return INVALID_DATA
            owned.add(item_id)
        self.pity = data["pity"]
        self.total_rolls = data["total_rolls"]
        self.rng_state = data["rng_state"]
        self.owned = owned
        self.dup_protection = \
            data["dup_protection"]
        return OK


class TestLoot(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file()
            and "__pycache__" not in p.parts
            and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "loot.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_loot.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertNotIn(b"uid" + b"://",
                             data, rel)
            for trap in (".env", "secret",
                         "ignored"):
                self.assertNotIn(trap, rel)

    def test_inputmap_no_autoload(self):
        project = (ROOT / "project.godot") \
            .read_text()
        self.assertIn("roll_loot", project)
        self.assertIn('"physical_keycode":32',
                      project)
        self.assertNotIn("[autoload]", project)
        self.assertIn("config_version=5", project)

    def test_source_shape_and_lcg(self):
        src = (ROOT / "loot.gd").read_text()
        self.assertIn("extends RefCounted", src)
        self.assertNotIn("randf", src)
        self.assertNotIn("randi", src)
        for token in ("1664525", "1013904223",
                      "0xFFFFFFFF",
                      "PITY_LIMIT := 50",
                      "validate_entries",
                      "ERR_INVALID_DATA"):
            self.assertIn(token, src)
        for e in DEFAULT_TABLE:
            self.assertIn('"%s"' % e["id"], src)
        engine = (ROOT / "tests/engine_test.gd") \
            .read_text()
        self.assertIn("SAMPLE_LOOT_PASS", engine)
        self.assertIn("SAMPLE_LOOT_FAIL", engine)

    def test_table_valid_weight(self):
        loot = Loot(42)
        self.assertEqual(
            validate_entries(loot.table), OK)
        self.assertEqual(loot.total_weight(), 190)

    def test_seeded_sequence_exact(self):
        loot = Loot(42)
        loot.dup_protection = False
        results = [loot.roll() for _ in range(12)]
        self.assertEqual(
            [r["item_id"] for r in results],
            ["chainmail", "rusty_sword",
             "dragon_armor", "wooden_shield",
             "health_potion", "wooden_shield",
             "mana_potion", "iron_sword",
             "wooden_shield", "rusty_sword",
             "mana_potion", "wooden_shield"])
        self.assertEqual(
            [r["count"] for r in results],
            [1, 1, 1, 1, 3, 1, 2, 1, 1, 1, 3, 1])
        self.assertEqual(loot.rng_state,
                         1112253922)
        self.assertEqual(loot.pity, 12)

    def test_seed_reproducible_and_reseed(self):
        a, b = Loot(7), Loot(7)
        a.dup_protection = b.dup_protection = False
        self.assertEqual(
            [a.roll()["item_id"]
             for _ in range(20)],
            [b.roll()["item_id"]
             for _ in range(20)])
        self.assertEqual(a.set_seed(-1),
                         INVALID_PARAMETER)
        self.assertEqual(a.set_seed(0x100000000),
                         INVALID_PARAMETER)

    def test_distribution_exact_1000(self):
        loot = Loot(42)
        loot.dup_protection = False
        tiers, triggers = {}, 0
        for _ in range(1000):
            r = loot.roll()
            tiers[r["tier"]] = \
                tiers.get(r["tier"], 0) + 1
            triggers += r["pity_triggered"]
        self.assertEqual(tiers, {
            "common": 536, "uncommon": 308,
            "rare": 98, "epic": 31,
            "legendary": 27})
        self.assertEqual(triggers, 16)
        self.assertEqual(loot.pity, 15)
        self.assertEqual(loot.rng_state,
                         3067210682)

    def test_pity_triggers_and_resets(self):
        loot = Loot(7)
        loot.pity = 49
        result = loot.roll()
        self.assertTrue(result["pity_triggered"])
        self.assertEqual(result["item_id"],
                         "excalibur")
        self.assertEqual(loot.pity, 0)
        self.assertIn("pity:excalibur", loot.log)

    def test_pity_natural_legendary_resets(self):
        loot = Loot(42)
        loot.dup_protection = False
        # Roll until a legendary; pity must reset
        # and never exceed the cap before it.
        for _ in range(200):
            before = loot.pity
            self.assertLess(before, PITY_LIMIT)
            result = loot.roll()
            if result["tier"] == "legendary":
                self.assertEqual(loot.pity, 0)
                break
        else:
            self.fail("no legendary in 200 rolls")

    def test_pity_blocked_by_owned_top(self):
        loot = Loot(7)
        loot.pity = 49
        loot.owned = {"excalibur", "aegis"}
        result = loot.roll()
        self.assertTrue(result["ok"])
        self.assertFalse(result["pity_triggered"])
        self.assertNotEqual(result["tier"],
                            "legendary")
        self.assertEqual(loot.pity, 49)

    def test_duplicate_protection(self):
        loot = Loot(42)
        self.assertTrue(loot.dup_protection)
        loot.mark_owned("chainmail")
        first = loot.roll()
        self.assertNotEqual(first["item_id"],
                            "chainmail")
        self.assertEqual(
            loot.mark_owned("health_potion"),
            INVALID_PARAMETER)
        self.assertEqual(loot.mark_owned("nope"),
                         INVALID_PARAMETER)
        # Consumables repeat freely.
        loot.dup_protection = True
        loot.owned = {e["id"] for e in loot.table
                      if e["unique"]}
        ids = {loot.roll()["item_id"]
               for _ in range(10)}
        self.assertTrue(ids <= {"health_potion",
                                "mana_potion"})

    def test_invalid_table_refused_whole(self):
        loot = Loot(42)
        before = copy.deepcopy(loot.table)
        bad_tables = [
            [],
            [entry("x", "X", "common", 0)],
            [entry("x", "X", "common", 5)],
            [entry("x", "X", "legendary", 5),
             entry("x", "Y", "common", 5)],
            [entry("x", "X", "mythic", 5),
             entry("y", "Y", "legendary", 5)],
            [entry("x", "X", "legendary", 5,
                   3, 2)],
            [dict(entry("x", "X", "legendary", 5),
                  extra=1)],
        ]
        for bad in bad_tables:
            self.assertEqual(loot.set_table(bad),
                             INVALID_DATA)
            self.assertEqual(loot.table, before)

    def test_empty_pool_refusal(self):
        loot = Loot(3)
        self.assertEqual(loot.set_table([
            entry("only", "Only", "legendary", 5,
                  2, 2)]), OK)
        first = loot.roll()
        self.assertTrue(first["ok"])
        self.assertEqual(first["count"], 2)
        rng = loot.rng_state
        second = loot.roll()
        self.assertFalse(second["ok"])
        self.assertEqual(second["error"],
                         UNAVAILABLE)
        self.assertEqual(loot.total_rolls, 1)
        self.assertEqual(loot.rng_state, rng)

    def test_roll_many(self):
        loot = Loot(42)
        loot.dup_protection = False
        self.assertEqual(loot.roll_many(0), [])
        self.assertEqual(loot.roll_many(21), [])
        results = loot.roll_many(5)
        self.assertEqual(len(results), 5)
        self.assertEqual(
            [r["roll_number"] for r in results],
            [1, 2, 3, 4, 5])

    def test_persistence_validation(self):
        loot = Loot(42)
        loot.roll()
        loot.roll()
        data = loot.save_data()
        fresh = Loot(9)
        self.assertEqual(fresh.load_data(data), OK)
        self.assertEqual(fresh.total_rolls, 2)
        self.assertEqual(fresh.rng_state,
                         loot.rng_state)
        self.assertEqual(fresh.owned, loot.owned)
        for bad in (dict(data, pity=50),
                    dict(data, pity=-1),
                    dict(data, owned=["nope"]),
                    dict(data,
                         owned=["health_potion"]),
                    dict(data, owned=["aegis",
                                      "aegis"]),
                    dict(data, dup_protection=1),
                    {k: v for k, v in data.items()
                     if k != "pity"}):
            self.assertEqual(fresh.load_data(bad),
                             INVALID_DATA)
            self.assertEqual(fresh.total_rolls, 2)

    def test_reset(self):
        loot = Loot(42)
        loot.roll_many(5)
        loot.dup_protection = False
        self.assertEqual(loot.reset(42), OK)
        self.assertEqual(
            (loot.pity, loot.total_rolls,
             loot.owned, loot.dup_protection),
            (0, 0, set(), True))
        self.assertEqual(loot.reset(-1),
                         INVALID_PARAMETER)


if __name__ == "__main__":
    unittest.main()
