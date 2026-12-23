import copy, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, INVALID_DATA, INVALID_PARAMETER = 0, 2, 30, 31
ROOM_W, ROOM_H = 10, 7
DOOR = [(4, 6), (5, 6)]
START_GOLD, VARIETY_BONUS, MAX_BUY = 300, 5, 99
# item: width, height, price, comfort, category
ITEMS = {
    "rug": (3, 2, 30, 5, "decor"),
    "chair": (1, 1, 20, 4, "seating"),
    "table": (2, 1, 40, 6, "table"),
    "sofa": (3, 1, 120, 15, "seating"),
    "bed": (2, 3, 150, 18, "sleep"),
    "lamp": (1, 1, 35, 8, "light"),
    "plant": (1, 1, 25, 7, "decor"),
    "bookshelf": (2, 1, 80, 10, "storage"),
}
ORDER = ["rug", "chair", "table", "sofa", "bed",
         "lamp", "plant", "bookshelf"]
START_INV = {"rug": 1, "chair": 2, "table": 1,
             "sofa": 0, "bed": 0, "lamp": 1,
             "plant": 1, "bookshelf": 0}


def cells(item, x, y, rotated):
    w, h = ITEMS[item][0], ITEMS[item][1]
    if rotated:
        w, h = h, w
    return [(x + dx, y + dy)
            for dy in range(h) for dx in range(w)]


