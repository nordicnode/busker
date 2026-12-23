import copy, math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
BURNERS = 2
PERFECT_WINDOW, BURN_AFTER = 3.0, 15.0
START_GOLD, START_SATIETY, MAX_SATIETY = 100, 50, 100
STATES = ["empty", "cooking", "ready", "burnt"]
# recipe: cook_seconds, sell_value, satiety, ingredients
RECIPES = {
    "bread": (10.0, 12, 20, {"flour": 2}),
    "salad": (5.0, 15, 15,
              {"tomato": 1, "carrot": 1}),
    "omelette": (8.0, 18, 25,
                 {"egg": 2, "milk": 1}),
    "grilled_fish": (15.0, 35, 40,
                     {"fish": 1, "herb": 1}),
    "stew": (25.0, 45, 55,
             {"carrot": 2, "potato": 2, "meat": 1}),
    "pie": (30.0, 60, 50,
            {"flour": 2, "pumpkin": 1, "egg": 1}),
}
ORDER = ["bread", "salad", "omelette",
         "grilled_fish", "stew", "pie"]
PRICES = {"flour": 3, "egg": 4, "milk": 5,
          "tomato": 4, "carrot": 3, "potato": 3,
          "meat": 12, "pumpkin": 10, "fish": 9,
          "herb": 2}
INGREDIENTS = ["flour", "egg", "milk", "tomato",
               "carrot", "potato", "meat",
               "pumpkin", "fish", "herb"]
START_PANTRY = {"flour": 6, "egg": 4, "milk": 2,
                "tomato": 2, "carrot": 4,
                "potato": 4, "meat": 1,
                "pumpkin": 1, "fish": 1, "herb": 2}
BURNT_KEY, BURNT_VALUE, BURNT_SATIETY = \
    "burnt_food", 1, 2


def dish_keys():
    keys = []
    for recipe in ORDER:
        keys += [recipe, recipe + ":perfect"]
    return keys + [BURNT_KEY]


def empty_burner():
    return {"state": "empty", "recipe": "",
            "elapsed": 0.0}


