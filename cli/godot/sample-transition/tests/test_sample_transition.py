"""Static shape/alignment + state-machine simulation for sample-transition.

No Godot engine on this VM (E1/E2 owed): these tests prove file
shape and mirror the transition.gd state machine in Python.
They do not prove GDScript execution.
"""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore",
    "README.md",
    "main.tscn",
    "project.godot",
    "scene.gd",
    "second.tscn",
    "tests/engine_test.gd",
    "tests/test_sample_transition.py",
    "transition.gd",
}

TRAPS = {"secret.gd", ".env", "ignored.gd", "Player.cs"}


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class TransitionMirror:
    """Python mirror of transition.gd's state machine."""

    def __init__(self, fade_duration=0.25, existing=("main", "second")):
        self.fade_duration = fade_duration
        self.existing = set(existing)
        self.state = "idle"
        self.alpha = 0.0
        self.pending = ""
        self.switch_wait = 0
        self.swaps = []
        self.finished = 0
        self.fail_swap = False

    def is_busy(self):
        return self.state != "idle"

    def change_scene(self, path):
        if self.is_busy():
            return "ERR_BUSY"
        if path not in self.existing:
            return "ERR_FILE_NOT_FOUND"
        self.pending = path
        self.state = "fading_out"
        return "OK"

    def process(self, delta):
        if self.state == "fading_out":
            self.alpha = min(self.alpha + delta / self.fade_duration, 1.0)
            if self.alpha >= 1.0:
                self.state = "switching"
                self.switch_wait = 0
                if not self.fail_swap:
                    self.swaps.append(self.pending)
                self.pending = ""
        elif self.state == "switching":
            self.switch_wait += 1
            if self.switch_wait >= 2:
                self.state = "fading_in"
        elif self.state == "fading_in":
            self.alpha = max(self.alpha - delta / self.fade_duration, 0.0)
            if self.alpha <= 0.0:
                self.state = "idle"
                self.finished += 1

    def run_until_idle(self, delta=1.0 / 60.0, cap=600):
        alphas = []
        for _ in range(cap):
            if not self.is_busy():
                break
            self.process(delta)
            alphas.append(self.alpha)
        return alphas


class TestFileSet(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = {
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts
            and p.suffix != ".pyc"
        }
        self.assertEqual(found, EXPECTED)
        self.assertFalse(found & TRAPS)

    def test_no_uid_bom_crlf(self):
        for rel in EXPECTED:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"uid" + b"://", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"\r\n", data, rel)


class TestShape(unittest.TestCase):
    def test_project_autoload_and_main_scene(self):
        proj = read("project.godot")
        self.assertIn("config_version=5", proj)
        self.assertIn('run/main_scene="res://main.tscn"', proj)
        self.assertIn('Transition="*res://transition.gd"', proj)

    def test_transition_state_machine_shape(self):
        src = read("transition.gd")
        for token in (
            "extends CanvasLayer",
            "signal transition_finished",
            "fade_duration := 0.25",
            '"idle"', '"fading_out"', '"switching"', '"fading_in"',
            "ERR_BUSY",
            "ERR_FILE_NOT_FOUND",
            "ResourceLoader.exists(path)",
            "change_scene_to_file(_pending_path)",
            "MOUSE_FILTER_STOP",
            "MOUSE_FILTER_IGNORE",
            "layer = 128",
        ):
            self.assertIn(token, src)
        # Alpha is clamped both ways, never overshoots.
        self.assertIn("minf(_alpha + delta / fade_duration, 1.0)", src)
        self.assertIn("maxf(_alpha - delta / fade_duration, 0.0)", src)

    def test_scenes_cross_reference(self):
        main = read("main.tscn")
        second = read("second.tscn")
        self.assertIn('next_scene = "res://second.tscn"', main)
        self.assertIn('next_scene = "res://main.tscn"', second)
        self.assertIn("Scene A", main)
        self.assertIn("Scene B", second)
        for tscn in (main, second):
            self.assertIn('path="res://scene.gd"', tscn)
            self.assertIn("load_steps=2", tscn)

    def test_scene_script_trigger(self):
        src = read("scene.gd")
        self.assertIn('@export var next_scene := ""', src)
        self.assertIn('event.is_action_pressed("ui_accept")', src)
        self.assertIn("Transition.change_scene(next_scene)", src)

    def test_engine_draft_markers(self):
        src = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_TRANSITION_PASS", src)
        self.assertIn("SAMPLE_TRANSITION_FAIL", src)
        self.assertIn("NOT RUN locally", src)


class TestSimulation(unittest.TestCase):
    def test_full_transition_swaps_once_at_full_alpha(self):
        m = TransitionMirror()
        self.assertEqual(m.change_scene("second"), "OK")
        alphas = m.run_until_idle()
        self.assertEqual(m.state, "idle")
        self.assertEqual(m.alpha, 0.0)
        self.assertEqual(m.swaps, ["second"])
        self.assertEqual(m.finished, 1)
        self.assertEqual(max(alphas), 1.0)
        # Fade-out half monotonic up, fade-in half monotonic down.
        peak = alphas.index(1.0)
        self.assertEqual(alphas[: peak + 1], sorted(alphas[: peak + 1]))
        tail = alphas[peak:]
        self.assertEqual(tail, sorted(tail, reverse=True))

    def test_busy_reentry_refused_not_queued(self):
        m = TransitionMirror()
        self.assertEqual(m.change_scene("second"), "OK")
        m.process(1.0 / 60.0)
        self.assertEqual(m.change_scene("main"), "ERR_BUSY")
        m.run_until_idle()
        self.assertEqual(m.swaps, ["second"])  # refused call never ran

    def test_missing_scene_refused_stays_idle(self):
        m = TransitionMirror()
        self.assertEqual(m.change_scene("nope"), "ERR_FILE_NOT_FOUND")
        self.assertFalse(m.is_busy())
        self.assertEqual(m.alpha, 0.0)
        self.assertEqual(m.swaps, [])

    def test_round_trip_and_failed_swap_fades_back(self):
        m = TransitionMirror()
        m.change_scene("second")
        m.run_until_idle()
        m.change_scene("main")
        m.run_until_idle()
        self.assertEqual(m.swaps, ["second", "main"])
        self.assertEqual(m.finished, 2)
        # Swap error: still returns to idle at alpha 0 (old scene).
        m.fail_swap = True
        m.change_scene("second")
        m.run_until_idle()
        self.assertEqual(m.state, "idle")
        self.assertEqual(m.alpha, 0.0)
        self.assertEqual(m.swaps, ["second", "main"])


if __name__ == "__main__":
    unittest.main()
