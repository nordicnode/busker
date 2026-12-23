import copy, math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, INVALID_DATA, INVALID_PARAMETER = 0, 2, 30, 31
START_GOLD, ALLOWANCE, VET_COST, MAX_BUY = 60, 20, 30, 99
LEVEL_XP = [0, 20, 50, 100, 180]
# species: satiety, happiness, cleanliness, energy
# decay multipliers, favourite food, favourite toy
SPECIES = {
    "cat": (0.9, 1.0, 0.7, 1.1, "fish", "yarn"),
    "dog": (1.2, 1.2, 1.1, 1.0, "kibble", "ball"),
    "rabbit": (1.0, 0.8, 0.9, 0.8, "carrot",
               "tunnel"),
}
# food: price, satiety, happiness, cleanliness
FOODS = {
    "kibble": (5, 25.0, 2.0, 0.0),
    "fish": (8, 30.0, 4.0, 0.0),
    "carrot": (4, 20.0, 3.0, 0.0),
    "cake": (12, 15.0, 12.0, -5.0),
}
# toy: price, happiness
TOYS = {
    "ball": (15, 12.0),
    "yarn": (10, 10.0),
    "feather": (12, 14.0),
    "tunnel": (25, 8.0),
}
# trick: bond xp required, energy cost
TRICKS = {"sit": (0, 5.0), "spin": (20, 8.0),
          "jump": (50, 12.0)}
TRICK_ORDER = ["sit", "spin", "jump"]
START_INV = {"kibble": 2, "fish": 1, "carrot": 1,
             "cake": 0, "ball": 1, "yarn": 1,
             "feather": 0, "tunnel": 0}


def clamp(v):
    return max(0.0, min(100.0, v))


def valid_name(value):
    return isinstance(value, str) \
        and value.strip() == value \
        and 1 <= len(value) <= 16 \
        and "\n" not in value


