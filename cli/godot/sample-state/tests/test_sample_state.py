"""Static shape + state-machine simulation. PROTOTYPE — NOT SHIPPED."""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

TRANSITIONS = {
    "idle": ["walk", "jump"],
    "walk": ["idle", "run", "jump"],
    "run": ["idle", "walk", "jump"],
    "jump": ["idle", "walk", "run"],
}
OK, ERR_UNAVAILABLE, ERR_INVALID_PARAMETER = 0, 2, 31


class Machine:
    def __init__(self):
        self.current, self.previous, self.time = "idle", "", 0.0
        self.history, self.signals = ["idle"], []

    def can(self, to):
        return to == self.current or to in TRANSITIONS[self.current]

    def change(self, to):
        if to not in TRANSITIONS:
            return ERR_INVALID_PARAMETER
        if to == self.current:
            return OK
        if not self.can(to):
            return ERR_UNAVAILABLE
        self.previous, self.current, self.time = self.current, to, 0.0
        self.history.append(to)
        self.signals.append((self.previous, to))
        return OK


class ShapeTest(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, [
            ".gitignore", "README.md", "main.gd", "main.tscn",
            "project.godot", "state_machine.gd",
            "tests/engine_test.gd", "tests/test_sample_state.py"])

    def test_no_uid_bom_crlf(self):
        needle = "uid" + "://"
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(needle.encode(), data, str(p))
                self.assertFalse(data.startswith(b"\xef\xbb\xbf"), str(p))
                self.assertNotIn(b"\r\n", data, str(p))

    def test_inputmap_and_scene(self):
        proj = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":32', proj)
        self.assertIn('run/main_scene="res://main.tscn"', proj)
        scene = (ROOT / "main.tscn").read_text()
        for name in ("StateMachine", "Square", "Status"):
            self.assertIn('name="%s"' % name, scene)
        self.assertIn("load_steps=3", scene)

    def test_machine_shape(self):
        src = (ROOT / "state_machine.gd").read_text()
        for token in ("signal state_changed", "ERR_INVALID_PARAMETER",
                      "ERR_UNAVAILABLE", "time_in_state = 0.0",
                      '"idle": ["walk", "jump"]',
                      '"jump": ["idle", "walk", "run"]'):
            self.assertIn(token, src)


class SimTest(unittest.TestCase):
    def test_happy_path_and_history(self):
        m = Machine()
        for to in ("walk", "run", "jump", "idle"):
            self.assertEqual(m.change(to), OK)
        self.assertEqual(m.history,
                         ["idle", "walk", "run", "jump", "idle"])
        self.assertEqual(m.previous, "jump")
        self.assertEqual(len(m.signals), 4)

    def test_unknown_refused_unchanged(self):
        m = Machine()
        self.assertEqual(m.change("fly"), ERR_INVALID_PARAMETER)
        self.assertEqual((m.current, m.history), ("idle", ["idle"]))

    def test_disallowed_refused_unchanged(self):
        m = Machine()  # idle cannot go straight to run
        self.assertFalse(m.can("run"))
        self.assertEqual(m.change("run"), ERR_UNAVAILABLE)
        self.assertEqual((m.current, m.signals), ("idle", []))

    def test_same_state_noop_no_signal(self):
        m = Machine()
        m.time = 5.0
        self.assertEqual(m.change("idle"), OK)
        self.assertEqual((m.signals, m.history, m.time),
                         ([], ["idle"], 5.0))

    def test_time_resets_on_change(self):
        m = Machine()
        m.time = 9.0
        m.change("walk")
        self.assertEqual(m.time, 0.0)

    def test_jump_landing_options(self):
        for land in ("idle", "walk", "run"):
            m = Machine()
            m.change("jump")
            self.assertEqual(m.change(land), OK)
            self.assertEqual(m.current, land)

    def test_no_self_loops_in_table(self):
        for state, targets in TRANSITIONS.items():
            self.assertNotIn(state, targets)
            for t in targets:
                self.assertIn(t, TRANSITIONS)


if __name__ == "__main__":
    unittest.main()
