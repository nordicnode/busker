import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
VIEW_RANGE, HALF_ANGLE = 260.0, 40.0
PROXIMITY, TOUCH = 36.0, 24.0
SUSPICIOUS_AT, ALERT_AT = 35.0, 100.0
WAYPOINTS = [(200.0, 160.0), (952.0, 160.0),
             (952.0, 488.0), (200.0, 488.0)]


def dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def angle_diff(a, b):
    d = (a - b + 180.0) % 360.0
    return d - 180.0


class Stealth:
    def __init__(self):
        self.state = "patrol"
        self.waypoints = list(WAYPOINTS)
        self.index = 1
        self.pos = self.waypoints[0]
        self.facing = math.degrees(math.atan2(
            self.waypoints[1][1] - self.pos[1],
            self.waypoints[1][0] - self.pos[0]))
        self.awareness = 0.0
        self.stimulus = (0.0, 0.0)
        self.last_seen = (0.0, 0.0)
        self.has_last_seen = False
        self.scan_left = 0.0
        self.lose_left = 0.0
        self.alerted = False
        self.spotted = 0
        self.caught_count = 0
        self.ghosts = 0
        self.log = []

    def eff_range(self, crouched, light):
        r = VIEW_RANGE * (0.55 + 0.45 * light)
        return r * 0.65 if crouched else r

    def can_see(self, p, los, crouched, light):
        if not los or not all(map(math.isfinite, p)) \
                or not math.isfinite(light) \
                or light < 0.0 or light > 1.0:
            return False
        d = dist(self.pos, p)
        if d > self.eff_range(crouched, light):
            return False
        if d <= PROXIMITY:
            return True
        to_p = math.degrees(math.atan2(
            p[1] - self.pos[1], p[0] - self.pos[0]))
        return abs(angle_diff(to_p, self.facing)) \
            <= HALF_ANGLE

    def rate(self, p, crouched, light):
        r = self.eff_range(crouched, light)
        rate = 15.0 + 55.0 * max(0.0, min(1.0,
            1.0 - dist(self.pos, p) / r))
        rate *= 0.5 + 0.5 * light
        return rate * 0.6 if crouched else rate

    def _set(self, nxt):
        if self.state != nxt:
            self.state = nxt
            self.log.append("state:" + nxt)

    def report_noise(self, p, radius):
        if not all(map(math.isfinite, p)) \
                or not math.isfinite(radius) or radius <= 0:
            return INVALID_PARAMETER
        if self.state == "caught":
            return UNAVAILABLE
        if dist(self.pos, p) > radius \
                or self.state == "alert":
            return OK
        self.stimulus = p
        self.scan_left = 0.0
        self.awareness = max(self.awareness, 60.0)
        self.log.append("noise")
        if self.state not in ("suspicious", "search"):
            self._set("suspicious")
        return OK

    def advance(self, delta, p, los, crouched, light):
        if not math.isfinite(delta) or delta < 0 \
                or not all(map(math.isfinite, p)) \
                or not math.isfinite(light) \
                or light < 0.0 or light > 1.0:
            return INVALID_PARAMETER
        if self.state == "caught":
            return OK
        if self.can_see(p, los, crouched, light):
            self.last_seen = p
            self.has_last_seen = True
            self.stimulus = p
            self.lose_left = 0.0
            if self.state == "alert":
                self.awareness = ALERT_AT
            else:
                self.awareness = min(ALERT_AT,
                    self.awareness
                    + self.rate(p, crouched, light) * delta)
                if self.awareness >= ALERT_AT:
                    self.awareness = ALERT_AT
                    self.lose_left = 0.0
                    self.scan_left = 0.0
                    self.alerted = True
                    self.spotted += 1
                    self._set("alert")
                    self.log.append("spotted")
                elif self.awareness >= SUSPICIOUS_AT \
                        and self.state not in (
                            "suspicious", "search"):
                    self.scan_left = 0.0
                    self._set("suspicious")
        else:
            if self.state == "alert":
                self.lose_left += delta
                if self.lose_left >= 3.0:
                    self.scan_left = 0.0
                    self._set("search")
                    self.log.append("lost")
            elif self.state == "suspicious":
                self.awareness = max(0.0,
                    self.awareness - 6.0 * delta)
            elif self.state in ("patrol", "return"):
                self.awareness = max(0.0,
                    self.awareness - 10.0 * delta)
        self._move(delta)
        if dist(self.pos, p) <= TOUCH:
            self.caught_count += 1
            self._set("caught")
            self.log.append("caught")
        return OK

    def _scan(self, delta):
        self.scan_left -= delta
        self.facing = (self.facing + 120.0 * delta) % 360.0

    def _step(self, target, speed, delta):
        d = dist(self.pos, target)
        step = speed * delta
        if d <= step:
            if d > 0:
                self.facing = math.degrees(math.atan2(
                    target[1] - self.pos[1],
                    target[0] - self.pos[0]))
            self.pos = target
            return True
        ux = (target[0] - self.pos[0]) / d
        uy = (target[1] - self.pos[1]) / d
        self.pos = (self.pos[0] + ux * step,
                    self.pos[1] + uy * step)
        self.facing = math.degrees(math.atan2(uy, ux))
        return False

    def _move(self, delta):
        if self.state == "patrol":
            if self._step(self.waypoints[self.index],
                          70.0, delta):
                self.index = (self.index + 1) \
                    % len(self.waypoints)
        elif self.state == "suspicious":
            if self.scan_left > 0:
                self._scan(delta)
                if self.scan_left <= 0:
                    self.awareness = min(self.awareness, 30.0)
                    self._set("return")
            elif dist(self.pos, self.stimulus) <= 12.0:
                self.scan_left = 2.0
            else:
                self._step(self.stimulus, 95.0, delta)
        elif self.state == "alert":
            self._step(self.last_seen, 150.0, delta)
        elif self.state == "search":
            if self.scan_left > 0:
                self._scan(delta)
                if self.scan_left <= 0:
                    self.awareness = 30.0
                    self._set("return")
            elif dist(self.pos, self.last_seen) <= 12.0:
                self.scan_left = 4.0
            else:
                self._step(self.last_seen, 95.0, delta)
        elif self.state == "return":
            nearest = min(range(len(self.waypoints)),
                key=lambda i: dist(self.pos,
                                   self.waypoints[i]))
            if self._step(self.waypoints[nearest],
                          95.0, delta):
                self.index = (nearest + 1) \
                    % len(self.waypoints)
                self._set("patrol")

    def finish_run(self):
        ghost = not self.alerted
        if ghost:
            self.ghosts += 1
        return ghost

    def reset(self):
        self.state = "patrol"
        self.pos = self.waypoints[0]
        self.index = 1 % len(self.waypoints)
        self.facing = math.degrees(math.atan2(
            self.waypoints[self.index][1] - self.pos[1],
            self.waypoints[self.index][0] - self.pos[0]))
        self.awareness = 0.0
        self.has_last_seen = False
        self.scan_left = 0.0
        self.lose_left = 0.0
        self.alerted = False


