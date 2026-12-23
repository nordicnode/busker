import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID_DATA, INVALID_PARAMETER = 0, 30, 31
MAX_F, MAX_R = 420.0, 140.0
SURFACES = {"road": 1.0, "gravel": 0.55, "ice": 0.25}


def wrap180(a):
    return (a + 180.0) % 360.0 - 180.0


def move_toward(v, target, step):
    if abs(target - v) <= step:
        return target
    return v + math.copysign(step, target - v)


class Vehicle:
    """Python mirror of vehicle.gd; keep formulas in sync."""

    def __init__(self):
        self.pos = (576.0, 520.0)
        self.heading = -90.0
        self.vel = (0.0, 0.0)
        self.fuel = 100.0
        self.latched = False
        self.surface = "road"
        self.steer_angle = 0.0
        self.skidding = False
        self.skid_time = 0.0
        self.gear = "N"
        self.odometer = 0.0
        self.top = 0.0
        self.total = 0.0
        self.best_drift = 0.0
        self.log = []

    def fwd(self):
        r = math.radians(self.heading)
        return (math.cos(r), math.sin(r))

    def right(self):
        r = math.radians(self.heading)
        return (-math.sin(r), math.cos(r))

    def speed(self):
        f = self.fwd()
        return self.vel[0] * f[0] + self.vel[1] * f[1]

    def lateral(self):
        r = self.right()
        return self.vel[0] * r[0] + self.vel[1] * r[1]

    def kmh(self):
        return abs(self.speed()) * 0.36

    def gear_for(self, s):
        if s < -5.0:
            return "R"
        if s <= 5.0:
            return "N"
        for i, lim in enumerate([70.0, 140.0, 230.0, 330.0]):
            if s < lim:
                return str(i + 1)
        return "5"

    def set_surface(self, name):
        if name not in SURFACES:
            return INVALID_PARAMETER
        self.surface = name
        return OK

    def refuel(self, amount):
        if not math.isfinite(amount) or amount <= 0:
            return INVALID_PARAMETER
        self.fuel = min(100.0, self.fuel + amount)
        if self.fuel > 0:
            self.latched = False
        return OK

    def _end_skid(self):
        if self.skidding:
            self.skidding = False
            self.log.append("skid_ended")
        self.skid_time = 0.0

    def _update_gear(self):
        g = self.gear_for(self.speed())
        if g != self.gear:
            self.gear = g
            self.log.append("gear:" + g)

    def place(self, pos, heading):
        if not all(map(math.isfinite, pos)) \
                or not math.isfinite(heading):
            return INVALID_PARAMETER
        self._end_skid()
        self.pos = pos
        self.heading = wrap180(heading)
        self.vel = (0.0, 0.0)
        self.steer_angle = 0.0
        self._update_gear()
        return OK

    def reset(self):
        self.place((576.0, 520.0), -90.0)
        self.fuel = 100.0
        self.latched = False
        self.surface = "road"
        self.odometer = 0.0

    def advance(self, delta, throttle, steer, handbrake):
        if not math.isfinite(delta) or delta < 0 \
                or not math.isfinite(throttle) \
                or not -1.0 <= throttle <= 1.0 \
                or not math.isfinite(steer) \
                or not -1.0 <= steer <= 1.0:
            return INVALID_PARAMETER
        if delta == 0:
            return OK
        steps = math.ceil(delta / (1.0 / 60.0))
        h = delta / steps
        for _ in range(steps):
            self._step(h, throttle, steer, handbrake)
        return OK

    def _step(self, h, throttle, steer, handbrake):
        g = SURFACES[self.surface]
        s = self.speed()
        limit = 34.0 / (1.0 + abs(s) / 180.0)
        self.steer_angle = steer * limit
        turn = math.degrees(s / 64.0
            * math.tan(math.radians(self.steer_angle)))
        self.heading = wrap180(self.heading + turn * h)
        s = self.speed()
        lat = self.lateral()
        traction = 0.45 + 0.55 * g
        if throttle != 0 and self.fuel > 0:
            if throttle * s < -5.0:
                accel = throttle * 560.0 * traction
            else:
                cap = MAX_F if throttle > 0 else MAX_R
                taper = max(0.0, min(1.0,
                    1.0 - throttle * s / cap))
                accel = throttle * 280.0 * traction * taper
            s += accel * h
            self.fuel = max(0.0, self.fuel
                - (0.15 + 0.85 * abs(throttle)) * h)
            if self.fuel == 0 and not self.latched:
                self.latched = True
                self.log.append("fuel_empty")
        elif throttle == 0:
            s = move_toward(s, 0.0, 60.0 * h)
        if handbrake:
            s = move_toward(s, 0.0,
                380.0 * (0.4 + 0.6 * g) * h)
        s -= s * abs(s) * 0.00025 * h
        s = max(-MAX_R, min(MAX_F, s))
        lat *= math.exp(-(1.4 if handbrake else 9.0) * g * h)
        f, r = self.fwd(), self.right()
        self.vel = (f[0] * s + r[0] * lat,
                    f[1] * s + r[1] * lat)
        self.pos = (self.pos[0] + self.vel[0] * h,
                    self.pos[1] + self.vel[1] * h)
        dist = math.hypot(*self.vel) * h * 0.1
        self.odometer += dist
        self.total += dist
        self.top = max(self.top, self.kmh())
        now = abs(lat) > 55.0 or (handbrake and abs(s) > 80.0)
        if now:
            if not self.skidding:
                self.skidding = True
                self.skid_time = 0.0
                self.log.append("skid_started")
            self.skid_time += h
            self.best_drift = max(self.best_drift,
                                  self.skid_time)
        elif self.skidding:
            self._end_skid()
        self._update_gear()

    def drive(self, seconds, throttle=1.0, steer=0.0,
              handbrake=False):
        for _ in range(int(round(seconds / 0.1))):
            assert self.advance(0.1, throttle, steer,
                                handbrake) == OK


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_vehicle.py", "vehicle.gd"])
        for rel in found:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            text = data.decode("utf-8")
            traps = ("uid" + "://", "." + "env",
                     "sec" + "ret", "TO" + "DO",
                     "FIX" + "ME")
            for trap in traps:
                self.assertNotIn(trap, text, rel + trap)

    def test_project_inputmap_no_autoload(self):
        proj = read("project.godot")
        self.assertIn("config_version=5", proj)
        self.assertIn("handbrake={", proj)
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn('run/main_scene="res://main.tscn"', proj)

    def test_source_shape_and_constants(self):
        src = read("vehicle.gd")
        self.assertIn("extends RefCounted", src)
        for token in ("MAX_FORWARD := 420.0",
                "MAX_REVERSE := 140.0",
                "STEER_MAX_DEG := 34.0",
                '"road": 1.0, "gravel": 0.55, "ice": 0.25',
                "signal skid_started",
                "signal fuel_empty",
                "signal gear_changed",
                "ERR_INVALID_PARAMETER",
                "ERR_FILE_NOT_FOUND",
                "ERR_INVALID_DATA",
                "SAMPLE_VEHICLE_PASS"):
            if token.startswith("SAMPLE"):
                self.assertIn(token, read("tests/engine_test.gd"))
            else:
                self.assertIn(token, src)
        for bad in ("randf", "randi", "HTTPRequest",
                "PhysicsBody", "move_and_slide"):
            self.assertNotIn(bad, src)
        main = read("main.gd")
        self.assertIn('Input.is_action_pressed("handbrake")',
                      main)
        self.assertIn("user://vehicle.cfg", main)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        car = Vehicle()
        self.assertEqual(car.pos, (576.0, 520.0))
        self.assertEqual(car.heading, -90.0)
        self.assertEqual(car.gear, "N")
        self.assertEqual(car.fuel, 100.0)
        self.assertEqual(car.surface, "road")
        self.assertFalse(car.skidding)

    def test_accelerate_gear_and_top_speed(self):
        car = Vehicle()
        car.drive(1.0)
        self.assertGreater(car.speed(), 200.0)
        self.assertIn(car.gear, ("3", "4"))
        car.drive(9.0)
        self.assertLessEqual(car.speed(), MAX_F)
        self.assertGreater(car.speed(), 360.0)  # taper+drag cap
        self.assertEqual(car.gear, "5")
        self.assertGreater(car.top, 130.0)
        self.assertLess(car.pos[1], 520.0)  # drove north
        self.assertGreater(car.odometer, 100.0)

    def test_brake_then_reverse(self):
        car = Vehicle()
        car.drive(2.0)
        fast = car.speed()
        car.drive(0.5, throttle=-1.0)
        self.assertLess(car.speed(), fast - 150.0)
        car.drive(3.0, throttle=-1.0)
        self.assertLess(car.speed(), -100.0)
        self.assertGreaterEqual(car.speed(), -MAX_R)
        self.assertEqual(car.gear, "R")

    def test_coast_and_handbrake_stop(self):
        car = Vehicle()
        car.drive(2.0)
        v = car.speed()
        car.drive(1.0, throttle=0.0)
        self.assertLess(car.speed(), v)
        self.assertGreater(car.speed(), 0.0)
        car.drive(2.0, throttle=0.0, handbrake=True)
        self.assertAlmostEqual(car.speed(), 0.0, places=6)
        self.assertEqual(car.gear, "N")

    def test_steering_needs_motion_and_flips_reverse(self):
        car = Vehicle()
        car.drive(1.0, throttle=0.0, steer=1.0)
        self.assertEqual(car.heading, -90.0)  # parked
        car.drive(1.5, steer=1.0)
        self.assertGreater(car.heading, -60.0)  # turned right
        car2 = Vehicle()
        car2.drive(2.0, throttle=-1.0, steer=1.0)
        self.assertLess(car2.heading, -90.0)  # reverse flips

    def test_speed_sensitive_steer_limit(self):
        slow, fast = Vehicle(), Vehicle()
        slow.drive(0.2, steer=1.0)
        fast.drive(6.0)
        fast.drive(0.1, steer=1.0)
        self.assertGreater(slow.steer_angle, 25.0)
        self.assertLess(fast.steer_angle, 15.0)

    def test_handbrake_drift_and_skid_signals(self):
        car = Vehicle()
        car.drive(3.0)
        car.drive(1.0, steer=1.0, handbrake=True)
        self.assertTrue(car.skidding)
        self.assertIn("skid_started", car.log)
        self.assertGreater(abs(car.lateral()), 20.0)
        car.drive(3.0, throttle=0.0)
        self.assertFalse(car.skidding)
        self.assertIn("skid_ended", car.log)
        self.assertGreater(car.best_drift, 0.3)

    def test_surface_grip_ice_slides_more(self):
        cars = {}
        for name in ("road", "ice"):
            car = Vehicle()
            car.drive(3.0)
            car.set_surface(name)
            car.drive(0.8, steer=1.0, handbrake=True)
            cars[name] = car
        self.assertGreater(abs(cars["ice"].lateral()),
                           abs(cars["road"].lateral()))
        # Ice also accelerates slower from rest.
        slow = {}
        for name in ("road", "gravel", "ice"):
            car = Vehicle()
            car.set_surface(name)
            car.drive(1.0)
            slow[name] = car.speed()
        self.assertGreater(slow["road"], slow["gravel"])
        self.assertGreater(slow["gravel"], slow["ice"])

    def test_fuel_empty_and_refuel(self):
        car = Vehicle()
        car.fuel = 0.5
        car.drive(2.0)
        self.assertEqual(car.fuel, 0.0)
        self.assertEqual(car.log.count("fuel_empty"), 1)
        v = car.speed()
        car.drive(1.0)  # no engine, only drag
        self.assertLess(car.speed(), v)
        self.assertEqual(car.refuel(0.0), INVALID_PARAMETER)
        self.assertEqual(car.refuel(float("nan")),
                         INVALID_PARAMETER)
        self.assertEqual(car.refuel(250.0), OK)
        self.assertEqual(car.fuel, 100.0)  # capped
        car.fuel = 0.1
        car.drive(1.0)
        self.assertEqual(car.log.count("fuel_empty"), 2)

    def test_refusals_unchanged(self):
        car = Vehicle()
        car.drive(1.0)
        snap = (car.pos, car.heading, car.vel, car.fuel,
                car.surface, list(car.log))
        for args in [(-0.1, 1.0, 0.0, False),
                (float("nan"), 1.0, 0.0, False),
                (0.1, 1.5, 0.0, False),
                (0.1, 0.0, -2.0, False),
                (0.1, float("inf"), 0.0, False)]:
            self.assertEqual(car.advance(*args),
                             INVALID_PARAMETER)
        self.assertEqual(car.set_surface("mud"),
                         INVALID_PARAMETER)
        self.assertEqual(car.place((float("nan"), 0.0), 0.0),
                         INVALID_PARAMETER)
        self.assertEqual((car.pos, car.heading, car.vel,
                          car.fuel, car.surface, car.log),
                         snap)
        self.assertEqual(car.advance(0.0, 1.0, 1.0, True), OK)
        self.assertEqual(car.pos, snap[0])

    def test_place_and_reset_keep_records(self):
        car = Vehicle()
        car.drive(4.0)
        top, total = car.top, car.total
        self.assertEqual(car.place((100.0, 100.0), 270.0), OK)
        self.assertEqual(car.heading, -90.0)  # wrapped
        self.assertEqual(car.speed(), 0.0)
        car.reset()
        self.assertEqual(car.pos, (576.0, 520.0))
        self.assertEqual(car.fuel, 100.0)
        self.assertEqual(car.odometer, 0.0)
        self.assertEqual(car.top, top)
        self.assertEqual(car.total, total)

    def test_gear_bands(self):
        car = Vehicle()
        for s, want in [(-50.0, "R"), (0.0, "N"), (5.0, "N"),
                (6.0, "1"), (69.0, "1"), (70.0, "2"),
                (140.0, "3"), (230.0, "4"), (330.0, "5"),
                (420.0, "5")]:
            self.assertEqual(car.gear_for(s), want, s)

    def test_records_validation_rules(self):
        # Mirror of load_records rules in vehicle.gd.
        def valid(top, dist, drift):
            for v in (top, dist, drift):
                if not isinstance(v, (int, float)) \
                        or isinstance(v, bool):
                    return False
                if not math.isfinite(v) or v < 0:
                    return False
            return top <= MAX_F * 0.36 + 0.001 \
                and drift <= 3600.0
        self.assertTrue(valid(151.2, 1000.0, 3.5))
        self.assertTrue(valid(0, 0, 0))
        for bad in [(-1.0, 0.0, 0.0), (200.0, 0.0, 0.0),
                (0.0, -5.0, 0.0), (0.0, 0.0, 9999.0),
                ("fast", 0.0, 0.0), (True, 0.0, 0.0),
                (float("nan"), 0.0, 0.0)]:
            self.assertFalse(valid(*bad), bad)
        src = read("vehicle.gd")
        self.assertIn('PackedStringArray(["records"])', src)
        self.assertIn('"best_drift_s"', src)


if __name__ == "__main__":
    unittest.main()
