import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
SPECIES = [
    ("minnow", 0.05, 0.2, 0.6, 2),
    ("perch", 0.2, 0.8, 0.8, 8),
    ("trout", 0.4, 1.8, 1.0, 18),
    ("bass", 0.8, 3.5, 1.25, 30),
    ("catfish", 1.5, 8.0, 1.5, 45),
    ("koi", 0.5, 1.2, 0.9, 150),
]
ZONE_WEIGHTS = {
    "shallow": [50.0, 30.0, 10.0, 8.0, 2.0, 0.0],
    "mid": [20.0, 30.0, 25.0, 18.0, 6.0, 1.0],
    "deep": [5.0, 15.0, 20.0, 25.0, 33.0, 2.0],
}
BAITS = {
    "worm": (1.0, {"minnow": 1.5, "perch": 1.2,
                   "catfish": 1.5}),
    "lure": (0.8, {"bass": 1.8, "trout": 1.3,
                   "perch": 1.2}),
    "fly": (0.9, {"trout": 2.0, "minnow": 1.2}),
}


class Fishing:
    """Python mirror of fishing.gd; keep in sync."""

    def __init__(self):
        self.state = "idle"
        self.rng = 101454
        self.bait = "worm"
        self.distance = 0.0
        self.cast_distance = 0.0
        self.zone = ""
        self.bite_in = 0.0
        self.window = 0.0
        self.tension = 0.0
        self.reel_time = 0.0
        self.fish = None
        self.weight = 0.0
        self.casts = self.missed = self.escaped = 0
        self.caught_count = 0
        self.total_weight = 0.0
        self.biggest_species = ""
        self.biggest_weight = 0.0
        self.total_value = 0
        self.log = []

    def randf(self):
        self.rng = (self.rng * 1664525
                    + 1013904223) & 0xFFFFFFFF
        return self.rng / 4294967296.0

    def reseed(self, seed):
        if self.state != "idle" or seed < 0 \
                or seed > 4294967295:
            return INVALID_PARAMETER
        self.rng = seed
        return OK

    def set_bait(self, name):
        if self.state != "idle" or name not in BAITS:
            return INVALID_PARAMETER
        self.bait = name
        return OK

    def cycle_bait(self):
        names = ["worm", "lure", "fly"]
        self.set_bait(names[
            (names.index(self.bait) + 1) % 3])
        return self.bait

    def cast(self, power):
        if self.state != "idle":
            return UNAVAILABLE
        if not math.isfinite(power) \
                or not 0.0 <= power <= 1.0:
            return INVALID_PARAMETER
        self.cast_distance = 10.0 + 40.0 * power
        self.distance = self.cast_distance
        self.zone = ("shallow"
                     if self.cast_distance < 20.0
                     else "mid"
                     if self.cast_distance < 35.0
                     else "deep")
        boost = BAITS[self.bait][1]
        scaled = [w * boost.get(SPECIES[i][0], 1.0)
                  for i, w in enumerate(
                      ZONE_WEIGHTS[self.zone])]
        roll = self.randf() * sum(scaled)
        self.fish = SPECIES[-1]
        for i, w in enumerate(scaled):
            roll -= w
            if roll < 0.0:
                self.fish = SPECIES[i]
                break
        self.weight = self.fish[1] + self.randf() * (
            self.fish[2] - self.fish[1])
        self.bite_in = (2.0 + 4.0 * self.randf()) \
            * BAITS[self.bait][0]
        self.tension = 0.0
        self.reel_time = 0.0
        self.casts += 1
        self.state = "waiting"
        self.log.append("cast:" + self.zone)
        return OK

    def hook(self):
        if self.state != "bite":
            return UNAVAILABLE
        quality = ("perfect"
                   if 0.9 - self.window <= 0.25
                   else "good")
        self.tension = 10.0 if quality == "perfect" \
            else 25.0
        self.reel_time = 0.0
        self.state = "reeling"
        self.log.append("hooked:" + quality)
        return OK

    def reel_in(self):
        if self.state not in ("waiting", "bite"):
            return UNAVAILABLE
        self.fish = None
        self.zone = ""
        self.state = "idle"
        return OK

    def struggling(self):
        return self.state == "reeling" \
            and (self.reel_time % 3.0) < 1.2

    def advance(self, delta, reeling=False):
        if not math.isfinite(delta) or delta < 0:
            return INVALID_PARAMETER
        if delta == 0 or self.state == "idle":
            return OK
        steps = math.ceil(delta / (1.0 / 60.0))
        h = delta / steps
        for _ in range(steps):
            if self.state == "idle":
                break
            self._step(h, reeling)
        return OK

    def _step(self, h, reeling):
        if self.state == "waiting":
            self.bite_in -= h
            if self.bite_in <= 0:
                self.bite_in = 0.0
                self.window = 0.9
                self.state = "bite"
                self.log.append("bite")
        elif self.state == "bite":
            self.window -= h
            if self.window <= 0:
                self.window = 0.0
                self.missed += 1
                self.fish = None
                self.zone = ""
                self.state = "idle"
                self.log.append("missed")
        elif self.state == "reeling":
            struggling = (self.reel_time % 3.0) < 1.2
            self.reel_time += h
            if reeling:
                self.distance -= (1.5 if struggling
                                  else 6.0) * h
                self.tension += (34.0 if struggling
                                 else 12.0) \
                    * self.fish[3] * h
            else:
                self.distance += (2.5 if struggling
                                  else 0.5) * h
                self.tension -= 35.0 * h
            self.tension = max(0.0,
                               min(100.0, self.tension))
            if self.tension >= 100.0:
                self.escaped += 1
                self.state = "idle"
                self.log.append("escaped:snapped")
            elif self.distance <= 2.0:
                self.caught_count += 1
                self.total_weight += self.weight
                self.total_value += self.fish[4]
                if self.weight > self.biggest_weight:
                    self.biggest_weight = self.weight
                    self.biggest_species = self.fish[0]
                self.state = "idle"
                self.log.append(
                    "caught:" + self.fish[0])
            elif self.distance > self.cast_distance \
                    + 15.0:
                self.escaped += 1
                self.state = "idle"
                self.log.append("escaped:spooled")

    def reset(self):
        self.state = "idle"
        self.fish = None
        self.zone = ""
        self.distance = self.cast_distance = 0.0
        self.tension = 0.0
        self.casts = self.missed = self.escaped = 0

    # Test helpers.
    def wait_bite(self):
        t = 0.0
        while self.state == "waiting" and t < 20:
            self.advance(0.05)
            t += 0.05
        return t

    def play(self, mode="smart"):
        t = 0.0
        while self.state == "reeling" and t < 120:
            reel = (not self.struggling()
                    if mode == "smart"
                    else mode == "hold")
            self.advance(0.05, reel)
            t += 0.05
        return t