FAR = (90.0, 600.0)  # unseen: out of range


def run(guard, seconds, p=FAR, los=False,
        crouched=False, light=1.0, step=0.1):
    for _ in range(round(seconds / step)):
        guard.advance(step, p, los, crouched, light)


def alert_guard(guard):
    # Player flees east keeping 130 px ahead, lit, seen.
    for _ in range(200):
        if guard.state == "alert":
            return
        guard.advance(0.05,
                      (guard.pos[0] + 130.0, guard.pos[1]),
                      True, False, 1.0)
    raise AssertionError("never alerted: " + guard.state)


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "project.godot", "stealth.gd",
            "tests/engine_test.gd",
            "tests/test_sample_stealth.py"])
        for name in files:
            data = (ROOT / name).read_bytes()
            self.assertNotIn(b"\r\n", data, name)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"))
            self.assertNotIn(b"uid" + b"://", data, name)
            for trap in (b"." + b"env", b"sec" + b"ret",
                         b"api" + b"_key",
                         b"pass" + b"word"):
                self.assertNotIn(trap, data.lower(), name)

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("crouch={", text)
        self.assertIn('"physical_keycode":67', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)
        self.assertIn('run/main_scene="res://main.tscn"',
                      text)

    def test_source_shape_and_constants(self):
        src = (ROOT / "stealth.gd").read_text()
        self.assertIn("extends RefCounted", src)
        for token in ("VIEW_RANGE := 260.0",
                      "VIEW_HALF_ANGLE := 40.0",
                      "SUSPICIOUS_AT := 35.0",
                      "NOISE_AWARENESS := 60.0",
                      "signal spotted",
                      "signal caught",
                      "func report_noise",
                      "func finish_run",
                      "ERR_INVALID_DATA",
                      "load_records"):
            self.assertIn(token, src)
        for banned in ("randf", "RandomNumberGenerator",
                       "HTTPRequest", "create_server"):
            self.assertNotIn(banned, src)
        engine = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_STEALTH_PASS", engine)
        self.assertIn("SAMPLE_STEALTH_FAIL", engine)


