import copy, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
COLS, ROWS, PLOTS = 4, 3, 12
SEASON_DAYS, DRY_LIMIT, RIPE_LIMIT = 7, 3, 3
SEASONS = ["spring", "summer", "autumn", "winter"]
STATES = ["untilled", "tilled", "growing",
          "mature", "withered"]
# crop: grow_days, seed_price, sell_price, yield,
# seasons it may be planted in
CROPS = {
    "wheat": (2, 5, 9, 3,
              ("spring", "summer", "autumn")),
    "carrot": (3, 8, 16, 2, ("spring", "autumn")),
    "tomato": (5, 15, 28, 3, ("summer",)),
    "pumpkin": (8, 30, 110, 1, ("autumn",)),
}
ORDER = ["wheat", "carrot", "tomato", "pumpkin"]
START_SEEDS = {"wheat": 6, "carrot": 4,
               "tomato": 2, "pumpkin": 1}


def empty_plot(state="untilled"):
    return {"state": state, "crop": "", "growth": 0,
            "watered": False, "dry": 0, "ripe": 0}


class Farming:
    """Python mirror of farming.gd; keep in sync."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.day = 1
        self.gold = 100
        self.seeds = dict(START_SEEDS)
        self.produce = {c: 0 for c in ORDER}
        self.plots = [empty_plot() for _ in range(PLOTS)]
        self.harvested_total = 0
        self.total_earned = 0
        self.log = []

    def season(self):
        return SEASONS[((self.day - 1)
                        // SEASON_DAYS) % 4]

    def valid(self, index):
        return 0 <= index < PLOTS

    def till(self, index):
        if not self.valid(index):
            return INVALID_PARAMETER
        if self.plots[index]["state"] != "untilled":
            return UNAVAILABLE
        self.plots[index]["state"] = "tilled"
        return OK

    def plant(self, index, crop):
        if not self.valid(index) or crop not in CROPS:
            return INVALID_PARAMETER
        if self.plots[index]["state"] != "tilled":
            return UNAVAILABLE
        if self.season() not in CROPS[crop][4]:
            return UNAVAILABLE
        if self.seeds[crop] <= 0:
            return UNAVAILABLE
        self.seeds[crop] -= 1
        plot = empty_plot("growing")
        plot["crop"] = crop
        self.plots[index] = plot
        return OK

    def water(self, index):
        if not self.valid(index):
            return INVALID_PARAMETER
        plot = self.plots[index]
        if plot["state"] != "growing" \
                or plot["watered"]:
            return UNAVAILABLE
        plot["watered"] = True
        return OK

    def harvest(self, index):
        if not self.valid(index):
            return INVALID_PARAMETER
        plot = self.plots[index]
        if plot["state"] != "mature":
            return UNAVAILABLE
        crop = plot["crop"]
        count = CROPS[crop][3]
        self.produce[crop] += count
        self.harvested_total += 1
        self.plots[index] = empty_plot("tilled")
        self.log.append("harvested:%s:%d"
                        % (crop, count))
        return OK

    def clear(self, index):
        if not self.valid(index):
            return INVALID_PARAMETER
        if self.plots[index]["state"] != "withered":
            return UNAVAILABLE
        self.plots[index] = empty_plot("tilled")
        return OK

    def buy_seed(self, crop, count=1):
        if crop not in CROPS \
                or not 1 <= count <= 99:
            return INVALID_PARAMETER
        cost = CROPS[crop][1] * count
        if self.gold < cost:
            return UNAVAILABLE
        self.gold -= cost
        self.seeds[crop] += count
        return OK

    def sell_all(self):
        gained = sum(self.produce[c] * CROPS[c][2]
                     for c in ORDER)
        if gained <= 0:
            return -1
        self.produce = {c: 0 for c in ORDER}
        self.gold += gained
        self.total_earned += gained
        return gained

    def _wither(self, index):
        plot = self.plots[index]
        plot["state"] = "withered"
        plot["watered"] = False
        self.log.append("withered:%s" % plot["crop"])

    def advance_day(self, rained=False):
        for index, plot in enumerate(self.plots):
            if plot["state"] == "growing":
                if plot["watered"] or rained:
                    plot["growth"] += 1
                    plot["dry"] = 0
                else:
                    plot["dry"] += 1
                plot["watered"] = False
                if plot["dry"] >= DRY_LIMIT:
                    self._wither(index)
                elif plot["growth"] >= \
                        CROPS[plot["crop"]][0]:
                    plot["state"] = "mature"
                    plot["ripe"] = 0
                    self.log.append(
                        "mature:%s" % plot["crop"])
            elif plot["state"] == "mature":
                plot["ripe"] += 1
                if plot["ripe"] > RIPE_LIMIT:
                    self._wither(index)
        self.day += 1
        return OK

    def snapshot(self):
        return (self.day, self.gold, dict(self.seeds),
                dict(self.produce),
                copy.deepcopy(self.plots),
                self.harvested_total, self.total_earned)

    def grow(self, index, crop, days=None):
        """Till, plant, water+advance until mature."""
        assert self.till(index) == OK
        assert self.plant(index, crop) == OK
        for _ in range(days or CROPS[crop][0]):
            assert self.water(index) == OK
            self.advance_day()


def farm_valid(data):
    """Mirror of load_farm validation rules."""
    if set(data) != {"farm", "seeds", "produce",
                     "plots"}:
        return False
    farm = data["farm"]
    if set(farm) != {"day", "gold",
                     "harvested_total",
                     "total_earned"}:
        return False
    for value in farm.values():
        if not isinstance(value, int) \
                or isinstance(value, bool) \
                or value < 0:
            return False
    if farm["day"] < 1:
        return False
    for section in ("seeds", "produce"):
        if set(data[section]) != set(ORDER):
            return False
        for value in data[section].values():
            if not isinstance(value, int) \
                    or isinstance(value, bool) \
                    or value < 0:
                return False
    plots = data["plots"]
    if set(plots) != {"states", "crops", "growths",
                      "watered", "drys", "ripes"}:
        return False
    for arr in plots.values():
        if not isinstance(arr, list) \
                or len(arr) != PLOTS:
            return False
    for i in range(PLOTS):
        state = plots["states"][i]
        crop = plots["crops"][i]
        grow = plots["growths"][i]
        wet = plots["watered"][i]
        dry = plots["drys"][i]
        ripe = plots["ripes"][i]
        if state not in STATES \
                or not isinstance(crop, str) \
                or not isinstance(grow, int) \
                or isinstance(grow, bool) \
                or not isinstance(wet, bool) \
                or not isinstance(dry, int) \
                or isinstance(dry, bool) \
                or not isinstance(ripe, int) \
                or isinstance(ripe, bool) \
                or grow < 0 or dry < 0 or ripe < 0:
            return False
        if state in ("untilled", "tilled"):
            if crop != "" or grow != 0 or wet \
                    or dry != 0 or ripe != 0:
                return False
        else:
            if crop not in CROPS:
                return False
            need = CROPS[crop][0]
            if state == "growing" and grow >= need:
                return False
            if state == "mature" and (
                    grow != need or ripe > RIPE_LIMIT
                    or wet):
                return False
            if dry >= DRY_LIMIT \
                    and state != "withered":
                return False
    return True


def good_save():
    plots = {"states": ["tilled"] + ["untilled"] * 11,
             "crops": [""] * PLOTS,
             "growths": [0] * PLOTS,
             "watered": [False] * PLOTS,
             "drys": [0] * PLOTS,
             "ripes": [0] * PLOTS}
    plots["states"][1] = "growing"
    plots["crops"][1] = "wheat"
    plots["growths"][1] = 1
    plots["watered"][1] = True
    plots["states"][2] = "mature"
    plots["crops"][2] = "carrot"
    plots["growths"][2] = 3
    return {"farm": {"day": 3, "gold": 90,
                     "harvested_total": 1,
                     "total_earned": 27},
            "seeds": dict(START_SEEDS),
            "produce": {c: 0 for c in ORDER},
            "plots": plots}


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "farming.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_farming.py"])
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
        self.assertIn("water_plot={", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn(
            'run/main_scene="res://main.tscn"', proj)

    def test_source_shape_and_data(self):
        src = read("farming.gd")
        self.assertIn("extends RefCounted", src)
        for token in ("signal plot_changed",
                      "signal day_advanced",
                      "signal crop_mature",
                      "signal crop_withered",
                      "signal harvested",
                      "signal state_changed",
                      "PLOTS := 12",
                      "SEASON_DAYS := 7",
                      "DRY_LIMIT := 3",
                      "RIPE_LIMIT := 3",
                      "START_GOLD := 100"):
            self.assertIn(token, src, token)
        for crop, (days, seed, sell, yld,
                   seasons) in CROPS.items():
            self.assertIn('"%s": [%d, %d, %d, %d,'
                          % (crop, days, seed, sell,
                             yld), src, crop)
            for season in seasons:
                self.assertIn('"%s"' % season, src)
        for token in ("RandomNumberGenerator",
                      "randi(", "shuffle("):
            self.assertNotIn(token, src, token)
        main = read("main.gd")
        self.assertIn("water_plot", main)
        self.assertIn("user://farming.cfg", main)

    def test_crop_economics(self):
        # Every crop sells for more than its seed,
        # and longer crops pay more per plot.
        for crop in ORDER:
            days, seed, sell, yld, seasons = CROPS[crop]
            self.assertGreater(sell * yld, seed, crop)
            self.assertTrue(seasons, crop)
            self.assertNotIn("winter", seasons, crop)
        self.assertEqual(
            [CROPS[c][0] for c in ORDER],
            sorted(CROPS[c][0] for c in ORDER))


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        f = Farming()
        self.assertEqual((f.day, f.season(), f.gold),
                         (1, "spring", 100))
        self.assertEqual(f.seeds, START_SEEDS)
        self.assertTrue(all(
            p["state"] == "untilled" for p in f.plots))
        self.assertEqual(f.sell_all(), -1)

    def test_till_plant_water_grow_harvest_sell(self):
        f = Farming()
        f.grow(0, "wheat")
        self.assertEqual(f.day, 3)
        self.assertEqual(f.plots[0]["state"], "mature")
        self.assertEqual(f.log, ["mature:wheat"])
        self.assertEqual(f.seeds["wheat"], 5)
        self.assertEqual(f.harvest(0), OK)
        self.assertEqual(f.plots[0]["state"], "tilled")
        self.assertEqual(f.produce["wheat"], 3)
        self.assertEqual(f.sell_all(), 27)
        self.assertEqual(f.gold, 127)
        self.assertEqual(f.total_earned, 27)
        self.assertEqual(f.sell_all(), -1)
        self.assertEqual(f.gold, 127)

    def test_refusals_unchanged(self):
        f = Farming()
        before = f.snapshot()
        for result in (
                f.till(-1), f.till(PLOTS),
                f.plant(0, "wheat"),
                f.plant(0, "rice"),
                f.water(0), f.harvest(0), f.clear(0),
                f.buy_seed("rice"),
                f.buy_seed("wheat", 0),
                f.buy_seed("wheat", 100)):
            self.assertIn(result, (INVALID_PARAMETER,
                                   UNAVAILABLE))
        self.assertEqual(f.snapshot(), before)
        self.assertEqual(f.till(0), OK)
        self.assertEqual(f.till(0), UNAVAILABLE)
        # Tomato is summer-only; spring refuses.
        self.assertEqual(f.plant(0, "tomato"),
                         UNAVAILABLE)
        self.assertEqual(f.plant(0, "pumpkin"),
                         UNAVAILABLE)
        self.assertEqual(f.seeds["tomato"], 2)
        self.assertEqual(f.plant(0, "wheat"), OK)
        self.assertEqual(f.water(0), OK)
        self.assertEqual(f.water(0), UNAVAILABLE)
        self.assertEqual(f.harvest(0), UNAVAILABLE)
        self.assertEqual(f.clear(0), UNAVAILABLE)

    def test_no_seeds_and_cannot_afford(self):
        f = Farming()
        f.seeds["wheat"] = 0
        f.till(0)
        self.assertEqual(f.plant(0, "wheat"),
                         UNAVAILABLE)
        f.gold = 4
        self.assertEqual(f.buy_seed("wheat"),
                         UNAVAILABLE)
        self.assertEqual(f.gold, 4)
        self.assertEqual(f.buy_seed("wheat", 1),
                         UNAVAILABLE)
        f.gold = 10
        self.assertEqual(f.buy_seed("wheat", 2), OK)
        self.assertEqual((f.gold, f.seeds["wheat"]),
                         (0, 2))

    def test_dry_days_wither_and_clear(self):
        f = Farming()
        f.till(0)
        f.plant(0, "carrot")
        f.advance_day()
        f.advance_day()
        self.assertEqual(f.plots[0]["state"], "growing")
        self.assertEqual(f.plots[0]["dry"], 2)
        # One watering resets the dry streak.
        f.water(0)
        f.advance_day()
        self.assertEqual(f.plots[0]["dry"], 0)
        self.assertEqual(f.plots[0]["growth"], 1)
        f.advance_day()
        f.advance_day()
        f.advance_day()
        self.assertEqual(f.plots[0]["state"],
                         "withered")
        self.assertEqual(f.log, ["withered:carrot"])
        self.assertEqual(f.harvest(0), UNAVAILABLE)
        self.assertEqual(f.clear(0), OK)
        self.assertEqual(f.plots[0]["state"], "tilled")
        self.assertEqual(f.plant(0, "wheat"), OK)

    def test_rain_waters_everything(self):
        f = Farming()
        for i in range(3):
            f.till(i)
            f.plant(i, "wheat")
        f.advance_day(rained=True)
        self.assertTrue(all(
            f.plots[i]["growth"] == 1
            and f.plots[i]["dry"] == 0
            for i in range(3)))
        f.advance_day(rained=True)
        self.assertTrue(all(
            f.plots[i]["state"] == "mature"
            for i in range(3)))

    def test_overripe_withers(self):
        f = Farming()
        f.grow(0, "wheat")
        for _ in range(RIPE_LIMIT):
            f.advance_day()
            self.assertEqual(f.plots[0]["state"],
                             "mature")
        f.advance_day()
        self.assertEqual(f.plots[0]["state"],
                         "withered")
        self.assertEqual(f.log,
                         ["mature:wheat",
                          "withered:wheat"])

    def test_seasons_cycle_and_gate_planting(self):
        f = Farming()
        seen = []
        for _ in range(28):
            seen.append(f.season())
            f.advance_day()
        self.assertEqual(f.day, 29)
        self.assertEqual(f.season(), "spring")
        self.assertEqual(
            [seen.count(s) for s in SEASONS],
            [7, 7, 7, 7])
        # Summer: tomato plants, carrot refuses.
        f = Farming()
        for _ in range(7):
            f.advance_day()
        self.assertEqual((f.day, f.season()),
                         (8, "summer"))
        f.till(0)
        f.till(1)
        self.assertEqual(f.plant(0, "tomato"), OK)
        self.assertEqual(f.plant(1, "carrot"),
                         UNAVAILABLE)
        # Autumn: pumpkin plants. Winter: nothing.
        for _ in range(7):
            f.advance_day()
        self.assertEqual(f.season(), "autumn")
        self.assertEqual(f.plant(1, "pumpkin"), OK)
        for _ in range(7):
            f.advance_day()
        self.assertEqual(f.season(), "winter")
        f.till(2)
        for crop in ORDER:
            self.assertEqual(f.plant(2, crop),
                             UNAVAILABLE, crop)

    def test_long_crop_across_season_boundary(self):
        # Pumpkin planted late autumn keeps growing
        # into winter if watered; seasons gate
        # planting only.
        f = Farming()
        for _ in range(14):
            f.advance_day()
        self.assertEqual(f.season(), "autumn")
        f.till(0)
        f.plant(0, "pumpkin")
        for _ in range(8):
            f.water(0)
            f.advance_day()
        self.assertEqual(f.season(), "winter")
        self.assertEqual(f.plots[0]["state"], "mature")
        self.assertEqual(f.harvest(0), OK)
        self.assertEqual(f.produce["pumpkin"], 1)
        self.assertEqual(f.sell_all(), 110)

    def test_full_field_economy(self):
        f = Farming()
        # Six wheat + four carrot in spring, rained.
        for i in range(6):
            f.till(i)
            self.assertEqual(f.plant(i, "wheat"), OK)
        for i in range(6, 10):
            f.till(i)
            self.assertEqual(f.plant(i, "carrot"), OK)
        for _ in range(3):
            f.advance_day(rained=True)
        mature = [p["state"] for p in f.plots]
        self.assertEqual(mature.count("mature"), 10)
        for i in range(10):
            self.assertEqual(f.harvest(i), OK)
        self.assertEqual(f.harvested_total, 10)
        # 6*3 wheat at 9 + 4*2 carrot at 16.
        self.assertEqual(f.sell_all(), 162 + 128)
        self.assertEqual(f.gold, 390)

    def test_reset(self):
        f = Farming()
        f.grow(0, "wheat")
        f.harvest(0)
        f.sell_all()
        f.reset()
        self.assertEqual(f.snapshot(),
                         Farming().snapshot())

    def test_save_validation(self):
        self.assertTrue(farm_valid(good_save()))
        corrupt = []
        data = good_save()
        data["farm"]["day"] = 0
        corrupt.append(data)
        data = good_save()
        data["farm"]["gold"] = -1
        corrupt.append(data)
        data = good_save()
        del data["seeds"]["wheat"]
        corrupt.append(data)
        data = good_save()
        data["seeds"]["rice"] = 1
        corrupt.append(data)
        data = good_save()
        data["plots"]["states"] = \
            data["plots"]["states"][:11]
        corrupt.append(data)
        data = good_save()
        data["plots"]["states"][0] = "lava"
        corrupt.append(data)
        data = good_save()
        # Growing at full growth is inconsistent.
        data["plots"]["growths"][1] = 2
        corrupt.append(data)
        data = good_save()
        # Mature below full growth.
        data["plots"]["growths"][2] = 2
        corrupt.append(data)
        data = good_save()
        # Empty plot carrying a crop.
        data["plots"]["crops"][0] = "wheat"
        corrupt.append(data)
        data = good_save()
        # Unknown crop on a growing plot.
        data["plots"]["crops"][1] = "rice"
        corrupt.append(data)
        data = good_save()
        # Dry limit reached but not withered.
        data["plots"]["drys"][1] = 3
        corrupt.append(data)
        data = good_save()
        data["extra"] = {}
        corrupt.append(data)
        for i, bad in enumerate(corrupt):
            self.assertFalse(farm_valid(bad), i)


if __name__ == "__main__":
    unittest.main()
