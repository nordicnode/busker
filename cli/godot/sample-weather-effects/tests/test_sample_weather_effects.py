import copy, math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
CONDITION_ORDER = ["clear", "rain", "storm", "snow",
                   "blizzard", "fog", "heatwave"]
# wet, chill, heat, visibility, move, stamina,
# detection, fire, crop, slip, drift
CONDITIONS = {
    "clear": (-2.0, -1.5, -1.0, 1.0, 1.0, 1.0, 1.0,
              1.0, 1.0, 0.0, 0.0),
    "rain": (4.0, 0.8, -2.0, 0.7, 0.95, 1.1, 0.8,
             0.3, 1.5, 0.2, 5.0),
    "storm": (8.0, 1.5, -3.0, 0.45, 0.85, 1.3,
              0.55, 0.1, 1.2, 0.35, 30.0),
    "snow": (1.5, 2.5, -3.0, 0.6, 0.8, 1.4, 0.7,
             0.4, 0.2, 0.6, 10.0),
    "blizzard": (3.0, 5.0, -4.0, 0.25, 0.6, 1.8,
                 0.4, 0.05, 0.0, 0.8, 45.0),
    "fog": (0.5, 0.3, -0.5, 0.3, 0.95, 1.0, 0.5,
            0.8, 0.9, 0.05, 0.0),
    "heatwave": (-4.0, -3.0, 3.5, 0.95, 0.9, 1.5,
                 1.0, 1.8, 0.6, 0.0, 0.0),
}
FIELDS = ["wet", "chill", "heat", "visibility",
          "move", "stamina", "detection", "fire",
          "crop", "slip", "drift"]
GEAR_ORDER = ["umbrella", "coat", "boots", "sunhat",
              "scarf"]
# price, wet, chill, heat, slip resistance
GEAR = {
    "umbrella": (40, 0.8, 0.0, 0.0, 0.0),
    "coat": (80, 0.3, 0.7, 0.0, 0.0),
    "boots": (50, 0.0, 0.0, 0.0, 0.8),
    "sunhat": (35, 0.0, 0.0, 0.6, 0.0),
    "scarf": (25, 0.0, 0.4, 0.0, 0.0),
}
RESIST = {"wet": 1, "chill": 2, "heat": 3, "slip": 4}
START_GOLD, MAX_ADVANCE, DANGER = 120, 240.0, 85.0


def clamp(v):
    return max(0.0, min(100.0, v))


def stage_for(meter, value):
    if meter == "wetness":
        return ("dry" if value < 10 else
                "damp" if value < 50 else
                "wet" if value < DANGER else "soaked")
    if meter == "chill":
        return ("comfortable" if value < 30 else
                "chilly" if value < 60 else
                "freezing" if value < DANGER
                else "hypothermic")
    return ("comfortable" if value < 30 else
            "warm" if value < 60 else
            "overheated" if value < DANGER
            else "heatstroke")