class Housing:
    """Python mirror of housing.gd; keep in sync."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.gold = START_GOLD
        self.inv = dict(START_INV)
        self.placements = []
        self.bought = self.sold = 0
        self.spent = self.earned = 0
        self.log = []

    def snapshot(self):
        return (self.gold, dict(self.inv),
                copy.deepcopy(self.placements),
                self.bought, self.sold, self.spent,
                self.earned, list(self.log))

    def fits(self, item, x, y, rotated, ignore=-1):
        if item not in ITEMS:
            return False
        for cell in cells(item, x, y, rotated):
            if not (0 <= cell[0] < ROOM_W
                    and 0 <= cell[1] < ROOM_H):
                return False
            if cell in DOOR:
                return False
            for i, p in enumerate(self.placements):
                if i != ignore and cell in cells(
                        p["item"], p["x"], p["y"],
                        p["rotated"]):
                    return False
        return True

    def buy(self, item, count=1):
        if item not in ITEMS or not 1 <= count <= MAX_BUY:
            return INVALID_PARAMETER
        cost = ITEMS[item][2] * count
        if cost > self.gold:
            return UNAVAILABLE
        self.gold -= cost
        self.inv[item] += count
        self.bought += count
        self.spent += cost
        self.log.append("bought:%s:%d" % (item, count))
        return OK

    def place(self, item, x, y, rotated=False):
        if item not in ITEMS:
            return INVALID_PARAMETER
        if self.inv[item] < 1 or not self.fits(
                item, x, y, rotated):
            return UNAVAILABLE
        self.inv[item] -= 1
        self.placements.append(
            {"item": item, "x": x, "y": y,
             "rotated": rotated})
        self.log.append("placed:%s:%d,%d:%s"
                        % (item, x, y, str(rotated).lower()))
        return OK

    def index_at(self, x, y):
        for i, p in enumerate(self.placements):
            if (x, y) in cells(p["item"], p["x"],
                               p["y"], p["rotated"]):
                return i
        return -1

    def remove_at(self, x, y):
        i = self.index_at(x, y)
        if i < 0:
            return ""
        p = self.placements.pop(i)
        self.inv[p["item"]] += 1
        self.log.append("removed:%s:%d,%d"
                        % (p["item"], p["x"], p["y"]))
        return p["item"]

    def move_at(self, x, y, nx, ny, rotated):
        i = self.index_at(x, y)
        if i < 0:
            return UNAVAILABLE
        p = self.placements[i]
        if not self.fits(p["item"], nx, ny, rotated, i):
            return UNAVAILABLE
        p["x"], p["y"], p["rotated"] = nx, ny, rotated
        self.log.append("moved:%s:%d,%d:%s"
                        % (p["item"], nx, ny,
                           str(rotated).lower()))
        return OK

    def sell(self, item, count=1):
        if item not in ITEMS or not 1 <= count <= MAX_BUY:
            return INVALID_PARAMETER
        if self.inv[item] < count:
            return UNAVAILABLE
        gained = ITEMS[item][2] // 2 * count
        self.inv[item] -= count
        self.gold += gained
        self.sold += count
        self.earned += gained
        self.log.append("sold:%s:%d:%d"
                        % (item, count, gained))
        return OK

    def comfort(self):
        total = sum(ITEMS[p["item"]][3]
                    for p in self.placements)
        cats = {ITEMS[p["item"]][4]
                for p in self.placements}
        return total + VARIETY_BONUS * len(cats)

    def rating(self):
        s = self.comfort()
        if s <= 0:
            return "bare"
        if s < 20:
            return "sparse"
        if s < 45:
            return "cozy"
        if s < 75:
            return "comfy"
        return "luxurious"

    def free_tiles(self):
        used = set()
        for p in self.placements:
            used.update(cells(p["item"], p["x"],
                              p["y"], p["rotated"]))
        return ROOM_W * ROOM_H - len(DOOR) - len(used)

    def validate(self, data):
        """Mirror of load_house whole-file checks."""
        if not isinstance(data, dict):
            return INVALID_DATA
        gold, inv = data.get("gold"), data.get("inventory")
        places = data.get("placements")
        if type(gold) is not int or gold < 0:
            return INVALID_DATA
        if not isinstance(inv, dict) \
                or set(inv) != set(ORDER) \
                or any(type(inv[k]) is not int
                       or inv[k] < 0 for k in ORDER):
            return INVALID_DATA
        for key in ("bought_total", "sold_total",
                    "spent_total", "earned_total"):
            if type(data.get(key)) is not int \
                    or data[key] < 0:
                return INVALID_DATA
        if not isinstance(places, list):
            return INVALID_DATA
        probe = Housing()
        probe.placements = []
        for e in places:
            if not isinstance(e, dict) or set(e) != {
                    "item", "x", "y", "rotated"}:
                return INVALID_DATA
            if e["item"] not in ITEMS \
                    or type(e["x"]) is not int \
                    or type(e["y"]) is not int \
                    or type(e["rotated"]) is not bool:
                return INVALID_DATA
            if not probe.fits(e["item"], e["x"],
                              e["y"], e["rotated"]):
                return INVALID_DATA
            probe.placements.append(dict(e))
        return OK

    def save_data(self):
        return {"gold": self.gold,
                "inventory": dict(self.inv),
                "placements": copy.deepcopy(
                    self.placements),
                "bought_total": self.bought,
                "sold_total": self.sold,
                "spent_total": self.spent,
                "earned_total": self.earned}


class TestStatic(unittest.TestCase):
    def read(self, rel):
        return (ROOT / rel).read_text()

    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "housing.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_housing.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertNotIn(b"uid" + b"://", data, rel)
            self.assertNotIn(b"." + b"env", data, rel)
            self.assertNotIn(b"sec" + b"ret",
                             data.lower(), rel)

    def test_project_inputmap_no_autoload(self):
        proj = self.read("project.godot")
        self.assertIn("config_version=5", proj)
        self.assertIn("place_furniture", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn('run/main_scene="res://main.tscn"',
                      proj)

    def test_source_shape_and_data(self):
        src = self.read("housing.gd")
        self.assertTrue(src.startswith("extends RefCounted"))
        for token in ("ROOM_W := 10", "ROOM_H := 7",
                      "START_GOLD := 300",
                      "SAMPLE_HOUSING_PASS"):
            if token.startswith("SAMPLE"):
                self.assertIn(token,
                              self.read("tests/engine_test.gd"))
            else:
                self.assertIn(token, src)
        for item in ORDER:
            w, h, price, comfort, cat = ITEMS[item]
            self.assertIn(
                '"%s": [%d, %d, %d, %d, "%s"]'
                % (item, w, h, price, comfort, cat), src)
        self.assertNotIn("randf", src)
        self.assertNotIn("RandomNumberGenerator", src)
        main = self.read("main.gd")
        self.assertIn('user://housing.cfg', main)
        self.assertIn("place_furniture", main)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        h = Housing()
        self.assertEqual(h.gold, 300)
        self.assertEqual(h.inv, START_INV)
        self.assertEqual(h.comfort(), 0)
        self.assertEqual(h.rating(), "bare")
        self.assertEqual(h.free_tiles(), 68)

    def test_decorate_comfort_rating(self):
        h = Housing()
        self.assertEqual(h.place("rug", 1, 2), OK)
        self.assertEqual(h.place("table", 5, 1), OK)
        self.assertEqual(h.place("chair", 5, 2), OK)
        self.assertEqual(h.place("chair", 6, 2), OK)
        self.assertEqual(h.place("lamp", 0, 0), OK)
        self.assertEqual(h.place("plant", 9, 0), OK)
        self.assertEqual(h.comfort(), 54)
        self.assertEqual(h.rating(), "comfy")
        self.assertEqual(h.free_tiles(), 68 - 12)

    def test_refusals_unchanged(self):
        h = Housing()
        h.place("rug", 1, 2)
        before = h.snapshot()
        self.assertEqual(h.buy("piano"),
                         INVALID_PARAMETER)
        self.assertEqual(h.buy("chair", 0),
                         INVALID_PARAMETER)
        self.assertEqual(h.buy("bed", 3), UNAVAILABLE)
        self.assertEqual(h.place("piano", 0, 0),
                         INVALID_PARAMETER)
        self.assertEqual(h.place("sofa", 0, 0),
                         UNAVAILABLE)
        self.assertEqual(h.place("table", 2, 2),
                         UNAVAILABLE)  # overlap rug
        self.assertEqual(h.place("table", 9, 0),
                         UNAVAILABLE)  # out of bounds
        self.assertEqual(h.place("chair", 4, 6),
                         UNAVAILABLE)  # door
        self.assertEqual(h.place("chair", -1, 0),
                         UNAVAILABLE)
        self.assertEqual(h.remove_at(0, 0), "")
        self.assertEqual(h.move_at(0, 0, 1, 1, False),
                         UNAVAILABLE)
        self.assertEqual(h.sell("sofa"), UNAVAILABLE)
        self.assertEqual(h.snapshot(), before)

    def test_rotation(self):
        h = Housing()
        h.buy("bookshelf")
        self.assertEqual(h.place("bookshelf", 9, 2),
                         UNAVAILABLE)  # 2 wide at x=9
        self.assertEqual(
            h.place("bookshelf", 9, 2, True), OK)
        self.assertEqual(h.index_at(9, 3), 0)
        self.assertEqual(h.free_tiles(), 66)

    def test_move_atomic(self):
        h = Housing()
        h.place("rug", 1, 2)
        h.place("table", 5, 1)
        before = h.snapshot()
        self.assertEqual(h.move_at(5, 1, 2, 2, False),
                         UNAVAILABLE)
        self.assertEqual(h.snapshot(), before)
        # Moving onto own cells is allowed.
        self.assertEqual(h.move_at(5, 1, 6, 1, False), OK)
        self.assertEqual(h.move_at(6, 1, 8, 0, True), OK)
        self.assertEqual(h.placements[1],
                         {"item": "table", "x": 8,
                          "y": 0, "rotated": True})

    def test_remove_returns_inventory(self):
        h = Housing()
        h.place("rug", 1, 2)
        self.assertEqual(h.inv["rug"], 0)
        self.assertEqual(h.remove_at(3, 3), "rug")
        self.assertEqual(h.inv["rug"], 1)
        self.assertEqual(h.comfort(), 0)
        self.assertEqual(h.log[-1], "removed:rug:1,2")

    def test_buy_sell_economy(self):
        h = Housing()
        self.assertEqual(h.buy("sofa"), OK)
        self.assertEqual(h.gold, 180)
        self.assertEqual(h.sell("sofa"), OK)
        self.assertEqual(h.gold, 240)  # half price
        self.assertEqual((h.bought, h.sold,
                          h.spent, h.earned),
                         (1, 1, 120, 60))
        self.assertEqual(h.buy("chair", 2), OK)
        self.assertEqual(h.inv["chair"], 4)

    def test_variety_bonus_and_luxury(self):
        h = Housing()
        h.gold = 1000
        for item in ("sofa", "bed", "bookshelf"):
            self.assertEqual(h.buy(item), OK)
        h.place("bed", 0, 0)
        h.place("sofa", 3, 0)
        h.place("bookshelf", 3, 1)
        h.place("rug", 3, 3)
        h.place("table", 7, 0)
        h.place("lamp", 9, 0)
        # 18+15+10+5+6+8=62 + 6 categories*5=92
        self.assertEqual(h.comfort(), 92)
        self.assertEqual(h.rating(), "luxurious")

    def test_rating_bands(self):
        h = Housing()
        h.place("chair", 0, 0)  # 4+5
        self.assertEqual(h.rating(), "sparse")
        h.place("lamp", 1, 0)  # +8, +5 category
        self.assertEqual(h.comfort(), 22)
        self.assertEqual(h.rating(), "cozy")

    def test_door_and_edges(self):
        h = Housing()
        self.assertEqual(h.place("chair", 3, 6), OK)
        self.assertEqual(h.place("chair", 4, 6),
                         UNAVAILABLE)
        self.assertEqual(h.place("chair", 5, 6),
                         UNAVAILABLE)
        self.assertEqual(h.place("chair", 6, 6), OK)
        self.assertEqual(h.place("table", 4, 5), OK)

    def test_reset(self):
        h = Housing()
        h.buy("sofa")
        h.place("rug", 0, 0)
        h.reset()
        self.assertEqual(h.snapshot(),
                         Housing().snapshot())

    def test_save_validation(self):
        h = Housing()
        h.place("rug", 1, 2)
        h.buy("lamp")
        good = h.save_data()
        self.assertEqual(h.validate(good), OK)
        variants = []
        for mutate in (
                lambda d: d.update(gold=-1),
                lambda d: d.update(gold=1.5),
                lambda d: d["inventory"].pop("rug"),
                lambda d: d["inventory"].update(chair=-1),
                lambda d: d.update(bought_total="1"),
                lambda d: d.update(placements={}),
                lambda d: d["placements"].append(
                    {"item": "table", "x": 2, "y": 2,
                     "rotated": False}),  # overlap
                lambda d: d["placements"].append(
                    {"item": "chair", "x": 4, "y": 6,
                     "rotated": False}),  # door
                lambda d: d["placements"].append(
                    {"item": "piano", "x": 0, "y": 0,
                     "rotated": False}),
                lambda d: d["placements"].append(
                    {"item": "chair", "x": 0, "y": 0,
                     "rotated": 1}),
                lambda d: d["placements"][0].update(
                    extra=1),
                lambda d: d["placements"][0].update(x=9),
        ):
            bad = copy.deepcopy(good)
            mutate(bad)
            variants.append(bad)
        for bad in variants:
            self.assertEqual(h.validate(bad),
                             INVALID_DATA, bad)


if __name__ == "__main__":
    unittest.main()
