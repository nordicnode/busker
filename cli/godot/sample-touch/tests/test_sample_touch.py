import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, UNAVAILABLE, NOT_FOUND, INVALID_DATA = 0, 1, 2, 3, 4
MODES = ["dynamic", "fixed"]
FIXED_BASE = (180.0, 468.0)
RADIUS = 90.0
BUTTONS = {"jump": ((972.0, 468.0), 70.0),
           "dash": ((842.0, 538.0), 55.0),
           "pause": ((1072.0, 80.0), 45.0)}


def dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


class Touch:
    def __init__(self):
        self.mode = "dynamic"
        self.hundredths = 15
        self.opacity = 60
        self.shown = True
        self.touches = {}
        self.joy_index = -1
        self.joy_base = FIXED_BASE
        self.held = {}
        self.events = []

    def deadzone(self):
        return self.hundredths / 100.0

    def set_mode(self, value):
        if value not in MODES:
            return INVALID
        if value == self.mode:
            return OK
        self.mode = value
        self.events.append(("changed", "mode"))
        return OK

    def cycle_mode(self):
        self.set_mode(MODES[(MODES.index(self.mode) + 1) % 2])
        return self.mode

    def set_deadzone(self, value):
        if not math.isfinite(value):
            return INVALID
        hundredths = round(value * 100)
        if hundredths < 0 or hundredths > 50:
            return INVALID
        if abs(value - hundredths / 100.0) > 1e-9:
            return INVALID
        if hundredths == self.hundredths:
            return OK
        self.hundredths = hundredths
        self.events.append(("changed", "deadzone"))
        return OK

    def set_opacity(self, value):
        if value < 20 or value > 100 or value % 10:
            return INVALID
        if value == self.opacity:
            return OK
        self.opacity = value
        self.events.append(("changed", "opacity"))
        return OK

    def set_shown(self, value):
        if value == self.shown:
            return OK
        self.shown = value
        self.events.append(("changed", "show_controls"))
        return OK

    def reset(self):
        self.cancel_all()
        self.mode, self.hundredths = "dynamic", 15
        self.opacity, self.shown = 60, True
        self.events.append(("changed", "reset"))

    def button_at(self, pos):
        for name, (center, radius) in BUTTONS.items():
            if dist(pos, center) <= radius:
                return name
        return ""

    def vector(self):
        if self.joy_index < 0:
            return (0.0, 0.0)
        pos = self.touches[self.joy_index]["pos"]
        ox = (pos[0] - self.joy_base[0]) / RADIUS
        oy = (pos[1] - self.joy_base[1]) / RADIUS
        mag = math.hypot(ox, oy)
        if mag <= self.deadzone() or mag == 0:
            return (0.0, 0.0)
        scaled = min((mag - self.deadzone())
                     / (1.0 - self.deadzone()), 1.0)
        return (ox / mag * scaled, oy / mag * scaled)

    def knob(self):
        if self.joy_index < 0:
            return FIXED_BASE
        pos = self.touches[self.joy_index]["pos"]
        ox, oy = pos[0] - self.joy_base[0], pos[1] - self.joy_base[1]
        mag = math.hypot(ox, oy)
        if mag > RADIUS:
            ox, oy = ox / mag * RADIUS, oy / mag * RADIUS
        return (self.joy_base[0] + ox, self.joy_base[1] + oy)

    def press(self, index, pos, when):
        if index < 0 or index in self.touches:
            return INVALID
        if not all(math.isfinite(v) for v in (*pos, when)):
            return INVALID
        role = ""
        claims = self.joy_index < 0 and (
            pos[0] < 576.0 if self.mode == "dynamic"
            else dist(pos, FIXED_BASE) <= 135.0)
        if claims:
            role = "joystick"
            self.joy_index = index
            self.joy_base = pos if self.mode == "dynamic" \
                else FIXED_BASE
        else:
            role = self.button_at(pos)
            if role and role not in self.held:
                self.held[role] = index
                self.events.append(("pressed", role))
            elif role:
                role = ""
        self.touches[index] = {"pos": pos, "start": pos,
                               "time": when, "role": role}
        return OK

    def move(self, index, pos):
        if index not in self.touches:
            return UNAVAILABLE
        if not all(math.isfinite(v) for v in pos):
            return INVALID
        self.touches[index]["pos"] = pos
        role = self.touches[index]["role"]
        if role and role != "joystick":
            center, radius = BUTTONS[role]
            inside = dist(pos, center) <= radius
            if inside and role not in self.held:
                self.held[role] = index
                self.events.append(("pressed", role))
            elif not inside and self.held.get(role) == index:
                del self.held[role]
                self.events.append(("released", role))
        return OK

    def release(self, index, pos, when):
        if index not in self.touches:
            return UNAVAILABLE
        if not all(math.isfinite(v) for v in (*pos, when)):
            return INVALID
        touch = self.touches.pop(index)
        role = touch["role"]
        if role == "joystick":
            self.joy_index = -1
            self.joy_base = FIXED_BASE
        elif role and self.held.get(role) == index:
            del self.held[role]
            self.events.append(("released", role))
        dx = pos[0] - touch["start"][0]
        dy = pos[1] - touch["start"][1]
        length = math.hypot(dx, dy)
        seconds = when - touch["time"]
        kind, direction = "drag", ""
        if length <= 24.0 and 0.0 <= seconds <= 0.35:
            kind = "tap"
        elif length >= 80.0:
            kind = "swipe"
            if abs(dx) >= abs(dy):
                direction = "right" if dx > 0 else "left"
            else:
                direction = "down" if dy > 0 else "up"
        self.events.append(("gesture", kind, direction))
        return OK

    def cancel_all(self):
        names = sorted(self.held)
        self.touches.clear()
        self.held.clear()
        self.joy_index = -1
        self.joy_base = FIXED_BASE
        for name in names:
            self.events.append(("released", name))

    def load_dict(self, data):
        known = {"mode", "deadzone_hundredths",
                 "opacity_percent", "show_controls"}
        if set(data) - known:
            return INVALID_DATA
        mode = data.get("mode", "dynamic")
        hundredths = data.get("deadzone_hundredths", 15)
        opacity = data.get("opacity_percent", 60)
        shown = data.get("show_controls", True)
        if mode not in MODES:
            return INVALID_DATA
        if not isinstance(hundredths, int) \
                or isinstance(hundredths, bool) \
                or hundredths < 0 or hundredths > 50:
            return INVALID_DATA
        if not isinstance(opacity, int) \
                or isinstance(opacity, bool) \
                or opacity < 20 or opacity > 100 or opacity % 10:
            return INVALID_DATA
        if not isinstance(shown, bool):
            return INVALID_DATA
        self.mode, self.hundredths = mode, hundredths
        self.opacity, self.shown = opacity, shown
        self.events.append(("changed", "load"))
        return OK


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_touch.py", "touch.gd"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"://", data, rel)

    def test_project_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("config_version=5", project)
        self.assertIn("toggle_controls={", project)
        self.assertIn('"physical_keycode":84', project)
        self.assertIn('"physical_keycode":32', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertIn("emulate_touch_from_mouse=true", project)
        self.assertIn("emulate_mouse_from_touch=false", project)
        self.assertNotIn("[autoload]", project)
        self.assertIn('run/main_scene="res://main.tscn"', project)

    def test_source_shape(self):
        src = read("touch.gd")
        for token in ["extends RefCounted", "signal changed",
                      "signal button_pressed",
                      "signal button_released", "signal gesture",
                      "func press", "func move", "func release",
                      "func vector", "func cancel_all",
                      "ERR_INVALID_PARAMETER", "ERR_UNAVAILABLE",
                      "ERR_INVALID_DATA", '"jump"', '"dash"',
                      '"pause"', '"dynamic"', '"fixed"']:
            self.assertIn(token, src)
        main = read("main.gd")
        for token in ['preload("res://touch.gd")',
                      "user://touch.cfg",
                      "InputEventScreenTouch",
                      "InputEventScreenDrag",
                      'event.is_action_pressed("toggle_controls")']:
            self.assertIn(token, main)
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_TOUCH_PASS", engine)
        self.assertIn("SAMPLE_TOUCH_FAIL", engine)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        t = Touch()
        self.assertEqual(t.mode, "dynamic")
        self.assertEqual(t.deadzone(), 0.15)
        self.assertEqual(t.opacity, 60)
        self.assertTrue(t.shown)
        self.assertEqual(t.vector(), (0.0, 0.0))
        self.assertEqual(t.knob(), FIXED_BASE)

    def test_setting_refusals_unchanged(self):
        t = Touch()
        self.assertEqual(t.set_mode("floating"), INVALID)
        for bad in (-0.01, 0.51, 0.155, float("nan"),
                    float("inf")):
            self.assertEqual(t.set_deadzone(bad), INVALID)
        for bad in (10, 15, 110):
            self.assertEqual(t.set_opacity(bad), INVALID)
        self.assertEqual(
            (t.mode, t.hundredths, t.opacity, t.events),
            ("dynamic", 15, 60, []))

    def test_same_value_silent_and_cycle(self):
        t = Touch()
        self.assertEqual(t.set_mode("dynamic"), OK)
        self.assertEqual(t.set_deadzone(0.15), OK)
        self.assertEqual(t.set_opacity(60), OK)
        self.assertEqual(t.set_shown(True), OK)
        self.assertEqual(t.events, [])
        self.assertEqual(t.cycle_mode(), "fixed")
        self.assertEqual(t.cycle_mode(), "dynamic")
        self.assertEqual(len(t.events), 2)

    def test_dynamic_joystick_vector_deadzone(self):
        t = Touch()
        self.assertEqual(t.press(0, (200.0, 400.0), 0.0), OK)
        self.assertEqual(t.joy_base, (200.0, 400.0))
        self.assertEqual(t.vector(), (0.0, 0.0))
        t.move(0, (210.0, 400.0))  # inside 0.15 deadzone
        self.assertEqual(t.vector(), (0.0, 0.0))
        t.move(0, (290.0, 400.0))  # full right deflection
        self.assertEqual(t.vector(), (1.0, 0.0))
        t.move(0, (200.0 + 45.0, 400.0))  # half: rescaled
        vx, vy = t.vector()
        self.assertAlmostEqual(vx, (0.5 - 0.15) / 0.85)
        self.assertEqual(vy, 0.0)
        t.move(0, (200.0, 400.0 - 500.0))  # clamped up
        self.assertEqual(t.vector(), (0.0, -1.0))
        self.assertEqual(t.knob(), (200.0, 310.0))
        self.assertEqual(t.release(0, (200.0, 400.0), 1.0), OK)
        self.assertEqual(t.vector(), (0.0, 0.0))
        self.assertEqual(t.joy_index, -1)

    def test_fixed_mode_claim_radius(self):
        t = Touch()
        t.set_mode("fixed")
        # Far left but outside claim radius: tracked only.
        self.assertEqual(t.press(0, (180.0, 100.0), 0.0), OK)
        self.assertEqual(t.joy_index, -1)
        t.release(0, (180.0, 100.0), 0.1)
        self.assertEqual(t.press(1, (200.0, 450.0), 0.0), OK)
        self.assertEqual(t.joy_base, FIXED_BASE)
        t.move(1, (270.0, 468.0))
        self.assertEqual(t.vector(), (1.0, 0.0))

    def test_second_left_touch_does_not_steal_joystick(self):
        t = Touch()
        t.press(0, (200.0, 400.0), 0.0)
        t.press(1, (300.0, 400.0), 0.0)
        self.assertEqual(t.joy_index, 0)
        self.assertEqual(t.touches[1]["role"], "")
        t.release(0, (200.0, 400.0), 0.5)
        # Freed joystick is not retro-claimed by touch 1.
        self.assertEqual(t.joy_index, -1)
        t.press(2, (300.0, 500.0), 0.6)
        self.assertEqual(t.joy_index, 2)

    def test_buttons_multitouch_slide_off_and_back(self):
        t = Touch()
        t.press(0, (200.0, 400.0), 0.0)      # joystick
        t.press(1, (972.0, 468.0), 0.0)      # jump
        t.press(2, (842.0, 538.0), 0.0)      # dash
        self.assertEqual(sorted(t.held), ["dash", "jump"])
        t.move(1, (972.0, 300.0))            # slide off jump
        self.assertEqual(sorted(t.held), ["dash"])
        t.move(1, (972.0, 468.0))            # slide back
        self.assertEqual(sorted(t.held), ["dash", "jump"])
        # Second finger on held jump is tracked only.
        t.press(3, (972.0, 468.0), 0.1)
        self.assertEqual(t.touches[3]["role"], "")
        t.release(1, (972.0, 468.0), 0.2)
        self.assertEqual(sorted(t.held), ["dash"])
        self.assertEqual(
            [e for e in t.events if e[0] != "gesture"],
            [("pressed", "jump"), ("pressed", "dash"),
             ("released", "jump"), ("pressed", "jump"),
             ("released", "jump")])

    def test_press_move_release_refusals(self):
        t = Touch()
        self.assertEqual(t.press(-1, (0.0, 0.0), 0.0), INVALID)
        self.assertEqual(
            t.press(0, (float("nan"), 0.0), 0.0), INVALID)
        self.assertEqual(t.press(0, (200.0, 400.0), 0.0), OK)
        self.assertEqual(t.press(0, (300.0, 400.0), 0.0), INVALID)
        self.assertEqual(t.move(9, (0.0, 0.0)), UNAVAILABLE)
        self.assertEqual(
            t.move(0, (float("inf"), 0.0)), INVALID)
        self.assertEqual(t.touches[0]["pos"], (200.0, 400.0))
        self.assertEqual(t.release(9, (0.0, 0.0), 0.0),
                         UNAVAILABLE)
        self.assertEqual(len(t.touches), 1)

    def test_gestures_tap_swipe_drag(self):
        t = Touch()
        cases = [
            ((700.0, 200.0), (705.0, 205.0), 0.2,
             ("gesture", "tap", "")),
            ((700.0, 200.0), (705.0, 205.0), 1.0,
             ("gesture", "drag", "")),
            ((700.0, 200.0), (820.0, 210.0), 0.3,
             ("gesture", "swipe", "right")),
            ((700.0, 200.0), (690.0, 90.0), 0.3,
             ("gesture", "swipe", "up")),
            ((700.0, 200.0), (640.0, 200.0), 0.3,
             ("gesture", "drag", "")),
        ]
        for i, (start, end, seconds, expected) in enumerate(cases):
            t.press(i, start, 10.0)
            t.release(i, end, 10.0 + seconds)
            self.assertEqual(t.events[-1], expected)

    def test_cancel_all_releases_without_gesture(self):
        t = Touch()
        t.press(0, (200.0, 400.0), 0.0)
        t.press(1, (972.0, 468.0), 0.0)
        t.cancel_all()
        self.assertEqual(t.touches, {})
        self.assertEqual(t.held, {})
        self.assertEqual(t.joy_index, -1)
        self.assertEqual(t.events[-1], ("released", "jump"))
        self.assertNotIn("gesture", [e[0] for e in t.events])

    def test_load_roundtrip_and_defaults(self):
        t = Touch()
        self.assertEqual(t.load_dict({}), OK)
        self.assertEqual(t.mode, "dynamic")
        self.assertEqual(t.load_dict({
            "mode": "fixed", "deadzone_hundredths": 25,
            "opacity_percent": 80, "show_controls": False}), OK)
        self.assertEqual(
            (t.mode, t.deadzone(), t.opacity, t.shown),
            ("fixed", 0.25, 80, False))

    def test_corrupt_loads_unchanged(self):
        t = Touch()
        t.load_dict({"mode": "fixed", "opacity_percent": 80})
        before = (t.mode, t.hundredths, t.opacity, t.shown)
        for bad in ({"mode": "floating"},
                    {"deadzone_hundredths": 51},
                    {"deadzone_hundredths": True},
                    {"opacity_percent": 65},
                    {"show_controls": "yes"},
                    {"unknown": 1}):
            self.assertEqual(t.load_dict(bad), INVALID_DATA)
            self.assertEqual(
                (t.mode, t.hundredths, t.opacity, t.shown),
                before)

    def test_reset(self):
        t = Touch()
        t.set_mode("fixed")
        t.set_deadzone(0.4)
        t.press(0, (972.0, 468.0), 0.0)
        t.reset()
        self.assertEqual(
            (t.mode, t.hundredths, t.opacity, t.shown),
            ("dynamic", 15, 60, True))
        self.assertEqual(t.touches, {})
        self.assertEqual(t.events[-1], ("changed", "reset"))


if __name__ == "__main__":
    unittest.main()