class Effects:
    """Python mirror of weather_effects.gd."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.condition = "clear"
        self.intensity = 1.0
        self.sheltered = False
        self.wetness = self.chill = self.heat = 0.0
        self.health = 100.0
        self.gold = START_GOLD
        self.owned, self.equipped = [], []
        self.minutes = {c: 0.0
                        for c in CONDITION_ORDER}
        self.worst_chill = self.worst_heat = 0.0
        self.hypothermia = self.heatstroke = 0
        self.log = []

    def snapshot(self):
        return (self.condition, self.intensity,
                self.sheltered, self.wetness,
                self.chill, self.heat, self.health,
                self.gold, list(self.owned),
                list(self.equipped),
                dict(self.minutes), self.worst_chill,
                self.worst_heat, self.hypothermia,
                self.heatstroke, list(self.log))

    def _data(self, key):
        return CONDITIONS[self.condition][
            FIELDS.index(key)]

    def _factor(self, key):
        return 1.0 + (self._data(key) - 1.0) \
            * self.intensity

    def _remaining(self, key):
        result = 1.0
        for item in self.equipped:
            result *= 1.0 - GEAR[item][RESIST[key]]
        return result

    def slip(self):
        return self._data("slip") * self.intensity \
            * self._remaining("slip")

    def collapsed(self):
        return self.health <= 0.0

    def movement_factor(self):
        if self.collapsed():
            return 0.0
        result = self._factor("move") \
            * (1.0 - self.slip() * 0.5)
        if self.chill >= DANGER \
                or self.heat >= DANGER:
            result *= 0.6
        elif self.chill >= 60 or self.heat >= 60:
            result *= 0.8
        return result

    def visibility_radius(self, base):
        if not math.isfinite(base) or base <= 0:
            return -1.0
        return base * self._factor("visibility")

    def stamina_factor(self):
        return self._factor("stamina") * (
            1.0 + (self.chill + self.heat) / 200.0)

    def set_condition(self, name, intensity=1.0):
        if name not in CONDITIONS \
                or not math.isfinite(intensity) \
                or not 0.0 <= intensity <= 1.0:
            return INVALID_PARAMETER
        old = self.condition
        self.condition, self.intensity = \
            name, intensity
        if old != name:
            self.log.append(("condition", old, name))
        return OK

    def set_intensity(self, intensity):
        if not math.isfinite(intensity) \
                or not 0.0 <= intensity <= 1.0:
            return INVALID_PARAMETER
        self.intensity = intensity
        return OK

    def set_sheltered(self, value):
        self.sheltered = value
        return OK

    def buy(self, item):
        if item not in GEAR:
            return INVALID_PARAMETER
        if item in self.owned \
                or self.gold < GEAR[item][0]:
            return UNAVAILABLE
        self.gold -= GEAR[item][0]
        self.owned.append(item)
        return OK

    def equip(self, item):
        if item not in GEAR:
            return INVALID_PARAMETER
        if item not in self.owned \
                or item in self.equipped:
            return UNAVAILABLE
        self.equipped.append(item)
        self.log.append(("gear", item, True))
        return OK

    def unequip(self, item):
        if item not in GEAR:
            return INVALID_PARAMETER
        if item not in self.equipped:
            return UNAVAILABLE
        self.equipped.remove(item)
        self.log.append(("gear", item, False))
        return OK

    def _rate(self, key):
        rate = self._data(key)
        if rate > 0:
            rate *= self.intensity \
                * self._remaining(key)
            if self.sheltered:
                rate *= 0.1
        elif self.sheltered:
            rate *= 2.0
        return rate

    def advance(self, minutes):
        if not math.isfinite(minutes) \
                or minutes <= 0 \
                or minutes > MAX_ADVANCE:
            return INVALID_PARAMETER
        remaining = minutes
        while remaining > 0:
            dt = min(1.0, remaining)
            remaining -= dt
            self._step(dt)
        return OK

    def _step(self, dt):
        before = [stage_for("wetness", self.wetness),
                  stage_for("chill", self.chill),
                  stage_for("heat", self.heat)]
        self.wetness = clamp(
            self.wetness + self._rate("wet") * dt)
        chill_rate = self._rate("chill")
        if chill_rate > 0:
            chill_rate *= 1.0 + self.wetness / 100.0
        self.chill = clamp(
            self.chill + chill_rate * dt)
        heat_rate = self._rate("heat")
        if heat_rate > 0:
            heat_rate *= 1.0 - 0.5 * self.wetness \
                / 100.0
        self.heat = clamp(self.heat + heat_rate * dt)
        if self.chill >= DANGER or self.heat >= DANGER:
            self.health = clamp(self.health - dt)
        elif self.chill >= 60 or self.heat >= 60:
            self.health = clamp(
                self.health - 0.5 * dt)
        elif self.chill < 30 and self.heat < 30:
            self.health = clamp(
                self.health + 0.2 * dt)
        if not self.sheltered:
            self.minutes[self.condition] += dt
        self.worst_chill = max(self.worst_chill,
                               self.chill)
        self.worst_heat = max(self.worst_heat,
                              self.heat)
        after = [stage_for("wetness", self.wetness),
                 stage_for("chill", self.chill),
                 stage_for("heat", self.heat)]
        for meter, old, new in zip(
                ["wetness", "chill", "heat"],
                before, after):
            if old != new:
                if new == "hypothermic":
                    self.hypothermia += 1
                if new == "heatstroke":
                    self.heatstroke += 1
                self.log.append(("stage", meter, new))

    def to_save(self):
        return {
            "version": 1, "condition": self.condition,
            "intensity": self.intensity,
            "sheltered": self.sheltered,
            "wetness": self.wetness,
            "chill": self.chill, "heat": self.heat,
            "health": self.health, "gold": self.gold,
            "owned": list(self.owned),
            "equipped": list(self.equipped),
            "minutes": dict(self.minutes),
            "worst_chill": self.worst_chill,
            "worst_heat": self.worst_heat,
            "hypothermia": self.hypothermia,
            "heatstroke": self.heatstroke,
        }

    def load_save(self, data):
        def num(v):
            return isinstance(v, (int, float)) \
                and not isinstance(v, bool) \
                and math.isfinite(v)

        def meter(v):
            return num(v) and 0 <= v <= 100

        def gear_list(v):
            return isinstance(v, list) \
                and len(set(v)) == len(v) \
                and all(i in GEAR for i in v)

        if not isinstance(data, dict) \
                or data.get("version") != 1 \
                or isinstance(data.get("version"), bool) \
                or data.get("condition") not in CONDITIONS \
                or not num(data.get("intensity")) \
                or not 0 <= data["intensity"] <= 1 \
                or not isinstance(
                    data.get("sheltered"), bool) \
                or not meter(data.get("wetness")) \
                or not meter(data.get("chill")) \
                or not meter(data.get("heat")) \
                or not meter(data.get("health")) \
                or not isinstance(data.get("gold"), int) \
                or isinstance(data.get("gold"), bool) \
                or data["gold"] < 0 \
                or not gear_list(data.get("owned")) \
                or not gear_list(data.get("equipped")) \
                or not meter(data.get("worst_chill")) \
                or not meter(data.get("worst_heat")) \
                or not isinstance(
                    data.get("hypothermia"), int) \
                or isinstance(
                    data.get("hypothermia"), bool) \
                or data["hypothermia"] < 0 \
                or not isinstance(
                    data.get("heatstroke"), int) \
                or isinstance(
                    data.get("heatstroke"), bool) \
                or data["heatstroke"] < 0:
            return INVALID_DATA
        if not set(data["equipped"]) <= set(
                data["owned"]):
            return INVALID_DATA
        if data["worst_chill"] < data["chill"] \
                or data["worst_heat"] < data["heat"] \
                or (data["worst_chill"] >= DANGER) \
                != (data["hypothermia"] > 0) \
                or (data["worst_heat"] >= DANGER) \
                != (data["heatstroke"] > 0):
            return INVALID_DATA
        minutes = data.get("minutes")
        if not isinstance(minutes, dict) or any(
                k not in CONDITIONS or not num(v)
                or v < 0 for k, v in minutes.items()):
            return INVALID_DATA
        self.condition = data["condition"]
        self.intensity = float(data["intensity"])
        self.sheltered = data["sheltered"]
        self.wetness = float(data["wetness"])
        self.chill = float(data["chill"])
        self.heat = float(data["heat"])
        self.health = float(data["health"])
        self.gold = data["gold"]
        self.owned = list(data["owned"])
        self.equipped = list(data["equipped"])
        self.minutes = {c: float(minutes.get(c, 0.0))
                        for c in CONDITION_ORDER}
        self.worst_chill = float(data["worst_chill"])
        self.worst_heat = float(data["worst_heat"])
        self.hypothermia = data["hypothermia"]
        self.heatstroke = data["heatstroke"]
        return OK


class ShapeTests(unittest.TestCase):
    def files(self):
        return sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file()
            and "__pycache__" not in p.parts and p.suffix != ".pyc")

    def test_exact_file_set_no_traps(self):
        self.assertEqual(self.files(), [
            "README.md", "main.gd", "main.tscn",
            "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_weather_effects.py",
            "weather_effects.gd"])
        for rel in self.files():
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r", data, rel)
            self.assertNotIn(b"uid" + b"://", data, rel)
            self.assertNotIn(b"." + b"env", data, rel)
            self.assertNotIn(b"sec" + b"ret",
                             data.lower(), rel)

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("toggle_shelter", text)
        self.assertIn('"physical_keycode":32', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)
        self.assertIn("BuskerSampleWeatherEffects",
                      text)

    def test_source_shape_and_data(self):
        src = (ROOT / "weather_effects.gd") \
            .read_text()
        self.assertIn("extends RefCounted", src)
        for token in ["randf", "randi", "RandomNumber",
                      "extends Node", "autoload"]:
            if token == "autoload":
                self.assertIn("no autoload", src)
            else:
                self.assertNotIn(token, src)
        for name in CONDITION_ORDER + GEAR_ORDER:
            self.assertIn('"%s"' % name, src)
        engine = (ROOT / "tests/engine_test.gd") \
            .read_text()
        self.assertIn("SAMPLE_WEATHER_EFFECTS_PASS",
                      engine)
        self.assertIn("SAMPLE_WEATHER_EFFECTS_FAIL",
                      engine)
        readme = (ROOT / "README.md").read_text()
        self.assertIn("PROTOTYPE", readme)
        self.assertIn("NOT SHIPPED", readme)
        self.assertIn("cli/godot/sample-weather-"
                      "effects/", readme)


class MirrorTests(unittest.TestCase):
    def test_defaults_clear_no_effects(self):
        fx = Effects()
        self.assertEqual(fx.condition, "clear")
        self.assertEqual(fx.gold, 120)
        self.assertAlmostEqual(fx.movement_factor(),
                               1.0)
        self.assertAlmostEqual(
            fx.visibility_radius(200.0), 200.0)
        self.assertEqual(fx.visibility_radius(0), -1.0)
        self.assertEqual(
            fx.visibility_radius(float("nan")), -1.0)
        fx.advance(10)
        self.assertEqual(fx.minutes["clear"], 10.0)
        self.assertEqual(fx.wetness, 0.0)

    def test_rain_soaks_and_modifiers(self):
        fx = Effects()
        self.assertEqual(fx.set_condition("rain"), OK)
        fx.advance(10)
        self.assertAlmostEqual(fx.wetness, 40.0)
        # chill rate grows as wetness rises
        self.assertGreater(fx.chill, 8.0)
        self.assertLess(fx.chill, 12.0)
        self.assertAlmostEqual(
            fx._factor("visibility"), 0.7)
        self.assertAlmostEqual(
            fx._factor("detection"), 0.8)
        self.assertAlmostEqual(fx._factor("fire"), 0.3)
        self.assertAlmostEqual(fx._factor("crop"), 1.5)
        self.assertAlmostEqual(fx.slip(), 0.2)
        self.assertAlmostEqual(
            fx.movement_factor(), 0.95 * 0.9)
        self.assertIn(("stage", "wetness", "damp"),
                      fx.log)

    def test_intensity_scales_toward_neutral(self):
        fx = Effects()
        fx.set_condition("storm", 0.5)
        self.assertAlmostEqual(
            fx._factor("visibility"), 0.725)
        self.assertAlmostEqual(fx._data("drift")
                               * fx.intensity, 15.0)
        fx.advance(10)
        self.assertAlmostEqual(fx.wetness, 40.0)
        fx.set_intensity(0.0)
        self.assertAlmostEqual(fx.movement_factor(),
                               1.0)
        before = fx.wetness
        fx.advance(5)
        self.assertAlmostEqual(fx.wetness, before)

    def test_shelter_cuts_exposure_doubles_recovery(
            self):
        fx = Effects()
        fx.set_condition("storm")
        fx.set_sheltered(True)
        fx.advance(10)
        self.assertAlmostEqual(fx.wetness, 8.0)
        self.assertEqual(fx.minutes["storm"], 0.0)
        fx.set_condition("clear")
        fx.advance(2)  # drying -2 x2 sheltered
        self.assertAlmostEqual(fx.wetness, 0.0)

    def test_gear_resistance_stacks(self):
        fx = Effects()
        self.assertEqual(fx.buy("umbrella"), OK)
        self.assertEqual(fx.buy("coat"), OK)
        self.assertEqual(fx.gold, 0)
        self.assertEqual(fx.buy("boots"), UNAVAILABLE)
        fx.equip("umbrella")
        fx.equip("coat")
        fx.set_condition("rain")
        fx.advance(10)
        # wet remaining 0.2 * 0.7 = 0.14 of 40
        self.assertAlmostEqual(fx.wetness, 5.6)
        fx.unequip("umbrella")
        self.assertIn(("gear", "umbrella", False),
                      fx.log)

    def test_boots_cut_slip(self):
        fx = Effects()
        fx.buy("boots")
        fx.equip("boots")
        fx.set_condition("blizzard")
        self.assertAlmostEqual(fx.slip(), 0.16)
        self.assertAlmostEqual(
            fx.movement_factor(), 0.6 * (1 - 0.08))

    def test_blizzard_hypothermia_and_health(self):
        fx = Effects()
        fx.set_condition("blizzard")
        fx.advance(30)
        self.assertEqual(stage_for("chill", fx.chill),
                         "hypothermic")
        self.assertEqual(fx.hypothermia, 1)
        self.assertLess(fx.health, 100.0)
        self.assertAlmostEqual(
            fx.visibility_radius(400.0), 100.0)
        # recover sheltered in clear weather
        fx.set_condition("clear")
        fx.set_sheltered(True)
        fx.advance(60)
        self.assertEqual(fx.chill, 0.0)
        self.assertEqual(fx.hypothermia, 1)

    def test_heatwave_heatstroke_wet_cools(self):
        dry, wet = Effects(), Effects()
        dry.set_condition("heatwave")
        wet.wetness = 100.0
        wet.set_condition("heatwave")
        dry.advance(10)
        wet.advance(1)
        self.assertAlmostEqual(dry.heat, 35.0)
        # first wet minute: 3.5 * (1-0.5*0.96)
        self.assertLess(wet.heat, 2.0)
        dry.advance(20)
        self.assertEqual(stage_for("heat", dry.heat),
                         "heatstroke")
        self.assertEqual(dry.heatstroke, 1)
        self.assertAlmostEqual(dry._factor("fire"),
                               1.8)

    def test_fog_stealth_and_snow_crops(self):
        fx = Effects()
        fx.set_condition("fog")
        self.assertAlmostEqual(fx._factor("detection"),
                               0.5)
        self.assertAlmostEqual(
            fx.visibility_radius(300.0), 90.0)
        fx.set_condition("snow")
        self.assertAlmostEqual(fx._factor("crop"), 0.2)
        self.assertAlmostEqual(fx.stamina_factor(),
                               1.4)

    def test_refusals_unchanged(self):
        fx = Effects()
        fx.set_condition("rain", 0.5)
        fx.advance(5)
        snap = fx.snapshot()
        self.assertEqual(fx.set_condition("hail"),
                         INVALID_PARAMETER)
        self.assertEqual(fx.set_condition("rain", 1.5),
                         INVALID_PARAMETER)
        self.assertEqual(
            fx.set_intensity(float("inf")),
            INVALID_PARAMETER)
        self.assertEqual(fx.advance(0),
                         INVALID_PARAMETER)
        self.assertEqual(fx.advance(241),
                         INVALID_PARAMETER)
        self.assertEqual(fx.buy("parka"),
                         INVALID_PARAMETER)
        self.assertEqual(fx.equip("coat"),
                         UNAVAILABLE)
        self.assertEqual(fx.unequip("coat"),
                         UNAVAILABLE)
        self.assertEqual(fx.snapshot(), snap)

    def test_collapse_and_recovery(self):
        fx = Effects()
        fx.chill, fx.health = 90.0, 2.0
        fx.worst_chill, fx.hypothermia = 90.0, 1
        fx.set_condition("blizzard")
        fx.advance(5)
        self.assertTrue(fx.collapsed())
        self.assertEqual(fx.movement_factor(), 0.0)
        fx.set_condition("clear")
        fx.set_sheltered(True)
        fx.advance(120)
        self.assertEqual(fx.chill, 0.0)
        self.assertGreater(fx.health, 0.0)
        self.assertGreater(fx.movement_factor(), 0.0)

    def test_save_round_trip(self):
        fx = Effects()
        fx.buy("coat")
        fx.equip("coat")
        fx.set_condition("snow", 0.75)
        fx.advance(20)
        data = fx.to_save()
        other = Effects()
        self.assertEqual(other.load_save(
            copy.deepcopy(data)), OK)
        self.assertEqual(other.snapshot()[:15],
                         fx.snapshot()[:15])

    def test_corrupt_saves_refused_untouched(self):
        fx = Effects()
        fx.set_condition("rain")
        fx.advance(5)
        good = fx.to_save()
        variants = []
        for key, value in [
                ("version", 2), ("condition", "hail"),
                ("intensity", 2.0), ("sheltered", 1),
                ("wetness", 101.0), ("chill", -1.0),
                ("gold", -5), ("gold", 1.5),
                ("owned", ["coat", "coat"]),
                ("owned", ["parka"]),
                ("equipped", ["coat"]),
                ("worst_chill", 0.0),
                ("hypothermia", 1),
                ("minutes", {"hail": 3.0}),
                ("minutes", {"rain": -1.0})]:
            bad = copy.deepcopy(good)
            bad[key] = value
            variants.append(bad)
        snap = fx.snapshot()
        for bad in variants:
            self.assertEqual(fx.load_save(bad),
                             INVALID_DATA, bad)
            self.assertEqual(fx.snapshot(), snap)


if __name__ == "__main__":
    unittest.main()
