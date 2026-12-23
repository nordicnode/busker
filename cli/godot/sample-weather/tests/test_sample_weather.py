import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

STATES = ["clear", "cloudy", "rain", "storm", "snow"]
PARAMS = ["cloud_cover", "precipitation", "wind", "fog",
          "darkness"]
RANGES = {"cloud_cover": 1.0, "precipitation": 1.0,
          "wind": 2.0, "fog": 1.0, "darkness": 1.0}
TARGETS = {
    "clear": {"cloud_cover": 0.05, "precipitation": 0.0,
              "wind": 0.1, "fog": 0.0, "darkness": 0.0},
    "cloudy": {"cloud_cover": 0.7, "precipitation": 0.0,
               "wind": 0.3, "fog": 0.05, "darkness": 0.25},
    "rain": {"cloud_cover": 0.9, "precipitation": 0.6,
             "wind": 0.45, "fog": 0.15, "darkness": 0.45},
    "storm": {"cloud_cover": 1.0, "precipitation": 1.0,
              "wind": 0.9, "fog": 0.25, "darkness": 0.65},
    "snow": {"cloud_cover": 0.85, "precipitation": 0.5,
             "wind": -0.2, "fog": 0.2, "darkness": 0.3},
}

def move_toward(a, b, step):
    if abs(b - a) <= step:
        return b
    return a + math.copysign(step, b - a)

