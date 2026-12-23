import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, NOT_FOUND, INVALID_DATA = 0, 1, 3, 4
FAMILIES = ["auto", "xbox", "playstation", "nintendo",
            "generic"]
PROMPTS = {
    "xbox": {"jump": "A", "confirm": "A", "cancel": "B",
             "interact": "X", "pause": "Menu", "dash": "RB"},
    "playstation": {"jump": "Cross", "confirm": "Cross",
                    "cancel": "Circle",
                    "interact": "Square",
                    "pause": "Options", "dash": "R1"},
    "nintendo": {"jump": "B", "confirm": "A", "cancel": "B",
                 "interact": "Y", "pause": "+", "dash": "R"},
    "generic": {"jump": "Btn 0", "confirm": "Btn 0",
                "cancel": "Btn 1", "interact": "Btn 2",
                "pause": "Btn 6", "dash": "Btn 10"},
}


class Gamepad:
    def __init__(self):
        self.devices, self.active = {}, -1
        self.dz, self.sens = 20, 10
        self.invert, self.rumble = False, 100
        self.override = "auto"
        self.events, self.active_log = [], []

    def deadzone(self):
        return self.dz / 100.0

    def sensitivity(self):
        return self.sens / 10.0

    def set_deadzone(self, value):
        if not math.isfinite(value):
            return INVALID
        hundredths = round(value * 100)
        if hundredths < 0 or hundredths > 50:
            return INVALID
        if abs(value - hundredths / 100.0) > 1e-9:
            return INVALID
        if hundredths == self.dz:
            return OK
        self.dz = hundredths
        self.events.append("deadzone")
        return OK

    def adjust_deadzone(self, steps):
        hundredths = max(0, min(50, self.dz + steps))
        if hundredths == self.dz:
            return OK
        self.dz = hundredths
        self.events.append("deadzone")
        return OK

    def set_sensitivity(self, value):
        if not math.isfinite(value):
            return INVALID
        tenths = round(value * 10)
        if tenths < 5 or tenths > 30:
            return INVALID
        if abs(value - tenths / 10.0) > 1e-9:
            return INVALID
        if tenths == self.sens:
            return OK
        self.sens = tenths
        self.events.append("sensitivity")
        return OK

    def set_invert_y(self, value):
        if value == self.invert:
            return OK
        self.invert = value
        self.events.append("invert_y")
        return OK

    def set_rumble_percent(self, value):
        if value < 0 or value > 100 or value % 10 != 0:
            return INVALID
        if value == self.rumble:
            return OK
        self.rumble = value
        self.events.append("rumble")
        return OK

    def set_prompt_override(self, family):
        if family not in FAMILIES:
            return INVALID
        if family == self.override:
            return OK
        self.override = family
        self.events.append("prompt_override")
        return OK

    def cycle_prompt_override(self):
        self.set_prompt_override(
            FAMILIES[(FAMILIES.index(self.override) + 1)
                     % len(FAMILIES)])
        return self.override

    def reset_defaults(self):
        self.dz, self.sens = 20, 10
        self.invert, self.rumble = False, 100
        self.override = "auto"
        self.events.append("reset")

    def register_device(self, device_id, name):
        if device_id < 0 or not name.strip():
            return INVALID
        if self.devices.get(device_id) == name:
            return OK
        self.devices[device_id] = name
        if self.active == -1:
            self.active = device_id
            self.active_log.append(self.active)
        return OK

    def unregister_device(self, device_id):
        if device_id not in self.devices:
            return INVALID
        del self.devices[device_id]
        if device_id == self.active:
            self.active = min(self.devices) \
                if self.devices else -1
            self.active_log.append(self.active)
        return OK

    def set_active_device(self, device_id):
        if device_id not in self.devices:
            return INVALID
        if device_id == self.active:
            return OK
        self.active = device_id
        self.active_log.append(self.active)
        return OK

    def note_input_from(self, device_id):
        return self.set_active_device(device_id)

    def detect_family(self, name):
        n = name.lower()
        if "xbox" in n or "xinput" in n:
            return "xbox"
        if any(s in n for s in ("dualsense", "dualshock",
                                "playstation", "sony")):
            return "playstation"
        if any(s in n for s in ("nintendo", "switch",
                                "pro controller", "joy-con")):
            return "nintendo"
        return "generic"

    def active_family(self):
        if self.override != "auto":
            return self.override
        if self.active == -1:
            return "generic"
        return self.detect_family(self.devices[self.active])

    def prompt_for(self, action):
        return PROMPTS[self.active_family()].get(action, "?")

    def process_stick(self, x, y):
        if not (math.isfinite(x) and math.isfinite(y)):
            return (0.0, 0.0)
        mag = math.hypot(x, y)
        dz = self.deadzone()
        if mag <= dz + 0.000001 or mag == 0.0:
            return (0.0, 0.0)
        scaled = (min(mag, 1.0) - dz) / (1.0 - dz)
        return (x / mag * scaled, y / mag * scaled)

    def process_axis(self, value):
        if not math.isfinite(value):
            return 0.0
        dz = self.deadzone()
        if abs(value) <= dz + 0.000001:
            return 0.0
        sign = 1.0 if value > 0 else -1.0
        return sign * (min(abs(value), 1.0) - dz) / (1.0 - dz)

    def process_look(self, x, y):
        vx, vy = self.process_stick(x, y)
        vx, vy = vx * self.sensitivity(), \
            vy * self.sensitivity()
        if self.invert:
            vy = -vy
        return (vx, vy)

    def rumble_strength(self, base):
        if not math.isfinite(base) or base <= 0:
            return 0.0
        return min(base, 1.0) * self.rumble / 100.0

    def load_dict(self, data):
        known = {"deadzone_hundredths", "sensitivity_tenths",
                 "invert_y", "rumble_percent",
                 "prompt_override"}
        if set(data) - known:
            return INVALID_DATA
        dz = data.get("deadzone_hundredths", 20)
        sens = data.get("sensitivity_tenths", 10)
        invert = data.get("invert_y", False)
        rumble = data.get("rumble_percent", 100)
        override = data.get("prompt_override", "auto")
        if not isinstance(dz, int) or isinstance(dz, bool) \
                or dz < 0 or dz > 50:
            return INVALID_DATA
        if not isinstance(sens, int) \
                or isinstance(sens, bool) \
                or sens < 5 or sens > 30:
            return INVALID_DATA
        if not isinstance(invert, bool):
            return INVALID_DATA
        if not isinstance(rumble, int) \
                or isinstance(rumble, bool) \
                or rumble < 0 or rumble > 100 or rumble % 10:
            return INVALID_DATA
        if override not in FAMILIES:
            return INVALID_DATA
        self.dz, self.sens = dz, sens
        self.invert, self.rumble = invert, rumble
        self.override = override
        self.events.append("load")
        return OK


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TestShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "gamepad.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_gamepad.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"://", data, rel)

    def test_project_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("config_version=5", project)
        self.assertIn("jump={", project)
        self.assertIn('"physical_keycode":32', project)
        self.assertIn("InputEventJoypadButton", project)
        self.assertIn('"button_index":0', project)
        self.assertIn("cycle_prompts={", project)
        self.assertIn('"physical_keycode":80', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertNotIn("[autoload]", project)
        self.assertIn('run/main_scene="res://main.tscn"',
                      project)

    def test_source_shape_and_prompts(self):
        src = read("gamepad.gd")
        for token in ["extends RefCounted", "signal changed",
                      "signal active_device_changed",
                      "func register_device",
                      "func unregister_device",
                      "func process_stick",
                      "func process_look",
                      "func detect_family",
                      "func prompt_for",
                      "ERR_INVALID_PARAMETER",
                      "ERR_INVALID_DATA"]:
            self.assertIn(token, src)
        for table in PROMPTS.values():
            for label in table.values():
                self.assertIn(f'"{label}"', src)
        main = read("main.gd")
        for token in ['preload("res://gamepad.gd")',
                      "user://gamepad.cfg",
                      "joy_connection_changed",
                      "start_joy_vibration",
                      'event.is_action_pressed("jump")',
                      'event.is_action_pressed("cycle_prompts")']:
            self.assertIn(token, main)
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_GAMEPAD_PASS", engine)
        self.assertIn("SAMPLE_GAMEPAD_FAIL", engine)


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        g = Gamepad()
        self.assertEqual(g.deadzone(), 0.2)
        self.assertEqual(g.sensitivity(), 1.0)
        self.assertEqual(g.active, -1)
        self.assertEqual(g.active_family(), "generic")
        self.assertEqual(g.prompt_for("jump"), "Btn 0")
        self.assertEqual(g.prompt_for("fly"), "?")

    def test_refusals_unchanged(self):
        g = Gamepad()
        for bad in (0.51, -0.1, 0.205, float("nan"),
                    float("inf")):
            self.assertEqual(g.set_deadzone(bad), INVALID)
        for bad in (0.4, 3.1, 1.25):
            self.assertEqual(g.set_sensitivity(bad), INVALID)
        for bad in (33, 110, -10):
            self.assertEqual(g.set_rumble_percent(bad),
                             INVALID)
        self.assertEqual(g.set_prompt_override("sega"),
                         INVALID)
        self.assertEqual(g.register_device(-1, "Pad"),
                         INVALID)
        self.assertEqual(g.register_device(0, "  "), INVALID)
        self.assertEqual(g.set_active_device(9), INVALID)
        self.assertEqual(g.unregister_device(9), INVALID)
        self.assertEqual(
            (g.dz, g.sens, g.rumble, g.devices, g.events,
             g.active_log),
            (20, 10, 100, {}, [], []))

    def test_same_value_silent(self):
        g = Gamepad()
        self.assertEqual(g.set_deadzone(0.2), OK)
        self.assertEqual(g.set_sensitivity(1.0), OK)
        self.assertEqual(g.set_invert_y(False), OK)
        self.assertEqual(g.set_rumble_percent(100), OK)
        self.assertEqual(g.set_prompt_override("auto"), OK)
        self.assertEqual(g.events, [])

    def test_registry_fallback(self):
        g = Gamepad()
        g.register_device(2, "Xbox 360 Controller")
        self.assertEqual(g.active, 2)
        self.assertEqual(g.active_family(), "xbox")
        g.register_device(0, "DualSense Wireless")
        self.assertEqual(g.active, 2)
        g.note_input_from(0)
        self.assertEqual(g.active, 0)
        self.assertEqual(g.active_family(), "playstation")
        self.assertEqual(g.register_device(
            0, "DualSense Wireless"), OK)
        g.unregister_device(0)
        self.assertEqual(g.active, 2)
        g.unregister_device(2)
        self.assertEqual(g.active, -1)
        self.assertEqual(g.active_log, [2, 0, 2, -1])

    def test_detect_family(self):
        g = Gamepad()
        cases = {
            "Xbox One Controller": "xbox",
            "XInput Controller": "xbox",
            "DualSense Wireless Controller": "playstation",
            "Sony DualShock 4": "playstation",
            "Nintendo Switch Pro Controller": "nintendo",
            "Joy-Con (L)": "nintendo",
            "8BitDo SN30": "generic",
            "": "generic",
        }
        for name, family in cases.items():
            self.assertEqual(g.detect_family(name), family,
                             name)

    def test_override_and_cycle(self):
        g = Gamepad()
        g.register_device(1, "Xbox One Controller")
        g.set_prompt_override("nintendo")
        self.assertEqual(g.active_family(), "nintendo")
        self.assertEqual(g.prompt_for("jump"), "B")
        self.assertEqual(
            [g.cycle_prompt_override() for _ in range(3)],
            ["generic", "auto", "xbox"])
        self.assertEqual(g.prompt_for("jump"), "A")

    def test_prompts_complete(self):
        g = Gamepad()
        for family in ("xbox", "playstation", "nintendo",
                       "generic"):
            g.set_prompt_override(family)
            for action in ("jump", "confirm", "cancel",
                           "interact", "pause", "dash"):
                self.assertEqual(g.prompt_for(action),
                                 PROMPTS[family][action])

    def test_stick_deadzone(self):
        g = Gamepad()
        self.assertEqual(g.process_stick(0.1, 0.0), (0.0, 0.0))
        self.assertEqual(g.process_stick(0.2, 0.0), (0.0, 0.0))
        self.assertEqual(g.process_stick(1.0, 0.0), (1.0, 0.0))
        x, y = g.process_stick(0.6, 0.0)
        self.assertAlmostEqual(x, 0.5)
        self.assertEqual(y, 0.0)
        x, y = g.process_stick(1.0, 1.0)
        self.assertAlmostEqual(math.hypot(x, y), 1.0)
        self.assertEqual(g.process_stick(float("nan"), 0.0),
                         (0.0, 0.0))
        g.set_deadzone(0.0)
        self.assertEqual(g.process_stick(0.5, 0.0), (0.5, 0.0))
        g.adjust_deadzone(99)
        self.assertEqual(g.deadzone(), 0.5)
        self.assertEqual(g.process_stick(0.5, 0.0), (0.0, 0.0))

    def test_axis_and_look(self):
        g = Gamepad()
        self.assertAlmostEqual(g.process_axis(-0.6), -0.5)
        self.assertEqual(g.process_axis(0.1), 0.0)
        self.assertEqual(g.process_axis(float("inf")), 0.0)
        g.set_sensitivity(2.0)
        self.assertEqual(g.process_look(1.0, 0.0), (2.0, 0.0))
        g.set_invert_y(True)
        self.assertEqual(g.process_look(0.0, 1.0), (0.0, -2.0))

    def test_rumble(self):
        g = Gamepad()
        self.assertEqual(g.rumble_strength(0.8), 0.8)
        self.assertEqual(g.rumble_strength(2.0), 1.0)
        g.set_rumble_percent(50)
        self.assertAlmostEqual(g.rumble_strength(0.8), 0.4)
        g.set_rumble_percent(0)
        self.assertEqual(g.rumble_strength(0.8), 0.0)
        self.assertEqual(g.rumble_strength(-1.0), 0.0)
        self.assertEqual(g.rumble_strength(float("nan")), 0.0)

    def test_load_roundtrip_and_defaults(self):
        g = Gamepad()
        self.assertEqual(g.load_dict({
            "deadzone_hundredths": 35,
            "sensitivity_tenths": 15, "invert_y": True,
            "rumble_percent": 50,
            "prompt_override": "playstation"}), OK)
        self.assertEqual(
            (g.deadzone(), g.sensitivity(), g.invert,
             g.rumble, g.override),
            (0.35, 1.5, True, 50, "playstation"))
        self.assertEqual(g.load_dict({}), OK)
        self.assertEqual(
            (g.deadzone(), g.invert, g.override),
            (0.2, False, "auto"))

    def test_corrupt_loads_unchanged(self):
        g = Gamepad()
        g.load_dict({"deadzone_hundredths": 35,
                     "prompt_override": "playstation"})
        before = (g.dz, g.sens, g.rumble, g.override)
        for bad in ({"prompt_override": "sega"},
                    {"deadzone_hundredths": 99},
                    {"deadzone_hundredths": "35"},
                    {"sensitivity_tenths": 4},
                    {"invert_y": 1},
                    {"rumble_percent": 33},
                    {"unknown_key": True}):
            self.assertEqual(g.load_dict(bad), INVALID_DATA,
                             bad)
            self.assertEqual(
                (g.dz, g.sens, g.rumble, g.override), before)

    def test_reset_keeps_devices(self):
        g = Gamepad()
        g.register_device(1, "Xbox One Controller")
        g.set_deadzone(0.5)
        g.set_prompt_override("nintendo")
        g.reset_defaults()
        self.assertEqual(
            (g.deadzone(), g.invert, g.rumble, g.override),
            (0.2, False, 100, "auto"))
        self.assertEqual(g.active, 1)
        self.assertEqual(g.events[-1], "reset")


if __name__ == "__main__":
    unittest.main()