class MirrorTests(unittest.TestCase):
    def test_defaults_and_patrol(self):
        g = Stealth()
        self.assertEqual(g.state, "patrol")
        self.assertEqual(g.pos, (200.0, 160.0))
        self.assertEqual(g.facing, 0.0)
        self.assertEqual(g.awareness, 0.0)
        run(g, 1.0)
        self.assertAlmostEqual(g.pos[0], 270.0)
        self.assertEqual(g.pos[1], 160.0)

    def test_can_see_cone_range_los(self):
        g = Stealth()  # at (200,160) facing east
        self.assertTrue(g.can_see((400, 160), True,
                                  False, 1.0))
        self.assertFalse(g.can_see((400, 160), False,
                                   False, 1.0))
        self.assertFalse(g.can_see((100, 160), True,
                                   False, 1.0))  # behind
        self.assertFalse(g.can_see((500, 160), True,
                                   False, 1.0))  # range
        # 30 deg off-axis inside, 50 deg outside cone.
        p30 = (200 + 150 * math.cos(math.radians(30)),
               160 + 150 * math.sin(math.radians(30)))
        p50 = (200 + 150 * math.cos(math.radians(50)),
               160 + 150 * math.sin(math.radians(50)))
        self.assertTrue(g.can_see(p30, True, False, 1.0))
        self.assertFalse(g.can_see(p50, True, False, 1.0))
        # Proximity sense ignores facing, not walls.
        self.assertTrue(g.can_see((170, 160), True,
                                  False, 1.0))
        self.assertFalse(g.can_see((170, 160), False,
                                   False, 1.0))

    def test_crouch_and_shadow_shrink_range(self):
        g = Stealth()
        self.assertAlmostEqual(g.eff_range(False, 1.0),
                               260.0)
        self.assertAlmostEqual(g.eff_range(True, 1.0),
                               169.0)
        self.assertAlmostEqual(g.eff_range(False, 0.0),
                               143.0)
        self.assertTrue(g.can_see((400, 160), True,
                                  False, 1.0))
        self.assertFalse(g.can_see((400, 160), True,
                                   True, 1.0))
        self.assertFalse(g.can_see((400, 160), True,
                                   False, 0.2))
        self.assertLess(g.rate((300, 160), True, 1.0),
                        g.rate((300, 160), False, 1.0))
        self.assertLess(g.rate((300, 160), False, 0.2),
                        g.rate((300, 160), False, 1.0))

    def test_awareness_suspicious_then_alert(self):
        g = Stealth()
        run(g, 0.5, (330.0, 160.0), True)
        self.assertGreater(g.awareness, 0.0)
        self.assertLess(g.awareness, 35.0)
        alert_guard(g)
        self.assertEqual(g.state, "alert")
        self.assertEqual(g.spotted, 1)
        self.assertTrue(g.alerted)
        self.assertEqual(g.log.count("spotted"), 1)
        self.assertEqual(g.awareness, 100.0)

    def test_awareness_decays_unseen(self):
        g = Stealth()
        run(g, 0.5, (330.0, 160.0), True)
        before = g.awareness
        run(g, 1.0)  # unseen patrol decay 10/s
        self.assertAlmostEqual(g.awareness,
                               max(0.0, before - 10.0),
                               places=5)

    def test_noise_investigates_never_alerts(self):
        g = Stealth()
        self.assertEqual(g.report_noise((600, 160), 90.0),
                         OK)  # out of earshot
        self.assertEqual(g.state, "patrol")
        self.assertEqual(g.awareness, 0.0)
        self.assertEqual(g.report_noise((280, 160), 90.0),
                         OK)
        self.assertEqual(g.state, "suspicious")
        self.assertEqual(g.awareness, 60.0)
        self.assertEqual(g.spotted, 0)
        run(g, 6.0)  # walk there, scan, give up
        self.assertIn(g.state, ("return", "patrol"))
        self.assertLessEqual(g.awareness, 30.0)
        run(g, 8.0)
        self.assertEqual(g.state, "patrol")

    def test_lose_search_return_patrol(self):
        g = Stealth()
        alert_guard(g)
        run(g, 2.0)  # unseen, not yet lost
        self.assertEqual(g.state, "alert")
        run(g, 1.5)
        self.assertEqual(g.state, "search")
        self.assertIn("lost", g.log)
        run(g, 12.0)
        self.assertEqual(g.state, "patrol")
        self.assertLess(g.awareness, 35.0)

    def test_respot_during_search(self):
        g = Stealth()
        alert_guard(g)
        run(g, 3.5)
        self.assertEqual(g.state, "search")
        # Step into the cone again: instant re-alert.
        ahead = (g.pos[0] + 100 * math.cos(
                     math.radians(g.facing)),
                 g.pos[1] + 100 * math.sin(
                     math.radians(g.facing)))
        run(g, 0.2, ahead, True)
        self.assertEqual(g.state, "alert")
        self.assertEqual(g.spotted, 2)

    def test_touch_is_caught_any_state(self):
        g = Stealth()
        self.assertEqual(
            g.advance(0.1, (215.0, 160.0), False,
                      False, 1.0), OK)
        self.assertEqual(g.state, "caught")
        self.assertEqual(g.caught_count, 1)
        run(g, 1.0)
        self.assertEqual(g.caught_count, 1)
        self.assertEqual(g.report_noise((210, 160), 90.0),
                         UNAVAILABLE)
        g.reset()
        self.assertEqual(g.state, "patrol")
        self.assertEqual(g.caught_count, 1)  # records kept

    def test_refusals_unchanged(self):
        g = Stealth()
        run(g, 0.5)
        snap = (g.state, g.pos, g.facing, g.awareness,
                list(g.log))
        for args in [(-0.1, FAR, False, False, 1.0),
                     (float("nan"), FAR, False, False, 1.0),
                     (0.1, (float("inf"), 0), False,
                      False, 1.0),
                     (0.1, FAR, False, False, 1.5),
                     (0.1, FAR, False, False, -0.1)]:
            self.assertEqual(g.advance(*args),
                             INVALID_PARAMETER)
        self.assertEqual(g.report_noise((0, 0), 0.0),
                         INVALID_PARAMETER)
        self.assertEqual(g.report_noise((0, 0), -5.0),
                         INVALID_PARAMETER)
        self.assertEqual(
            (g.state, g.pos, g.facing, g.awareness, g.log),
            snap)

    def test_ghost_finish_and_records(self):
        g = Stealth()
        self.assertTrue(g.finish_run())
        self.assertEqual(g.ghosts, 1)
        alert_guard(g)
        self.assertFalse(g.finish_run())
        self.assertEqual(g.ghosts, 1)
        g.reset()
        self.assertFalse(g.alerted)
        self.assertTrue(g.finish_run())
        self.assertEqual(g.ghosts, 2)
        self.assertEqual(g.spotted, 1)


if __name__ == "__main__":
    unittest.main()