class Rig:
    """Mirror of weather.gd blend/auto/lightning math."""
    def __init__(self):
        self.state = "clear"
        self.current = dict(TARGETS["clear"])
        self.target = dict(TARGETS["clear"])
        self.transition = 3.0
        self.transitioning = False
        self.auto = False
        self.auto_interval = 20.0
        self.auto_timer = 0.0
        self.strikes = 0
        self.flash = 0.0
        self.lightning_timer = self.next_interval(0)
        self.changes = []
        self.finished = []
        self.strike_events = []
    @staticmethod
    def next_interval(count):
        return 2.0 + (count * 1.37) % 4.0
    def param(self, name):
        return self.current.get(name, float("nan"))
    def kind(self):
        if self.state in ("rain", "storm"):
            return "rain"
        if self.state == "snow":
            return "snow"
        return "none"
    def set_weather(self, new, transition=3.0):
        if (new not in STATES or not math.isfinite(transition)
                or transition < 0 or transition > 60):
            return "ERR_INVALID_PARAMETER"
        if new == self.state:
            return "OK"
        self.changes.append((self.state, new))
        self.state = new
        self.target = dict(TARGETS[new])
        self.transition = transition
        if transition == 0:
            self.current = dict(self.target)
            self.transitioning = False
            self.finished.append(new)
        else:
            self.transitioning = True
        return "OK"
    def cycle(self, transition=3.0):
        nxt = STATES[(STATES.index(self.state) + 1) % len(STATES)]
        return self.set_weather(nxt, transition)
    def set_auto(self, enabled, interval=20.0):
        if (not math.isfinite(interval) or interval < 1
                or interval > 3600):
            return "ERR_INVALID_PARAMETER"
        if enabled and not self.auto:
            self.auto_timer = 0.0
        self.auto = enabled
        self.auto_interval = interval
        return "OK"
    def advance(self, delta):
        if not math.isfinite(delta) or delta < 0:
            return "ERR_INVALID_PARAMETER"
        if delta == 0:
            return "OK"
        if self.transitioning:
            done = True
            for name in PARAMS:
                speed = RANGES[name] / self.transition
                self.current[name] = move_toward(
                    self.current[name], self.target[name],
                    speed * delta)
                if self.current[name] != self.target[name]:
                    done = False
            if done:
                self.transitioning = False
                self.finished.append(self.state)
        if self.auto:
            self.auto_timer += delta
            while self.auto_timer >= self.auto_interval:
                self.auto_timer -= self.auto_interval
                self.cycle(min(3.0, self.auto_interval * 0.5))
        self.flash = move_toward(self.flash, 0.0, 4.0 * delta)
        if (self.state == "storm"
                and self.param("precipitation") > 0.7):
            self.lightning_timer -= delta
            while self.lightning_timer <= 0:
                self.strikes += 1
                self.flash = 1.0
                self.strike_events.append(self.strikes)
                self.lightning_timer += self.next_interval(
                    self.strikes)
        return "OK"

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "main.gd", "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_weather.py", "weather.gd"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name,
                    {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main.tscn"', t)
        # jump Space, cycle_weather W, toggle_auto T
        for code in (32, 87, 84):
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_rig_shape(self):
        r = (ROOT / "weather.gd").read_text()
        for s in ["extends Node2D", "signal weather_changed",
                  "signal transition_finished",
                  "signal lightning_struck", "func set_weather",
                  "func cycle_weather", "func set_auto_cycle",
                  "func advance", "func param",
                  "func precipitation_kind",
                  "func is_precipitating", "func status_text",
                  "TARGETS", "ERR_INVALID_PARAMETER",
                  "CPUParticles2D", '"Rain"', '"Snow"']:
            self.assertIn(s, r)
        m = (ROOT / "main.gd").read_text()
        for s in ["cycle_weather", "toggle_auto", "KEY_1",
                  "set_weather", "set_auto_cycle"]:
            self.assertIn(s, m)
        scene = (ROOT / "main.tscn").read_text()
        for s in ['name="Weather"', 'name="Player"',
                  'name="Floor"', 'name="HUD"']:
            self.assertIn(s, scene)
    def test_targets_sane(self):
        for state, params in TARGETS.items():
            self.assertEqual(sorted(params), sorted(PARAMS))
            for name, value in params.items():
                if name == "wind":
                    self.assertTrue(-1 <= value <= 1, state)
                else:
                    self.assertTrue(0 <= value <= 1, state)
        # Storm is the wettest/darkest/windiest; clear driest.
        self.assertEqual(max(TARGETS,
            key=lambda s: TARGETS[s]["precipitation"]), "storm")
        self.assertEqual(TARGETS["clear"]["precipitation"], 0.0)
        self.assertLess(TARGETS["snow"]["wind"], 0)

class Mirror(unittest.TestCase):
    def test_starts_clear(self):
        r = Rig()
        self.assertEqual(r.state, "clear")
        self.assertAlmostEqual(r.param("cloud_cover"), 0.05)
        self.assertEqual(r.kind(), "none")
        self.assertTrue(math.isnan(r.param("humidity")))
    def test_blend_halfway_and_finish(self):
        r = Rig()
        self.assertEqual(r.set_weather("rain", 2.0), "OK")
        self.assertEqual(r.changes, [("clear", "rain")])
        self.assertEqual(r.kind(), "rain")
        r.advance(1.0)
        # Speed is range/transition (0.5/s), so a 0.6 swing
        # is most of the way there at half time.
        self.assertAlmostEqual(r.param("precipitation"), 0.5)
        self.assertAlmostEqual(r.param("cloud_cover"), 0.55)
        self.assertAlmostEqual(r.param("wind"), 0.45)
        self.assertTrue(r.transitioning)
        self.assertEqual(r.finished, [])
        r.advance(1.0)
        self.assertFalse(r.transitioning)
        self.assertEqual(r.finished, ["rain"])
        for name in PARAMS:
            self.assertAlmostEqual(r.param(name),
                                   TARGETS["rain"][name])
    def test_snap_and_same_state_noop(self):
        r = Rig()
        r.set_weather("storm", 0.0)
        self.assertEqual(r.finished, ["storm"])
        self.assertAlmostEqual(r.param("precipitation"), 1.0)
        r.set_weather("storm", 2.0)
        self.assertEqual(len(r.changes), 1)
        self.assertEqual(len(r.finished), 1)
    def test_mid_transition_redirect(self):
        r = Rig()
        r.set_weather("storm", 10.0)
        r.advance(1.0)
        wet = r.param("precipitation")
        self.assertAlmostEqual(wet, 0.1)
        # Redirect to clear: blends back from current values,
        # never snaps, finishes as clear.
        r.set_weather("clear", 1.0)
        r.advance(0.05)
        self.assertLess(r.param("precipitation"), wet)
        r.advance(2.0)
        self.assertEqual(r.finished, ["clear"])
        self.assertAlmostEqual(r.param("precipitation"), 0.0)
    def test_cycle_wraps(self):
        r = Rig()
        seen = []
        for _ in range(5):
            r.cycle(0.0); seen.append(r.state)
        self.assertEqual(seen, ["cloudy", "rain", "storm",
                                "snow", "clear"])
    def test_lightning_deterministic(self):
        r = Rig()
        r.set_weather("storm", 0.0)
        r.advance(1.9)
        self.assertEqual(r.strike_events, [])
        r.advance(0.2)
        self.assertEqual(r.strike_events, [1])
        self.assertAlmostEqual(r.flash, 1.0)
        r.advance(0.1)
        self.assertAlmostEqual(r.flash, 0.6)
        r.advance(3.3)
        self.assertEqual(r.strike_events, [1, 2])
        # No lightning outside storm, even left running.
        r.set_weather("rain", 0.0)
        r.advance(30.0)
        self.assertEqual(r.strike_events, [1, 2])
        self.assertAlmostEqual(r.flash, 0.0)
    def test_lightning_waits_for_precip(self):
        r = Rig()
        # Slow blend into storm: precip crosses 0.7 at 7 s of
        # a 10 s transition; timer only runs after that.
        r.set_weather("storm", 10.0)
        r.advance(6.0)
        self.assertAlmostEqual(r.param("precipitation"), 0.6)
        self.assertEqual(r.strike_events, [])
        r.advance(4.0)  # precip 1.0; timer ran ~3 s > 2 s
        self.assertEqual(r.strike_events, [1])
    def test_auto_cycle(self):
        r = Rig()
        r.set_weather("cloudy", 0.0)
        self.assertEqual(r.set_auto(True, 5.0), "OK")
        r.advance(5.0); self.assertEqual(r.state, "rain")
        r.advance(5.0); self.assertEqual(r.state, "storm")
        r.set_auto(False)
        r.advance(30.0); self.assertEqual(r.state, "storm")
    def test_refusals_unchanged(self):
        r = Rig()
        r.set_weather("rain", 0.0)
        before = dict(r.current)
        for call in [lambda: r.set_weather("hail"),
                     lambda: r.set_weather("snow", -1.0),
                     lambda: r.set_weather("snow", 61.0),
                     lambda: r.set_weather("snow", float("nan")),
                     lambda: r.set_auto(True, 0.0),
                     lambda: r.set_auto(True, 3601.0),
                     lambda: r.advance(-1.0),
                     lambda: r.advance(float("inf"))]:
            self.assertEqual(call(), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.state, "rain")
        self.assertEqual(r.current, before)
        self.assertFalse(r.auto)
        self.assertEqual(len(r.changes), 1)

if __name__ == "__main__":
    unittest.main()
