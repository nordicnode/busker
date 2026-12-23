import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

AMBIENT = [(0.0, (0.16, 0.18, 0.32)), (5.0, (0.16, 0.18, 0.32)),
           (6.5, (0.85, 0.62, 0.52)), (8.0, (1, 1, 1)),
           (16.0, (1, 1, 1)), (17.5, (0.9, 0.6, 0.5)),
           (19.0, (0.16, 0.18, 0.32)), (24.0, (0.16, 0.18, 0.32))]
SKY = [(0.0, (0.35, 0.4, 0.7)), (5.0, (0.35, 0.4, 0.7)),
       (6.5, (1.0, 0.62, 0.42)), (8.0, (0.45, 0.75, 0.95)),
       (16.0, (0.45, 0.75, 0.95)), (17.5, (0.98, 0.55, 0.38)),
       (19.0, (0.35, 0.4, 0.7)), (24.0, (0.35, 0.4, 0.7))]

def stops_color(stops, hours):
    h = hours % 24.0
    for (h0, c0), (h1, c1) in zip(stops, stops[1:]):
        if h0 <= h <= h1:
            t = (h - h0) / (h1 - h0)
            return tuple(a + (b - a) * t for a, b in zip(c0, c1))
    return stops[-1][1]

class Rig:
    """Mirror of day_night.gd time/colour/arc math."""
    CENTER = (576.0, 560.0); RADIUS = (480.0, 440.0)
    def __init__(self):
        self.time = 10.0; self.day_length = 120.0
        self.speed = 1.0; self.paused = False; self.days = 0
        self.phase_events = []; self.day_events = []
        self._phase = self.phase_for(self.time)
    @staticmethod
    def phase_for(hours):
        h = hours % 24.0
        if h < 5: return "night"
        if h < 7: return "dawn"
        if h < 17: return "day"
        if h < 19: return "dusk"
        return "night"
    @staticmethod
    def daylight_for(hours):
        h = hours % 24.0
        if h < 5: return 0.0
        if h < 7: return (h - 5) / 2
        if h < 17: return 1.0
        if h < 19: return 1 - (h - 17) / 2
        return 0.0
    @classmethod
    def _arc(cls, progress):
        a = math.pi * progress
        return (cls.CENTER[0] - math.cos(a) * cls.RADIUS[0],
                cls.CENTER[1] - math.sin(a) * cls.RADIUS[1])
    @classmethod
    def sun_pos(cls, hours):
        return cls._arc(((hours % 24.0) - 6) / 12)
    @classmethod
    def moon_pos(cls, hours):
        return cls._arc(((hours - 18) % 24.0) / 12)
    def _check_phase(self):
        now = self.phase_for(self.time)
        if now != self._phase:
            self.phase_events.append((self._phase, now))
            self._phase = now
    def set_time(self, hours):
        if not math.isfinite(hours): return "ERR_INVALID_PARAMETER"
        self.time = hours % 24.0; self._check_phase(); return "OK"
    def advance(self, delta):
        if not math.isfinite(delta) or delta < 0:
            return "ERR_INVALID_PARAMETER"
        if self.paused or delta == 0 or self.speed == 0:
            return "OK"
        total = self.time + delta * self.speed * 24 / self.day_length
        whole = int(math.floor(total / 24))
        self.time = total % 24.0; self._check_phase()
        if whole > 0:
            self.days += whole; self.day_events.append(self.days)
        return "OK"
    def set_day_length(self, s):
        if not math.isfinite(s) or s < 1 or s > 86400:
            return "ERR_INVALID_PARAMETER"
        self.day_length = s; return "OK"
    def set_speed(self, m):
        if not math.isfinite(m) or m < 0 or m > 100:
            return "ERR_INVALID_PARAMETER"
        self.speed = m; return "OK"
    def clock(self):
        mins = int(self.time * 60) % 1440
        return "%02d:%02d" % (mins // 60, mins % 60)

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "day_night.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_daynight.py"]))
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
        # jump Space, advance_hour H, toggle_time T, cycle_speed F
        for code in (32, 72, 84, 70):
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_rig_shape(self):
        r = (ROOT / "day_night.gd").read_text()
        for s in ["extends Node2D", "signal phase_changed",
                  "signal day_passed", "func set_time",
                  "func advance", "func set_day_length",
                  "func set_speed", "func set_paused",
                  "func daylight", "func clock_text",
                  "AMBIENT_STOPS", "SKY_STOPS",
                  "ERR_INVALID_PARAMETER", "$Ambient", "$Sky",
                  "$Sun", "$Moon", "$Stars"]:
            self.assertIn(s, r)
        m = (ROOT / "main.gd").read_text()
        for s in ["advance_hour", "toggle_time", "cycle_speed",
                  "LampLight", "GradientTexture2D",
                  "1.0 - rig.daylight()"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_DAYNIGHT_PASS", e)
        self.assertIn("SAMPLE_DAYNIGHT_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="DayNight" type="Node2D"',
                  'name="Ambient" type="CanvasModulate"',
                  'parent="DayNight"',
                  'name="Sky" type="Polygon2D"',
                  'name="Stars" type="Node2D"',
                  'name="Sun" type="Polygon2D"',
                  'name="Moon" type="Polygon2D"',
                  'name="LampLight" type="PointLight2D"',
                  'name="Player" type="CharacterBody2D"',
                  'groups=["player"]',
                  'name="HUD" type="CanvasLayer"']:
            self.assertIn(s, t)
        for z in ("z_index = -30", "z_index = -25",
                  "z_index = -20", "z_index = -10"):
            self.assertIn(z, t)

class Mirror(unittest.TestCase):
    def test_phases(self):
        cases = [(0, "night"), (4.99, "night"), (5, "dawn"),
                 (6.99, "dawn"), (7, "day"), (16.99, "day"),
                 (17, "dusk"), (18.99, "dusk"), (19, "night"),
                 (23.99, "night"), (24, "night"), (30, "dawn")]
        for h, want in cases:
            self.assertEqual(Rig.phase_for(h), want, h)
    def test_daylight_ramps(self):
        self.assertEqual(Rig.daylight_for(0), 0.0)
        self.assertEqual(Rig.daylight_for(5), 0.0)
        self.assertAlmostEqual(Rig.daylight_for(6), 0.5)
        self.assertEqual(Rig.daylight_for(7), 1.0)
        self.assertEqual(Rig.daylight_for(12), 1.0)
        self.assertAlmostEqual(Rig.daylight_for(18), 0.5)
        self.assertEqual(Rig.daylight_for(19), 0.0)
    def test_ambient_stops_and_midpoint(self):
        self.assertEqual(stops_color(AMBIENT, 12), (1, 1, 1))
        self.assertEqual(stops_color(AMBIENT, 0), (0.16, 0.18, 0.32))
        self.assertEqual(stops_color(AMBIENT, 6.5), (0.85, 0.62, 0.52))
        mid = stops_color(AMBIENT, 5.75)  # halfway night->dawn
        self.assertAlmostEqual(mid[0], 0.505)
        self.assertAlmostEqual(mid[1], 0.40)
        self.assertAlmostEqual(mid[2], 0.42)
        # Wrap seamless: just before midnight = midnight.
        self.assertEqual(stops_color(AMBIENT, 23.999),
                         stops_color(AMBIENT, 0))
    def test_sky_stops(self):
        self.assertEqual(stops_color(SKY, 12), (0.45, 0.75, 0.95))
        self.assertEqual(stops_color(SKY, 6.5), (1.0, 0.62, 0.42))
        self.assertEqual(stops_color(SKY, 0), (0.35, 0.4, 0.7))
    def test_sun_arc(self):
        self.assertEqual(Rig.sun_pos(6), (96.0, 560.0))
        x, y = Rig.sun_pos(12)
        self.assertAlmostEqual(x, 576.0); self.assertAlmostEqual(y, 120.0)
        x, y = Rig.sun_pos(18)
        self.assertAlmostEqual(x, 1056.0); self.assertAlmostEqual(y, 560.0)
        # Morning sun is left of centre and above the horizon.
        x, y = Rig.sun_pos(9)
        self.assertLess(x, 576.0); self.assertLess(y, 560.0)
    def test_moon_arc_opposite(self):
        x, y = Rig.moon_pos(0)
        self.assertAlmostEqual(x, 576.0); self.assertAlmostEqual(y, 120.0)
        self.assertEqual(Rig.moon_pos(18), (96.0, 560.0))
        x, y = Rig.moon_pos(21)
        self.assertLess(x, 576.0); self.assertLess(y, 560.0)
    def test_advance_and_wrap_counts_day(self):
        r = Rig()  # 10:00, 120 s/day -> 5 s = 1 h
        self.assertEqual(r.advance(5), "OK")
        self.assertAlmostEqual(r.time, 11.0)
        self.assertEqual(r.days, 0)
        r.set_time(23.0)
        self.assertEqual(r.advance(10), "OK")  # +2 h over midnight
        self.assertAlmostEqual(r.time, 1.0)
        self.assertEqual(r.days, 1)
        self.assertEqual(r.day_events, [1])
        self.assertEqual(r.advance(240), "OK")  # two whole days
        self.assertAlmostEqual(r.time, 1.0)
        self.assertEqual(r.days, 3)
    def test_set_time_scrubs_without_counting(self):
        r = Rig()
        self.assertEqual(r.set_time(25.5), "OK")
        self.assertAlmostEqual(r.time, 1.5)
        self.assertEqual(r.days, 0)
        self.assertEqual(r.set_time(-1), "OK")
        self.assertAlmostEqual(r.time, 23.0)
        self.assertEqual(r.days, 0)
    def test_phase_changed_once_per_change(self):
        r = Rig()  # day
        r.set_time(18.0); r.set_time(18.5); r.set_time(20.0)
        r.set_time(6.0)
        self.assertEqual(r.phase_events,
            [("day", "dusk"), ("dusk", "night"), ("night", "dawn")])
    def test_pause_and_speed(self):
        r = Rig(); r.paused = True
        self.assertEqual(r.advance(60), "OK")
        self.assertAlmostEqual(r.time, 10.0)
        r.paused = False; r.set_speed(60.0)
        self.assertEqual(r.advance(1), "OK")  # 60x: 1 s = 12 h
        self.assertAlmostEqual(r.time, 22.0)
        r.set_speed(0.0)
        self.assertEqual(r.advance(60), "OK")
        self.assertAlmostEqual(r.time, 22.0)
    def test_refusals_unchanged(self):
        r = Rig(); r.set_time(12.0)
        for bad in (math.nan, math.inf, -math.inf):
            self.assertEqual(r.set_time(bad), "ERR_INVALID_PARAMETER")
            self.assertEqual(r.advance(bad), "ERR_INVALID_PARAMETER")
            self.assertEqual(r.set_day_length(bad),
                             "ERR_INVALID_PARAMETER")
            self.assertEqual(r.set_speed(bad), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.advance(-1), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.set_day_length(0), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.set_day_length(86401),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(r.set_speed(-1), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.set_speed(101), "ERR_INVALID_PARAMETER")
        self.assertAlmostEqual(r.time, 12.0)
        self.assertEqual(r.day_length, 120.0)
        self.assertEqual(r.speed, 1.0)
        self.assertEqual(r.days, 0)
    def test_clock_text(self):
        r = Rig()
        r.set_time(10.5); self.assertEqual(r.clock(), "10:30")
        r.set_time(0); self.assertEqual(r.clock(), "00:00")
        r.set_time(23.999); self.assertEqual(r.clock(), "23:59")
        r.set_time(6.25); self.assertEqual(r.clock(), "06:15")

if __name__ == "__main__":
    unittest.main()