class Cooking:
    """Python mirror of cooking.gd; keep in sync."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.gold = START_GOLD
        self.satiety = START_SATIETY
        self.pantry = dict(START_PANTRY)
        self.dishes = {}
        self.burners = [empty_burner()
                        for _ in range(BURNERS)]
        self.cooked_total = 0
        self.perfect_total = 0
        self.burnt_total = 0
        self.eaten_total = 0
        self.total_earned = 0
        self.log = []

    def dish_count(self, key):
        return self.dishes.get(key, 0)

    def can_cook(self, recipe):
        if recipe not in RECIPES:
            return False
        return all(self.pantry[i] >= n for i, n
                   in RECIPES[recipe][3].items())

    def free_burner(self):
        for i, b in enumerate(self.burners):
            if b["state"] == "empty":
                return i
        return -1

    def start_cooking(self, recipe):
        if recipe not in RECIPES \
                or not self.can_cook(recipe):
            return -1
        burner = self.free_burner()
        if burner < 0:
            return -1
        for i, n in RECIPES[recipe][3].items():
            self.pantry[i] -= n
        self.burners[burner] = {
            "state": "cooking", "recipe": recipe,
            "elapsed": 0.0}
        self.log.append("started:%d:%s"
                        % (burner, recipe))
        return burner

    @staticmethod
    def ready_at(recipe):
        return RECIPES[recipe][0]

    @staticmethod
    def burn_at(recipe):
        return RECIPES[recipe][0] + BURN_AFTER

    def advance(self, delta):
        if not math.isfinite(delta) or delta < 0.0:
            return INVALID_PARAMETER
        remaining = delta
        while remaining > 0.0:
            next_in, found = remaining, False
            for b in self.burners:
                if b["state"] == "cooking":
                    next_in = min(next_in,
                        self.ready_at(b["recipe"])
                        - b["elapsed"])
                    found = True
                elif b["state"] == "ready":
                    next_in = min(next_in,
                        self.burn_at(b["recipe"])
                        - b["elapsed"])
                    found = True
            if not found:
                break
            for b in self.burners:
                if b["state"] in ("cooking", "ready"):
                    b["elapsed"] = min(
                        b["elapsed"] + next_in,
                        self.burn_at(b["recipe"]))
            remaining -= next_in
            for i, b in enumerate(self.burners):
                if b["state"] == "cooking" and \
                        b["elapsed"] >= \
                        self.ready_at(b["recipe"]):
                    b["state"] = "ready"
                    self.log.append("ready:%d:%s"
                                    % (i, b["recipe"]))
                elif b["state"] == "ready" and \
                        b["elapsed"] >= \
                        self.burn_at(b["recipe"]):
                    b["state"] = "burnt"
                    self.burnt_total += 1
                    self.log.append("burnt:%d:%s"
                                    % (i, b["recipe"]))
            if next_in <= 0.0:
                break
        return OK

    def collect(self, burner):
        if not 0 <= burner < BURNERS:
            return ""
        b = self.burners[burner]
        if b["state"] not in ("ready", "burnt"):
            return ""
        recipe, key, quality = b["recipe"], \
            b["recipe"], "normal"
        if b["state"] == "burnt":
            key, quality = BURNT_KEY, "burnt"
        elif b["elapsed"] <= self.ready_at(recipe) \
                + PERFECT_WINDOW:
            key = recipe + ":perfect"
            quality = "perfect"
            self.perfect_total += 1
        self.dishes[key] = self.dish_count(key) + 1
        self.cooked_total += 1
        self.burners[burner] = empty_burner()
        self.log.append("collected:%d:%s:%s"
                        % (burner, key, quality))
        return key

    def cancel(self, burner):
        if not 0 <= burner < BURNERS:
            return INVALID_PARAMETER
        if self.burners[burner]["state"] != "cooking":
            return UNAVAILABLE
        self.burners[burner] = empty_burner()
        return OK

    @staticmethod
    def dish_value(key):
        if key == BURNT_KEY:
            return BURNT_VALUE
        if key.endswith(":perfect"):
            recipe = key[:-len(":perfect")]
            return RECIPES[recipe][1] * 2 \
                if recipe in RECIPES else -1
        return RECIPES[key][1] if key in RECIPES \
            else -1

    @staticmethod
    def dish_satiety(key):
        if key == BURNT_KEY:
            return BURNT_SATIETY
        if key.endswith(":perfect"):
            recipe = key[:-len(":perfect")]
            return RECIPES[recipe][2] * 3 // 2 \
                if recipe in RECIPES else -1
        return RECIPES[key][2] if key in RECIPES \
            else -1

    def eat(self, key):
        if self.dish_value(key) < 0:
            return INVALID_PARAMETER
        if self.dish_count(key) <= 0 \
                or self.satiety >= MAX_SATIETY:
            return UNAVAILABLE
        self.dishes[key] -= 1
        self.satiety = min(MAX_SATIETY,
            self.satiety + self.dish_satiety(key))
        self.eaten_total += 1
        return OK

    def sell_dish(self, key):
        if self.dish_value(key) < 0:
            return INVALID_PARAMETER
        if self.dish_count(key) <= 0:
            return UNAVAILABLE
        self.dishes[key] -= 1
        self.gold += self.dish_value(key)
        self.total_earned += self.dish_value(key)
        return OK

    def sell_all(self):
        gained = sum(self.dish_count(k)
                     * self.dish_value(k)
                     for k in self.dishes)
        if gained <= 0:
            return -1
        self.dishes = {}
        self.gold += gained
        self.total_earned += gained
        return gained

    def buy_ingredient(self, ingredient, count=1):
        if ingredient not in PRICES \
                or not 1 <= count <= 99:
            return INVALID_PARAMETER
        cost = PRICES[ingredient] * count
        if self.gold < cost:
            return UNAVAILABLE
        self.gold -= cost
        self.pantry[ingredient] += count
        return OK

    def snapshot(self):
        return copy.deepcopy((
            self.gold, self.satiety, self.pantry,
            self.dishes, self.burners,
            self.cooked_total, self.perfect_total,
            self.burnt_total, self.eaten_total,
            self.total_earned, self.log))


def good_save():
    return {
        "kitchen": {"gold": 88, "satiety": 70,
                    "cooked_total": 3,
                    "perfect_total": 1,
                    "burnt_total": 1,
                    "eaten_total": 1,
                    "total_earned": 24},
        "pantry": dict(START_PANTRY),
        "dishes": {k: (1 if k == "bread" else 0)
                   for k in dish_keys()},
        "burners": {
            "states": ["ready", "empty"],
            "recipes": ["salad", ""],
            "elapsed": [6.0, 0.0]},
    }


def kitchen_valid(data):
    """Mirror of load_kitchen validation."""
    expected = {
        "kitchen": ["gold", "satiety",
                    "cooked_total", "perfect_total",
                    "burnt_total", "eaten_total",
                    "total_earned"],
        "pantry": INGREDIENTS,
        "dishes": dish_keys(),
        "burners": ["states", "recipes", "elapsed"],
    }
    if set(data) != set(expected):
        return False
    for section, keys in expected.items():
        if set(data[section]) != set(keys):
            return False
    numbers = data["kitchen"]
    for value in numbers.values():
        if not isinstance(value, int) \
                or isinstance(value, bool) \
                or value < 0:
            return False
    if numbers["satiety"] > MAX_SATIETY:
        return False
    if numbers["perfect_total"] \
            > numbers["cooked_total"]:
        return False
    for section in ("pantry", "dishes"):
        for value in data[section].values():
            if not isinstance(value, int) \
                    or isinstance(value, bool) \
                    or value < 0:
                return False
    states = data["burners"]["states"]
    recipes = data["burners"]["recipes"]
    elapsed = data["burners"]["elapsed"]
    if not all(isinstance(x, list)
               for x in (states, recipes, elapsed)):
        return False
    if not len(states) == len(recipes) \
            == len(elapsed) == BURNERS:
        return False
    for state, recipe, t in zip(states, recipes,
                                elapsed):
        if state not in STATES \
                or not isinstance(recipe, str) \
                or not isinstance(t, (int, float)) \
                or isinstance(t, bool) \
                or not math.isfinite(t) or t < 0.0:
            return False
        if state == "empty":
            if recipe != "" or t != 0.0:
                return False
        else:
            if recipe not in RECIPES:
                return False
            ready = RECIPES[recipe][0]
            burn = ready + BURN_AFTER
            if state == "cooking" and t >= ready:
                return False
            if state == "ready" and \
                    not ready <= t < burn:
                return False
            if state == "burnt" and t != burn:
                return False
    return True


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "cooking.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_cooking.py"])
        for rel in found:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(
                data.startswith(b"\xef\xbb\xbf"), rel)
            text = data.decode("utf-8")
            traps = ("uid" + "://", "." + "env",
                     "sec" + "ret", "TO" + "DO",
                     "FIX" + "ME")
            for trap in traps:
                self.assertNotIn(trap, text, rel + trap)

    def test_project_inputmap_no_autoload(self):
        proj = read("project.godot")
        self.assertIn("config_version=5", proj)
        self.assertIn("collect_dish={", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn(
            'run/main_scene="res://main.tscn"', proj)

    def test_source_shape_and_data(self):
        src = read("cooking.gd")
        self.assertIn("extends RefCounted", src)
        for token in ("signal cooking_started",
                      "signal dish_ready",
                      "signal dish_burnt",
                      "signal dish_collected",
                      "signal state_changed",
                      "BURNERS := 2",
                      "PERFECT_WINDOW := 3.0",
                      "BURN_AFTER := 15.0",
                      "START_GOLD := 100"):
            self.assertIn(token, src, token)
        for recipe, (secs, value, satiety,
                     _) in RECIPES.items():
            self.assertIn('"%s": [%s, %d, %d,'
                          % (recipe, secs, value,
                             satiety), src, recipe)
        for ingredient, price in PRICES.items():
            self.assertIn('"%s": %d'
                          % (ingredient, price), src,
                          ingredient)
        for token in ("RandomNumberGenerator",
                      "randi(", "shuffle("):
            self.assertNotIn(token, src, token)
        main = read("main.gd")
        self.assertIn("collect_dish", main)
        self.assertIn("user://cooking.cfg", main)

    def test_recipe_economics(self):
        # Every dish sells for more than its
        # ingredients cost, and every ingredient
        # is used by some recipe.
        used = set()
        for recipe in ORDER:
            _, value, satiety, ings = RECIPES[recipe]
            cost = sum(PRICES[i] * n
                       for i, n in ings.items())
            self.assertGreater(value, cost, recipe)
            self.assertGreater(satiety, 0, recipe)
            used |= set(ings)
        self.assertEqual(used, set(INGREDIENTS))
        # The starting pantry can cook every recipe
        # at least once.
        kitchen = Cooking()
        for recipe in ORDER:
            self.assertTrue(kitchen.can_cook(recipe),
                            recipe)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        k = Cooking()
        self.assertEqual((k.gold, k.satiety), (100, 50))
        self.assertEqual(k.pantry, START_PANTRY)
        self.assertEqual(k.free_burner(), 0)
        self.assertEqual(k.sell_all(), -1)

    def test_cook_ready_perfect_collect_eat(self):
        k = Cooking()
        self.assertEqual(k.start_cooking("salad"), 0)
        self.assertEqual(k.pantry["tomato"], 1)
        self.assertEqual(k.pantry["carrot"], 3)
        self.assertEqual(k.collect(0), "")
        self.assertEqual(k.advance(4.0), OK)
        self.assertEqual(k.burners[0]["state"],
                         "cooking")
        self.assertEqual(k.advance(1.0), OK)
        self.assertEqual(k.burners[0]["state"],
                         "ready")
        self.assertEqual(k.advance(3.0), OK)
        # Exactly at the perfect-window edge.
        self.assertEqual(k.collect(0), "salad:perfect")
        self.assertEqual(k.perfect_total, 1)
        self.assertEqual(k.dish_value("salad:perfect"),
                         30)
        self.assertEqual(k.eat("salad:perfect"), OK)
        self.assertEqual(k.satiety, 50 + 22)
        self.assertEqual(k.eaten_total, 1)
        self.assertEqual(k.log, [
            "started:0:salad", "ready:0:salad",
            "collected:0:salad:perfect:perfect"])

    def test_normal_then_burnt(self):
        k = Cooking()
        k.start_cooking("bread")
        k.advance(13.5)  # past perfect window
        self.assertEqual(k.collect(0), "bread")
        k.start_cooking("bread")
        k.advance(25.0)  # ready 10, burnt at 25
        self.assertEqual(k.burners[0]["state"],
                         "burnt")
        self.assertEqual(k.burners[0]["elapsed"], 25.0)
        self.assertEqual(k.burnt_total, 1)
        k.advance(100.0)  # burnt stops ageing
        self.assertEqual(k.burners[0]["elapsed"], 25.0)
        self.assertEqual(k.collect(0), "burnt_food")
        self.assertEqual(k.sell_all(), 12 + 1)
        self.assertEqual(k.gold, 113)
        self.assertEqual(k.total_earned, 13)

    def test_two_burners_event_order(self):
        k = Cooking()
        self.assertEqual(k.start_cooking("pie"), 0)
        self.assertEqual(k.start_cooking("salad"), 1)
        # Both burners busy: refused, nothing spent.
        before = k.snapshot()
        self.assertEqual(k.start_cooking("bread"), -1)
        self.assertEqual(k.snapshot(), before)
        # One big step: salad ready+burnt (5, 20)
        # before pie ready (30).
        k.advance(30.0)
        self.assertEqual(k.log[2:], [
            "ready:1:salad", "burnt:1:salad",
            "ready:0:pie"])
        self.assertEqual(k.collect(0), "pie:perfect")
        self.assertEqual(k.collect(1), "burnt_food")

    def test_refusals_unchanged(self):
        k = Cooking()
        k.pantry["flour"] = 1  # bread needs 2
        before = k.snapshot()
        self.assertEqual(k.start_cooking("bread"), -1)
        self.assertEqual(k.start_cooking("soup"), -1)
        self.assertEqual(k.collect(0), "")
        self.assertEqual(k.collect(2), "")
        self.assertEqual(k.collect(-1), "")
        self.assertEqual(k.cancel(0), UNAVAILABLE)
        self.assertEqual(k.cancel(9),
                         INVALID_PARAMETER)
        self.assertEqual(k.advance(-1.0),
                         INVALID_PARAMETER)
        self.assertEqual(k.advance(float("nan")),
                         INVALID_PARAMETER)
        self.assertEqual(k.eat("bread"), UNAVAILABLE)
        self.assertEqual(k.eat("soup"),
                         INVALID_PARAMETER)
        self.assertEqual(k.sell_dish("bread"),
                         UNAVAILABLE)
        self.assertEqual(k.buy_ingredient("rice"),
                         INVALID_PARAMETER)
        self.assertEqual(k.buy_ingredient("flour", 0),
                         INVALID_PARAMETER)
        self.assertEqual(k.buy_ingredient("meat", 99),
                         UNAVAILABLE)
        self.assertEqual(k.snapshot(), before)

    def test_cancel_loses_ingredients(self):
        k = Cooking()
        k.start_cooking("stew")
        self.assertEqual(k.pantry["meat"], 0)
        self.assertEqual(k.cancel(0), OK)
        self.assertEqual(k.pantry["meat"], 0)
        self.assertEqual(k.burners[0]["state"],
                         "empty")
        self.assertEqual(k.cooked_total, 0)
        # Ready dishes cannot be cancelled.
        k.start_cooking("salad")
        k.advance(5.0)
        self.assertEqual(k.cancel(0), UNAVAILABLE)
        self.assertEqual(k.collect(0),
                         "salad:perfect")

    def test_buy_cook_sell_economy(self):
        k = Cooking()
        self.assertEqual(
            k.buy_ingredient("pumpkin"), OK)
        self.assertEqual(k.gold, 90)
        for recipe in ("pie", "pie"):
            burner = k.start_cooking(recipe)
            self.assertGreaterEqual(burner, 0)
            k.advance(30.0)
            self.assertEqual(k.collect(burner),
                             "pie:perfect")
        self.assertEqual(k.sell_all(), 240)
        self.assertEqual(k.gold, 330)

    def test_satiety_cap_and_full_refusal(self):
        k = Cooking()
        k.dishes["stew"] = 2
        self.assertEqual(k.eat("stew"), OK)
        self.assertEqual(k.satiety, 100)  # capped
        before = k.snapshot()
        self.assertEqual(k.eat("stew"), UNAVAILABLE)
        self.assertEqual(k.snapshot(), before)

    def test_reset(self):
        k = Cooking()
        k.start_cooking("pie")
        k.advance(50.0)
        k.collect(0)
        k.reset()
        self.assertEqual(k.snapshot(),
                         Cooking().snapshot())

    def test_save_validation(self):
        self.assertTrue(kitchen_valid(good_save()))
        corrupt = []
        data = good_save()
        data["kitchen"]["satiety"] = 101
        corrupt.append(data)
        data = good_save()
        data["kitchen"]["gold"] = -1
        corrupt.append(data)
        data = good_save()
        data["kitchen"]["perfect_total"] = 4
        corrupt.append(data)
        data = good_save()
        del data["pantry"]["flour"]
        corrupt.append(data)
        data = good_save()
        data["pantry"]["rice"] = 1
        corrupt.append(data)
        data = good_save()
        data["dishes"]["soup"] = 1
        corrupt.append(data)
        data = good_save()
        data["burners"]["states"] = ["ready"]
        corrupt.append(data)
        data = good_save()
        data["burners"]["states"][0] = "lava"
        corrupt.append(data)
        data = good_save()
        # Ready before its cook time.
        data["burners"]["elapsed"][0] = 4.0
        corrupt.append(data)
        data = good_save()
        # Cooking at/past its cook time.
        data["burners"]["states"][0] = "cooking"
        data["burners"]["elapsed"][0] = 5.0
        corrupt.append(data)
        data = good_save()
        # Burnt not exactly at the burn time.
        data["burners"]["states"][0] = "burnt"
        data["burners"]["elapsed"][0] = 21.0
        corrupt.append(data)
        data = good_save()
        # Empty burner carrying a recipe.
        data["burners"]["recipes"][1] = "bread"
        corrupt.append(data)
        data = good_save()
        data["extra"] = {}
        corrupt.append(data)
        for i, bad in enumerate(corrupt):
            self.assertFalse(kitchen_valid(bad), i)


if __name__ == "__main__":
    unittest.main()
