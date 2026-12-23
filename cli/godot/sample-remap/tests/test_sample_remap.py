"""Static + remap-logic simulation tests for sample-remap.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap defaults, absence of fixture traps,
and remap/conflict/persistence rules via a Python mirror of
remap.gd. Engine proof is tests/engine_test.gd, run headless
by whoever has Godot (E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

KEY_NONE, KEY_ESCAPE, KEY_SPACE = 0, 4194305, 32
KEY_A, KEY_D, KEY_W, KEY_Q = 65, 68, 87, 81
OK, ERR_INVALID_PARAMETER, ERR_ALREADY_EXISTS = 0, 31, 32
ERR_INVALID_DATA, ERR_FILE_NOT_FOUND = 30, 7
DEFAULTS = {"jump": KEY_SPACE, "move_left": KEY_A, "move_right": KEY_D}


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class RemapMirror:
    """Mirror of remap.gd rules (live map + cfg dict)."""

    def __init__(self):
        self.bindings = dict(DEFAULTS)
        self.cfg = None  # None = no file

    def remap(self, action, code):
        if action not in DEFAULTS:
            return ERR_INVALID_PARAMETER
        if code in (KEY_NONE, KEY_ESCAPE):
            return ERR_INVALID_PARAMETER
        if self.bindings[action] == code:
            return OK
        if code in (v for k, v in self.bindings.items() if k != action):
            return ERR_ALREADY_EXISTS
        self.bindings[action] = code
        return self.save()

    def reset_defaults(self):
        self.bindings = dict(DEFAULTS)
        return self.save()

    def save(self):
        self.cfg = dict(self.bindings)
        return OK

    def load(self):
        if self.cfg is None:
            return OK
        merged = dict(DEFAULTS)
        for key, value in self.cfg.items():
            if key not in DEFAULTS:
                return ERR_INVALID_DATA
            if not isinstance(value, int) or isinstance(value, bool):
                return ERR_INVALID_DATA
            if value <= 0 or value == KEY_ESCAPE:
                return ERR_INVALID_DATA
            merged[key] = value
        if len(set(merged.values())) != len(merged):
            return ERR_INVALID_DATA
        self.bindings = merged
        return OK


class TestProjectShape(unittest.TestCase):
    def test_exact_file_set_no_fixture_traps(self):
        found = []
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in dirnames if d != "__pycache__"]
            for name in filenames:
                if name.endswith(".pyc"):
                    continue
                found.append(os.path.relpath(
                    os.path.join(dirpath, name), ROOT))
        self.assertEqual(sorted(found), [
            ".gitignore", "README.md", "main.gd", "main.tscn",
            "project.godot", "remap.gd",
            "tests/engine_test.gd", "tests/test_sample_remap.py",
        ])
        for trap in ("secret.gd", ".env", "ignored.gd", "Player.cs"):
            self.assertNotIn(trap, found)

    def test_no_uids_or_crlf(self):
        for rel in ("project.godot", "main.tscn", "main.gd",
                    "remap.gd", "tests/engine_test.gd"):
            data = read(rel)
            self.assertNotIn("uid://", data, rel)
            self.assertNotIn("\r", data, rel)

    def test_project_godot_defaults_and_autoload(self):
        proj = read("project.godot")
        self.assertIn('Remap="*res://remap.gd"', proj)
        for action, code in DEFAULTS.items():
            line = next(l for l in proj.splitlines()
                        if l.startswith(action + "="))
            self.assertIn('"deadzone": 0.5', line)
            self.assertEqual(
                re.findall(r'"physical_keycode":(\d+)', line),
                [str(code)], action)

    def test_remap_gd_shape(self):
        src = read("remap.gd")
        for needle in ('const SAVE_PATH := "user://remap.cfg"',
                       '"jump": KEY_SPACE', '"move_left": KEY_A',
                       '"move_right": KEY_D',
                       "ERR_ALREADY_EXISTS", "ERR_INVALID_PARAMETER",
                       "ERR_INVALID_DATA", "action_erase_events",
                       "action_add_event", "ConfigFile"):
            self.assertIn(needle, src)
        # Validation precedes applying on load.
        self.assertLess(src.index("Validate everything"),
                        src.index("_apply(action, merged[action])"))

    def test_main_capture_shape(self):
        src = read("main.gd")
        for needle in ("_unhandled_input", "KEY_ESCAPE",
                       "Remap.remap(", "Remap.reset_defaults()",
                       'Input.get_axis("move_left", "move_right")',
                       'Input.is_action_just_pressed("jump")'):
            self.assertIn(needle, src)


class TestRemapMirror(unittest.TestCase):
    def test_remap_replaces_and_persists(self):
        m = RemapMirror()
        self.assertEqual(m.remap("jump", KEY_W), OK)
        self.assertEqual(m.bindings["jump"], KEY_W)
        self.assertEqual(m.cfg["jump"], KEY_W)

    def test_conflict_refused_unchanged(self):
        m = RemapMirror()
        self.assertEqual(m.remap("jump", KEY_D), ERR_ALREADY_EXISTS)
        self.assertEqual(m.bindings, DEFAULTS)
        self.assertIsNone(m.cfg)  # refusal never saves

    def test_same_key_noop_ok(self):
        m = RemapMirror()
        self.assertEqual(m.remap("jump", KEY_SPACE), OK)
        self.assertEqual(m.bindings, DEFAULTS)

    def test_escape_none_unknown_refused(self):
        m = RemapMirror()
        for action, code in (("jump", KEY_ESCAPE), ("jump", KEY_NONE),
                             ("nope", KEY_Q)):
            self.assertEqual(m.remap(action, code),
                             ERR_INVALID_PARAMETER)
        self.assertEqual(m.bindings, DEFAULTS)

    def test_reset_restores_defaults_and_saves(self):
        m = RemapMirror()
        m.remap("jump", KEY_W)
        m.remap("move_left", KEY_Q)
        self.assertEqual(m.reset_defaults(), OK)
        self.assertEqual(m.bindings, DEFAULTS)
        self.assertEqual(m.cfg, DEFAULTS)

    def test_load_missing_file_keeps_defaults(self):
        m = RemapMirror()
        self.assertEqual(m.load(), OK)
        self.assertEqual(m.bindings, DEFAULTS)

    def test_load_round_trip(self):
        m = RemapMirror()
        m.remap("jump", KEY_W)
        m.bindings = dict(DEFAULTS)  # scramble live map
        self.assertEqual(m.load(), OK)
        self.assertEqual(m.bindings["jump"], KEY_W)

    def test_load_partial_merges_over_defaults(self):
        m = RemapMirror()
        m.cfg = {"jump": KEY_W}
        self.assertEqual(m.load(), OK)
        self.assertEqual(m.bindings,
                         {"jump": KEY_W, "move_left": KEY_A,
                          "move_right": KEY_D})

    def test_load_invalid_cfgs_rejected_unchanged(self):
        bad_cfgs = [
            {"jump": KEY_A},               # duplicate vs move_left
            {"jump": KEY_W, "move_left": KEY_W},  # duplicate pair
            {"bogus": KEY_Q},              # unknown action
            {"jump": "W"},                 # non-int
            {"jump": 0},                   # non-positive
            {"jump": -5},
            {"jump": KEY_ESCAPE},          # reserved cancel key
        ]
        for cfg in bad_cfgs:
            m = RemapMirror()
            m.cfg = cfg
            self.assertEqual(m.load(), ERR_INVALID_DATA, cfg)
            self.assertEqual(m.bindings, DEFAULTS, cfg)


if __name__ == "__main__":
    unittest.main()