def records_valid(r):
    """Mirror of load_records validation rules."""
    keys = {"caught_count", "total_weight_kg",
            "biggest_species", "biggest_weight_kg",
            "total_value"}
    if set(r) != keys:
        return False
    count, value = r["caught_count"], r["total_value"]
    total = r["total_weight_kg"]
    biggest = r["biggest_weight_kg"]
    species = r["biggest_species"]
    if not isinstance(count, int) or count < 0 \
            or not isinstance(value, int) \
            or value < 0 \
            or not isinstance(species, str):
        return False
    for number in (total, biggest):
        if not isinstance(number, (int, float)) \
                or not math.isfinite(number) \
                or number < 0:
            return False
    if species != "" and species not in \
            [s[0] for s in SPECIES]:
        return False
    if count == 0 and (total != 0 or biggest != 0
                       or species != "" or value != 0):
        return False
    if count > 0 and (species == "" or biggest <= 0
                      or biggest > total):
        return False
    return True


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "fishing.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_fishing.py"])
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
        self.assertIn("cast_hook={", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn(
            'run/main_scene="res://main.tscn"', proj)

    def test_source_shape_and_data(self):
        src = read("fishing.gd")
        self.assertIn("extends RefCounted", src)
        for token in ("signal cast_done", "signal bite",
                      "signal hooked", "signal missed",
                      "signal caught",
                      "signal escaped",
                      "signal state_changed",
                      "1664525", "1013904223",
                      "DEFAULT_SEED := 101454",
                      "HOOK_WINDOW := 0.9"):
            self.assertIn(token, src, token)
        for species in SPECIES:
            self.assertIn(
                '"id": "%s"' % species[0], src)
        for bait in BAITS:
            self.assertIn('"%s":' % bait, src)
        # Own LCG only; no engine RNG.
        for token in ("RandomNumberGenerator",
                      "randi(", "shuffle("):
            self.assertNotIn(token, src, token)
        main = read("main.gd")
        self.assertIn("cast_hook", main)
        self.assertIn("user://fishing.cfg", main)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        f = Fishing()
        self.assertEqual(f.state, "idle")
        self.assertEqual(f.bait, "worm")
        self.assertEqual(f.caught_count, 0)
        self.assertEqual(f.biggest_species, "")
        self.assertEqual(f.advance(1.0), OK)
        self.assertEqual(f.state, "idle")

    def test_cast_zones_and_refusals(self):
        for power, dist, zone in (
                (0.0, 10.0, "shallow"),
                (0.24, 19.6, "shallow"),
                (0.25, 20.0, "mid"),
                (0.5, 30.0, "mid"),
                (0.625, 35.0, "deep"),
                (1.0, 50.0, "deep")):
            f = Fishing()
            self.assertEqual(f.cast(power), OK)
            self.assertAlmostEqual(
                f.cast_distance, dist)
            self.assertEqual(f.zone, zone)
        f = Fishing()
        for bad in (-0.1, 1.1, math.nan, math.inf):
            self.assertEqual(
                f.cast(bad), INVALID_PARAMETER)
        self.assertEqual(f.state, "idle")
        self.assertEqual(f.casts, 0)
        self.assertEqual(f.cast(0.5), OK)
        self.assertEqual(f.cast(0.5), UNAVAILABLE)
        self.assertEqual(f.hook(), UNAVAILABLE)
        self.assertEqual(
            f.set_bait("lure"), INVALID_PARAMETER)
        self.assertEqual(
            f.reseed(7), INVALID_PARAMETER)
        self.assertEqual(f.state, "waiting")
        self.assertEqual(
            Fishing().set_bait("cheese"),
            INVALID_PARAMETER)
        self.assertEqual(
            Fishing().reseed(-1), INVALID_PARAMETER)
        self.assertEqual(
            f.advance(-0.1), INVALID_PARAMETER)

    def test_determinism_default_seed(self):
        # Same seed + power = same fish everywhere.
        for power, species, weight in (
                (0.1, "minnow", 0.13),
                (0.5, "trout", 1.154),
                (1.0, "bass", 2.254)):
            f = Fishing()
            f.cast(power)
            self.assertEqual(f.fish[0], species)
            self.assertAlmostEqual(
                f.weight, weight, places=2)
            self.assertAlmostEqual(
                f.bite_in, 2.85, places=2)
        a, b = Fishing(), Fishing()
        a.cast(0.6)
        b.cast(0.6)
        self.assertEqual(
            (a.fish, a.weight, a.bite_in),
            (b.fish, b.weight, b.bite_in))
        # A known rare roll: seed 1929 deep = koi.
        f = Fishing()
        self.assertEqual(f.reseed(1929), OK)
        f.cast(1.0)
        self.assertEqual(f.fish[0], "koi")

    def test_bite_hook_quality_and_miss(self):
        f = Fishing()
        f.cast(0.5)
        waited = f.wait_bite()
        self.assertEqual(f.state, "bite")
        self.assertGreaterEqual(waited, 2.85)
        self.assertLess(waited, 2.95)
        self.assertEqual(f.hook(), OK)
        self.assertEqual(f.tension, 10.0)
        self.assertIn("hooked:perfect", f.log)
        # Late hook: good, starts hotter.
        f = Fishing()
        f.cast(0.5)
        f.wait_bite()
        f.advance(0.5)
        self.assertEqual(f.state, "bite")
        self.assertEqual(f.hook(), OK)
        self.assertEqual(f.tension, 25.0)
        self.assertIn("hooked:good", f.log)
        # No hook: window expires, missed once.
        f = Fishing()
        f.cast(0.5)
        f.wait_bite()
        f.advance(1.0)
        self.assertEqual(f.state, "idle")
        self.assertEqual(f.missed, 1)
        self.assertEqual(f.log[-1], "missed")
        self.assertEqual(f.hook(), UNAVAILABLE)

    def test_reel_in_cancel(self):
        f = Fishing()
        self.assertEqual(f.reel_in(), UNAVAILABLE)
        f.cast(0.5)
        self.assertEqual(f.reel_in(), OK)
        self.assertEqual(f.state, "idle")
        self.assertEqual(f.missed, 0)
        self.assertEqual(f.escaped, 0)

    def test_smart_reeling_catches(self):
        f = Fishing()
        f.cast(0.5)
        f.wait_bite()
        f.hook()
        elapsed = f.play("smart")
        self.assertEqual(f.state, "idle")
        self.assertEqual(f.caught_count, 1)
        self.assertEqual(f.biggest_species, "trout")
        self.assertAlmostEqual(
            f.total_weight, 1.154, places=2)
        self.assertEqual(f.total_value, 18)
        self.assertLess(elapsed, 20.0)
        self.assertLess(f.tension, 50.0)
        self.assertEqual(f.log, [
            "cast:mid", "bite", "hooked:perfect",
            "caught:trout"])

    def test_holding_snaps_deep(self):
        f = Fishing()
        f.cast(1.0)
        f.wait_bite()
        f.hook()
        f.play("hold")
        self.assertEqual(f.caught_count, 0)
        self.assertEqual(f.escaped, 1)
        self.assertEqual(f.log[-1], "escaped:snapped")
        self.assertEqual(f.tension, 100.0)

    def test_never_reeling_spools(self):
        f = Fishing()
        f.cast(0.1)
        f.wait_bite()
        f.hook()
        f.play("never")
        self.assertEqual(f.caught_count, 0)
        self.assertEqual(f.escaped, 1)
        self.assertEqual(f.log[-1], "escaped:spooled")
        self.assertGreater(
            f.distance, f.cast_distance + 15.0)

    def test_bait_delay_and_cycle(self):
        delays = {}
        for bait in BAITS:
            f = Fishing()
            self.assertEqual(f.set_bait(bait), OK)
            f.cast(0.5)
            delays[bait] = f.bite_in
        self.assertAlmostEqual(
            delays["lure"], delays["worm"] * 0.8)
        self.assertAlmostEqual(
            delays["fly"], delays["worm"] * 0.9)
        f = Fishing()
        self.assertEqual(
            [f.cycle_bait() for _ in range(3)],
            ["lure", "fly", "worm"])

    def test_sequence_and_records(self):
        f = Fishing()
        for _ in range(5):
            self.assertEqual(f.cast(0.6), OK)
            f.wait_bite()
            self.assertEqual(f.hook(), OK)
            f.play("smart")
            self.assertEqual(f.state, "idle")
        self.assertEqual(f.caught_count, 5)
        self.assertAlmostEqual(
            f.total_weight, 4.222, places=2)
        self.assertEqual(f.biggest_species, "catfish")
        self.assertAlmostEqual(
            f.biggest_weight, 2.011, places=2)
        self.assertEqual(f.total_value, 97)
        f.reset()
        self.assertEqual(f.casts, 0)
        self.assertEqual(f.caught_count, 5)
        self.assertEqual(f.total_value, 97)

    def test_records_validation(self):
        good = {"caught_count": 2,
                "total_weight_kg": 3.0,
                "biggest_species": "bass",
                "biggest_weight_kg": 2.0,
                "total_value": 48}
        self.assertTrue(records_valid(good))
        self.assertTrue(records_valid({
            "caught_count": 0, "total_weight_kg": 0.0,
            "biggest_species": "",
            "biggest_weight_kg": 0.0,
            "total_value": 0}))
        corrupt = [
            dict(good, caught_count=-1),
            dict(good, caught_count=0),
            dict(good, biggest_species="shark"),
            dict(good, biggest_species=""),
            dict(good, biggest_weight_kg=4.0),
            dict(good, biggest_weight_kg=0.0),
            dict(good, total_weight_kg=-1.0),
            dict(good, total_weight_kg=math.nan),
            dict(good, total_value=-5),
            {k: v for k, v in good.items()
             if k != "total_value"},
            dict(good, extra=1),
        ]
        for case in corrupt:
            self.assertFalse(
                records_valid(case), str(case))


if __name__ == "__main__":
    unittest.main()