class Pet:
    """Python mirror of pet.gd; keep in sync."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.species = "cat"
        self.name = "Mochi"
        self.satiety = 70.0
        self.happiness = 60.0
        self.cleanliness = 70.0
        self.energy = 80.0
        self.health = 100.0
        self.bond = 0
        self.gold = START_GOLD
        self.age = 0.0
        self.sleeping = self.sick = False
        self.fainted = False
        self.inv = dict(START_INV)
        self.trick_list = []
        self.fed = self.played = self.groomed = 0
        self.trained = self.vet_total = 0
        self.bought = self.spent = 0
        self.log = []

    def snapshot(self):
        return (self.species, self.name,
                self.satiety, self.happiness,
                self.cleanliness, self.energy,
                self.health, self.bond, self.gold,
                self.age, self.sleeping, self.sick,
                self.fainted, dict(self.inv),
                list(self.trick_list), self.fed,
                self.played, self.groomed,
                self.trained, self.vet_total,
                self.bought, self.spent,
                list(self.log))

    def day(self):
        return int(self.age / 24.0) + 1

    def level(self):
        result = 1
        for i, xp in enumerate(LEVEL_XP):
            if self.bond >= xp:
                result = i + 1
        return result

    def mood(self):
        if self.fainted:
            return "fainted"
        if self.sick:
            return "sick"
        if self.sleeping:
            return "sleepy"
        lowest = min(self.satiety, self.happiness,
                     self.cleanliness, self.energy)
        if lowest >= 70:
            return "delighted"
        if lowest >= 50:
            return "content"
        if lowest >= 30:
            return "grumpy"
        return "miserable"

    def _clamp(self):
        self.satiety = clamp(self.satiety)
        self.happiness = clamp(self.happiness)
        self.cleanliness = clamp(self.cleanliness)
        self.energy = clamp(self.energy)
        self.health = clamp(self.health)

    def _bond(self, amount):
        before = self.level()
        self.bond += amount
        if self.level() > before:
            self.log.append("level_up:%d"
                            % self.level())

    def _awake(self):
        return not self.sleeping and not self.fainted

    def adopt(self, species, name):
        if species not in SPECIES:
            return INVALID_PARAMETER
        if not valid_name(name.strip()):
            return INVALID_PARAMETER
        if self.age > 0 or self.fed or self.played \
                or self.groomed or self.trained \
                or self.bond:
            return UNAVAILABLE
        self.species = species
        self.name = name.strip()
        return OK

    def buy(self, item, count=1):
        price = FOODS.get(item, TOYS.get(item,
                                         (None,)))[0]
        if price is None or not 1 <= count <= MAX_BUY:
            return INVALID_PARAMETER
        if price * count > self.gold:
            return UNAVAILABLE
        self.gold -= price * count
        self.inv[item] += count
        self.bought += count
        self.spent += price * count
        self.log.append("bought:%s:%d" % (item, count))
        return OK

    def feed(self, food):
        if food not in FOODS:
            return INVALID_PARAMETER
        if not self._awake() or self.inv[food] < 1 \
                or self.satiety >= 95:
            return UNAVAILABLE
        fav = SPECIES[self.species][4] == food
        self.inv[food] -= 1
        self.satiety += FOODS[food][1]
        self.happiness += 10.0 if fav \
            else FOODS[food][2]
        self.cleanliness += FOODS[food][3]
        self.fed += 1
        self._clamp()
        self._bond(3 if fav else 2)
        self.log.append("fed:%s:%s"
                        % (food, str(fav).lower()))
        return OK

    def play(self, toy):
        if toy not in TOYS:
            return INVALID_PARAMETER
        if not self._awake() or self.inv[toy] < 1 \
                or self.energy < 10:
            return UNAVAILABLE
        fav = SPECIES[self.species][5] == toy
        self.happiness += TOYS[toy][1] \
            + (6.0 if fav else 0.0)
        self.energy -= 10
        self.satiety -= 5
        self.cleanliness -= 5
        self.played += 1
        self._clamp()
        self._bond(4 if fav else 3)
        self.log.append("played:%s:%s"
                        % (toy, str(fav).lower()))
        return OK

    def groom(self):
        if not self._awake() \
                or self.cleanliness >= 95:
            return UNAVAILABLE
        self.cleanliness += 30
        self.happiness += 3
        self.groomed += 1
        self._clamp()
        self._bond(2)
        self.log.append("groomed")
        return OK

    def stroke(self):
        if not self._awake():
            return UNAVAILABLE
        self.happiness += 2
        self._clamp()
        self._bond(1)
        self.log.append("stroked")
        return OK

    def train(self, trick):
        if trick not in TRICKS:
            return INVALID_PARAMETER
        index = TRICK_ORDER.index(trick)
        if not self._awake() \
                or trick in self.trick_list \
                or self.bond < TRICKS[trick][0] \
                or self.energy < TRICKS[trick][1]:
            return UNAVAILABLE
        if index > 0 and TRICK_ORDER[index - 1] \
                not in self.trick_list:
            return UNAVAILABLE
        self.energy -= TRICKS[trick][1]
        self.happiness += 8
        self.trick_list.append(trick)
        self.trained += 1
        self._clamp()
        self._bond(6)
        self.log.append("trained:%s" % trick)
        return OK

    def perform(self, trick):
        if trick not in TRICKS:
            return INVALID_PARAMETER
        cost = TRICKS[trick][1] / 2.0
        if not self._awake() \
                or trick not in self.trick_list \
                or self.energy < cost:
            return UNAVAILABLE
        self.energy -= cost
        self.happiness += 5
        self._clamp()
        self._bond(2)
        self.log.append("performed:%s" % trick)
        return OK

    def sleep(self):
        if self.sleeping or self.fainted:
            return UNAVAILABLE
        self.sleeping = True
        self.log.append("slept")
        return OK

    def wake(self):
        if not self.sleeping:
            return UNAVAILABLE
        self.sleeping = False
        self.log.append("woke")
        return OK

    def vet(self):
        if not self.sick and not self.fainted \
                and self.health >= 60:
            return UNAVAILABLE
        if self.gold < VET_COST:
            return UNAVAILABLE
        self.gold -= VET_COST
        self.health = max(self.health, 60.0)
        self.satiety = max(self.satiety, 40.0)
        self.happiness = max(self.happiness, 40.0)
        self.cleanliness = max(self.cleanliness,
                               40.0)
        self.energy = max(self.energy, 40.0)
        self.sick = self.fainted = False
        self.sleeping = False
        self.vet_total += 1
        self._clamp()
        self.log.append("vetted")
        return OK

    def advance(self, hours):
        if not math.isfinite(hours) or hours <= 0 \
                or hours > 24:
            return INVALID_PARAMETER
        data = SPECIES[self.species]
        remaining = hours
        while remaining > 0:
            step = min(1.0, remaining)
            remaining -= step
            day_before = self.day()
            self.age += step
            factor = 0.5 if self.sleeping else 1.0
            self.satiety -= 4 * data[0] * factor * step
            self.happiness -= 3 * data[1] \
                * factor * step
            self.cleanliness -= 2 * data[2] \
                * factor * step
            if self.sleeping:
                self.energy += 12 * step
            else:
                self.energy -= 3 * data[3] * step
            self._clamp()
            lowest = min(self.satiety, self.happiness,
                         self.cleanliness, self.energy)
            if lowest < 20:
                self.health -= 3 * step
            elif lowest > 60:
                self.health += 2 * step
            self._clamp()
            if self.day() > day_before:
                allowance = ALLOWANCE \
                    * (self.day() - day_before)
                self.gold += allowance
                self.log.append("day:%d:%d"
                                % (self.day(),
                                   allowance))
            if self.health <= 0 and not self.fainted:
                self.fainted = True
                self.sleeping = False
                self.sick = True
                self.log.append("fainted")
            elif self.health < 40 and not self.sick:
                self.sick = True
                self.log.append("sick")
            elif self.sick and not self.fainted \
                    and self.health >= 60:
                self.sick = False
                self.log.append("recovered")
        return OK

    def validate(self, data):
        """Mirror of load_pet whole-file checks."""
        if not isinstance(data, dict):
            return INVALID_DATA
        for key in ("satiety", "happiness",
                    "cleanliness", "energy",
                    "health"):
            v = data.get(key)
            if type(v) not in (int, float) \
                    or not math.isfinite(v) \
                    or not 0 <= v <= 100:
                return INVALID_DATA
        for key in ("fed_total", "played_total",
                    "groomed_total", "trained_total",
                    "vet_total", "bought_total",
                    "spent_total", "bond_xp", "gold"):
            if type(data.get(key)) is not int \
                    or data[key] < 0:
                return INVALID_DATA
        if data.get("species") not in SPECIES:
            return INVALID_DATA
        if not valid_name(data.get("name")):
            return INVALID_DATA
        age = data.get("age_hours")
        if type(age) not in (int, float) \
                or not math.isfinite(age) or age < 0:
            return INVALID_DATA
        for key in ("sleeping", "sick", "fainted"):
            if type(data.get(key)) is not bool:
                return INVALID_DATA
        health = float(data["health"])
        if data["fainted"] != (health <= 0):
            return INVALID_DATA
        if health < 40 and not data["sick"]:
            return INVALID_DATA
        if health >= 60 and data["sick"]:
            return INVALID_DATA
        if data["fainted"] and data["sleeping"]:
            return INVALID_DATA
        inv = data.get("inventory")
        if not isinstance(inv, dict) \
                or set(inv) != set(START_INV) \
                or any(type(inv[k]) is not int
                       or inv[k] < 0
                       for k in START_INV):
            return INVALID_DATA
        tricks = data.get("tricks")
        if not isinstance(tricks, list) \
                or len(tricks) > len(TRICK_ORDER):
            return INVALID_DATA
        for i, trick in enumerate(tricks):
            if trick != TRICK_ORDER[i] \
                    or data["bond_xp"] \
                    < TRICKS[trick][0]:
                return INVALID_DATA
        if data["trained_total"] != len(tricks):
            return INVALID_DATA
        return OK

    def save_data(self):
        return {"species": self.species,
                "name": self.name,
                "satiety": self.satiety,
                "happiness": self.happiness,
                "cleanliness": self.cleanliness,
                "energy": self.energy,
                "health": self.health,
                "bond_xp": self.bond,
                "gold": self.gold,
                "age_hours": self.age,
                "sleeping": self.sleeping,
                "sick": self.sick,
                "fainted": self.fainted,
                "inventory": dict(self.inv),
                "tricks": list(self.trick_list),
                "fed_total": self.fed,
                "played_total": self.played,
                "groomed_total": self.groomed,
                "trained_total": self.trained,
                "vet_total": self.vet_total,
                "bought_total": self.bought,
                "spent_total": self.spent}


class TestStatic(unittest.TestCase):
    def read(self, rel):
        return (ROOT / rel).read_text()

    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "pet.gd", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_pet.py"])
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
        self.assertIn("pet_pet", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn('run/main_scene="res://main.tscn"',
                      proj)

    def test_source_shape_and_data(self):
        src = self.read("pet.gd")
        self.assertTrue(src.startswith(
            "extends RefCounted"))
        for token in ("START_GOLD := 60",
                      "VET_COST := 30",
                      "LEVEL_XP := [0, 20, 50, 100, 180]"):
            self.assertIn(token, src)
        self.assertIn("SAMPLE_PET_PASS",
                      self.read("tests/engine_test.gd"))
        self.assertIn("SAMPLE_PET_FAIL",
                      self.read("tests/engine_test.gd"))
        for name, d in SPECIES.items():
            self.assertIn('"%s": [%s, %s, %s, %s,'
                          % (name, d[0], d[1], d[2],
                             d[3]), src)
            self.assertIn('"%s", "%s"]' % (d[4], d[5]),
                          src.replace("\n\t\t", " "))
        for name, d in FOODS.items():
            self.assertIn('"%s": [%d, %s, %s, %s]'
                          % (name, d[0], d[1], d[2],
                             d[3]), src)
        for name, d in TOYS.items():
            self.assertIn('"%s": [%d, %s]'
                          % (name, d[0], d[1]), src)
        self.assertNotIn("randf", src)
        self.assertNotIn("RandomNumberGenerator", src)
        main = self.read("main.gd")
        self.assertIn("user://pet.cfg", main)
        self.assertIn("pet_pet", main)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        p = Pet()
        self.assertEqual((p.species, p.name),
                         ("cat", "Mochi"))
        self.assertEqual(
            (p.satiety, p.happiness, p.cleanliness,
             p.energy, p.health),
            (70.0, 60.0, 70.0, 80.0, 100.0))
        self.assertEqual((p.gold, p.bond, p.level(),
                          p.day(), p.mood()),
                         (60, 0, 1, 1, "content"))
        self.assertEqual(p.inv, START_INV)

    def test_adopt_species_and_name(self):
        p = Pet()
        self.assertEqual(p.adopt("dog", "Rex"), OK)
        self.assertEqual(p.feed("kibble"), OK)
        # dog favourite: 70+25 satiety, 60+10 happy
        self.assertEqual((p.satiety, p.happiness),
                         (95.0, 70.0))
        self.assertEqual(p.adopt("cat", "Mochi"),
                         UNAVAILABLE)
        q = Pet()
        self.assertEqual(q.adopt("dragon", "Puff"),
                         INVALID_PARAMETER)
        self.assertEqual(q.adopt("cat", "  "),
                         INVALID_PARAMETER)
        self.assertEqual(q.adopt("cat", "x" * 17),
                         INVALID_PARAMETER)
        self.assertEqual(q.adopt("rabbit", " Clover "),
                         OK)
        self.assertEqual(q.name, "Clover")

    def test_feed_favourite_and_full(self):
        p = Pet()
        self.assertEqual(p.feed("fish"), OK)
        self.assertEqual((p.satiety, p.happiness,
                          p.bond, p.inv["fish"]),
                         (100.0, 70.0, 3, 0))
        before = p.snapshot()
        self.assertEqual(p.feed("kibble"), UNAVAILABLE)
        self.assertEqual(p.feed("pizza"),
                         INVALID_PARAMETER)
        self.assertEqual(p.feed("cake"), UNAVAILABLE)
        self.assertEqual(p.snapshot(), before)

    def test_play_groom_stroke(self):
        p = Pet()
        self.assertEqual(p.play("yarn"), OK)
        self.assertEqual((p.happiness, p.energy,
                          p.satiety, p.cleanliness,
                          p.bond),
                         (76.0, 70.0, 65.0, 65.0, 4))
        self.assertEqual(p.play("feather"),
                         UNAVAILABLE)
        self.assertEqual(p.groom(), OK)
        self.assertEqual((p.cleanliness, p.happiness,
                          p.bond), (95.0, 79.0, 6))
        self.assertEqual(p.groom(), UNAVAILABLE)
        self.assertEqual(p.stroke(), OK)
        self.assertEqual((p.happiness, p.bond),
                         (81.0, 7))

    def test_buy_economy(self):
        p = Pet()
        self.assertEqual(p.buy("cake"), OK)
        self.assertEqual(p.gold, 48)
        self.assertEqual(p.buy("tunnel"), OK)
        self.assertEqual(p.gold, 23)
        self.assertEqual(p.buy("ball", 2),
                         UNAVAILABLE)
        self.assertEqual(p.buy("pizza"),
                         INVALID_PARAMETER)
        self.assertEqual(p.buy("kibble", 0),
                         INVALID_PARAMETER)
        self.assertEqual(p.feed("cake"), OK)
        # cake: +15 satiety, +12 happy, -5 clean
        self.assertEqual((p.satiety, p.happiness,
                          p.cleanliness),
                         (85.0, 72.0, 65.0))

    def test_tricks_and_levels(self):
        p = Pet()
        self.assertEqual(p.train("spin"), UNAVAILABLE)
        self.assertEqual(p.train("sit"), OK)
        self.assertEqual((p.energy, p.happiness,
                          p.bond), (75.0, 68.0, 6))
        self.assertEqual(p.train("sit"), UNAVAILABLE)
        self.assertEqual(p.perform("spin"),
                         UNAVAILABLE)
        self.assertEqual(p.perform("sit"), OK)
        self.assertEqual((p.energy, p.happiness,
                          p.bond), (72.5, 73.0, 8))
        for _ in range(12):
            self.assertEqual(p.stroke(), OK)
        self.assertEqual((p.bond, p.level()), (20, 2))
        self.assertIn("level_up:2", p.log)
        self.assertEqual(p.train("spin"), OK)
        self.assertEqual(p.train("jump"), UNAVAILABLE)
        for _ in range(24):
            p.stroke()
        self.assertEqual(p.bond, 50)
        self.assertEqual(p.train("jump"), OK)
        self.assertEqual(p.trick_list,
                         ["sit", "spin", "jump"])

    def test_advance_decay_and_mood(self):
        p = Pet()
        self.assertEqual(p.advance(10), OK)
        self.assertAlmostEqual(p.satiety, 34.0)
        self.assertAlmostEqual(p.happiness, 30.0)
        self.assertAlmostEqual(p.cleanliness, 56.0)
        self.assertAlmostEqual(p.energy, 47.0)
        self.assertEqual(p.health, 100.0)
        self.assertEqual(p.mood(), "grumpy")

    def test_sleep_restores_energy(self):
        p = Pet()
        self.assertEqual(p.wake(), UNAVAILABLE)
        self.assertEqual(p.sleep(), OK)
        self.assertEqual(p.mood(), "sleepy")
        before = p.snapshot()
        self.assertEqual(p.feed("fish"), UNAVAILABLE)
        self.assertEqual(p.play("yarn"), UNAVAILABLE)
        self.assertEqual(p.groom(), UNAVAILABLE)
        self.assertEqual(p.stroke(), UNAVAILABLE)
        self.assertEqual(p.train("sit"), UNAVAILABLE)
        self.assertEqual(p.snapshot(), before)
        self.assertEqual(p.advance(8), OK)
        self.assertEqual(p.energy, 100.0)
        self.assertAlmostEqual(p.satiety, 55.6)
        self.assertAlmostEqual(p.happiness, 48.0)
        self.assertAlmostEqual(p.cleanliness, 64.4)
        self.assertEqual(p.wake(), OK)

    def test_neglect_sick_then_vet(self):
        p = Pet()
        self.assertEqual(p.advance(24), OK)
        self.assertEqual((p.day(), p.gold), (2, 80))
        self.assertIn("day:2:20", p.log)
        self.assertAlmostEqual(p.health, 67.0)
        self.assertFalse(p.sick)
        self.assertEqual(p.advance(12), OK)
        self.assertAlmostEqual(p.health, 31.0)
        self.assertTrue(p.sick)
        self.assertEqual(p.mood(), "sick")
        self.assertEqual(p.log.count("sick"), 1)
        self.assertEqual(p.vet(), OK)
        self.assertEqual((p.gold, p.health, p.sick),
                         (50, 60.0, False))
        self.assertGreaterEqual(p.satiety, 40.0)
        self.assertEqual(p.vet(), UNAVAILABLE)

    def test_faint_and_vet_revive(self):
        p = Pet()
        p.advance(24)
        p.advance(24)
        self.assertTrue(p.fainted)
        self.assertEqual(p.health, 0.0)
        self.assertEqual(p.mood(), "fainted")
        self.assertEqual(p.gold, 100)
        before = p.snapshot()
        self.assertEqual(p.feed("fish"), UNAVAILABLE)
        self.assertEqual(p.sleep(), UNAVAILABLE)
        self.assertEqual(p.snapshot(), before)
        self.assertEqual(p.vet(), OK)
        self.assertEqual((p.gold, p.health,
                          p.fainted, p.sick),
                         (70, 60.0, False, False))

    def test_recovery_without_vet(self):
        p = Pet()
        # Direct field setup, as in the engine draft.
        p.satiety = p.happiness = 80.0
        p.cleanliness = p.energy = 80.0
        p.health = 50.0
        p.sick = True
        self.assertEqual(p.advance(5), OK)
        self.assertAlmostEqual(p.health, 60.0)
        self.assertFalse(p.sick)
        self.assertIn("recovered", p.log)

    def test_refusals_unchanged(self):
        p = Pet()
        p.feed("fish")
        before = p.snapshot()
        self.assertEqual(p.advance(0),
                         INVALID_PARAMETER)
        self.assertEqual(p.advance(-1),
                         INVALID_PARAMETER)
        self.assertEqual(p.advance(25),
                         INVALID_PARAMETER)
        self.assertEqual(p.advance(float("nan")),
                         INVALID_PARAMETER)
        self.assertEqual(p.advance(float("inf")),
                         INVALID_PARAMETER)
        self.assertEqual(p.buy("kibble", 100),
                         INVALID_PARAMETER)
        self.assertEqual(p.train("backflip"),
                         INVALID_PARAMETER)
        self.assertEqual(p.snapshot(), before)

    def test_species_decay_differs(self):
        dog = Pet()
        dog.adopt("dog", "Rex")
        dog.advance(10)
        self.assertAlmostEqual(dog.satiety, 22.0)
        self.assertAlmostEqual(dog.happiness, 24.0)
        self.assertAlmostEqual(dog.cleanliness, 48.0)
        self.assertAlmostEqual(dog.energy, 50.0)
        rabbit = Pet()
        rabbit.adopt("rabbit", "Clover")
        rabbit.advance(10)
        self.assertAlmostEqual(rabbit.satiety, 30.0)
        self.assertAlmostEqual(rabbit.happiness, 36.0)

    def test_reset(self):
        p = Pet()
        p.adopt("dog", "Rex")
        p.feed("kibble")
        p.advance(5)
        p.reset()
        self.assertEqual(p.snapshot(),
                         Pet().snapshot())

    def test_save_validation(self):
        p = Pet()
        p.feed("fish")
        p.train("sit")
        good = p.save_data()
        self.assertEqual(p.validate(good), OK)
        variants = []
        for mutate in (
                lambda d: d.update(species="dragon"),
                lambda d: d.update(name=""),
                lambda d: d.update(name="x" * 17),
                lambda d: d.update(satiety=101.0),
                lambda d: d.update(health=-1.0),
                lambda d: d.update(bond_xp=-1),
                lambda d: d.update(gold=1.5),
                lambda d: d.update(age_hours=-1.0),
                lambda d: d.update(sleeping=1),
                lambda d: d.update(sick=True),
                lambda d: d.update(health=30.0),
                lambda d: d.update(fainted=True),
                lambda d: d["inventory"].pop("fish"),
                lambda d: d["inventory"].update(
                    kibble=-1),
                lambda d: d.update(
                    tricks=["spin"],
                    trained_total=1),
                lambda d: d.update(
                    tricks=["sit", "jump"],
                    trained_total=2),
                lambda d: d.update(trained_total=0),
                lambda d: d.update(fed_total="1"),
        ):
            bad = copy.deepcopy(good)
            mutate(bad)
            variants.append(bad)
        for bad in variants:
            self.assertEqual(p.validate(bad),
                             INVALID_DATA, bad)


if __name__ == "__main__":
    unittest.main()
