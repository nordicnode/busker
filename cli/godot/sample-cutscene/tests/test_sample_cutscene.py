"""Static + mirror tests for sample-cutscene. PROTOTYPE."""
import math
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
EXPECTED = {
    ".gitignore", "README.md", "cutscene.gd", "main.gd",
    "main.tscn", "project.godot",
    "tests/engine_test.gd", "tests/test_sample_cutscene.py",
}
TRAPS = (".env", "secret", "ignored.gd")


def read(name):
    return (ROOT / name).read_text()


class Mirror:
    """Python mirror of cutscene.gd sequencing."""

    def __init__(self, actors):
        self.actors = actors  # name -> [x, y]
        self.alpha = 0.0
        self.caption = ""
        self.steps = []
        self.state = "idle"
        self.index = -1
        self.elapsed = 0.0
        self.duration = 0.0
        self.from_pos = None
        self.from_alpha = 0.0
        self.finished = []  # skipped flags
        self.started = []

    def _pos_finite(self, v):
        return isinstance(v, (int, float)) and math.isfinite(v) and v > 0

    def set_steps(self, steps):
        if self.state in ("playing", "paused"):
            return "ERR_BUSY"
        if not steps:
            return "ERR_INVALID_DATA"
        for s in steps:
            t = s.get("type")
            if t == "wait":
                if not self._pos_finite(s.get("seconds")):
                    return "ERR_INVALID_DATA"
            elif t == "say":
                if not s.get("speaker") or not s.get("text"):
                    return "ERR_INVALID_DATA"
                if "seconds" in s and not self._pos_finite(s["seconds"]):
                    return "ERR_INVALID_DATA"
            elif t == "move":
                to = s.get("to")
                if (s.get("actor") not in self.actors
                        or not isinstance(to, tuple)
                        or not all(math.isfinite(c) for c in to)
                        or not self._pos_finite(s.get("seconds"))):
                    return "ERR_INVALID_DATA"
            elif t == "fade":
                a = s.get("to_alpha")
                if (not isinstance(a, (int, float))
                        or not math.isfinite(a) or a < 0 or a > 1
                        or not self._pos_finite(s.get("seconds"))):
                    return "ERR_INVALID_DATA"
            else:
                return "ERR_INVALID_DATA"
        self.steps = list(steps)
        self.state = "idle"
        self.index = -1
        return "OK"

    def _duration_of(self, s):
        if "seconds" in s:
            return float(s["seconds"])
        return max(1.2, len(s["text"]) * 0.05)

    def play(self):
        if self.state in ("playing", "paused"):
            return "ERR_ALREADY_IN_USE"
        if not self.steps:
            return "ERR_UNAVAILABLE"
        self.state = "playing"
        self._start(0)
        return "OK"

    def _start(self, i):
        self.index = i
        self.elapsed = 0.0
        s = self.steps[i]
        self.duration = self._duration_of(s)
        if s["type"] == "say":
            self.caption = f"{s['speaker']}: {s['text']}"
        elif s["type"] == "move":
            self.from_pos = list(self.actors[s["actor"]])
        elif s["type"] == "fade":
            self.from_alpha = self.alpha
        self.started.append(i)

    def _apply(self, s, t):
        if s["type"] == "move":
            a = self.actors[s["actor"]]
            a[0] = self.from_pos[0] + (s["to"][0] - self.from_pos[0]) * t
            a[1] = self.from_pos[1] + (s["to"][1] - self.from_pos[1]) * t
        elif s["type"] == "fade":
            self.alpha = self.from_alpha + (s["to_alpha"] - self.from_alpha) * t

    def _finish(self):
        self._apply(self.steps[self.index], 1.0)
        if self.index + 1 >= len(self.steps):
            self.state = "done"
            self.caption = ""
            self.finished.append(False)
        else:
            self._start(self.index + 1)

    def advance(self, delta):
        if self.state != "playing" or delta <= 0 or not math.isfinite(delta):
            return
        self.elapsed += delta
        if self.elapsed >= self.duration - 1e-9:
            leftover = self.elapsed - self.duration
            self._finish()
            if self.state == "playing" and leftover > 0:
                self.advance(leftover)
        else:
            self._apply(self.steps[self.index],
                        self.elapsed / self.duration)

    def skip_step(self):
        if self.state not in ("playing", "paused"):
            return "ERR_UNAVAILABLE"
        was = self.state == "paused"
        self.state = "playing"
        self._finish()
        if was and self.state == "playing":
            self.state = "paused"
        return "OK"

    def skip_all(self):
        if self.state not in ("playing", "paused"):
            return "ERR_UNAVAILABLE"
        while self.state in ("playing", "paused"):
            last = self.index + 1 >= len(self.steps)
            self._apply(self.steps[self.index], 1.0)
            if last:
                self.state = "done"
                self.caption = ""
                self.finished.append(True)
            else:
                self._start(self.index + 1)
        return "OK"


DEMO = [
    {"type": "say", "speaker": "Ada", "text": "You came. Walk with me."},
    {"type": "move", "actor": "Hero", "to": (520, 536), "seconds": 1.6},
    {"type": "wait", "seconds": 0.4},
    {"type": "fade", "to_alpha": 0.65, "seconds": 0.7},
    {"type": "fade", "to_alpha": 0.0, "seconds": 0.7},
]


def make():
    m = Mirror({"Hero": [160.0, 536.0], "Npc": [640.0, 536.0]})
    assert m.set_steps(DEMO) == "OK"
    return m


class StaticTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for name in found:
            for trap in TRAPS:
                self.assertNotIn(trap, name)

    def test_no_uid_crlf(self):
        for name in EXPECTED:
            data = (ROOT / name).read_bytes()
            self.assertNotIn(b"uid:" + b"//", data, name)
            self.assertNotIn(b"\r\n", data, name)

    def test_project_inputmap(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertNotIn("[autoload]", text)
        for action, code in (("play_cutscene", 67), ("skip_step", 32),
                             ("skip_all", 4194305)):
            self.assertIn(action + "={", text)
            self.assertIn(f'"physical_keycode":{code}', text)
        self.assertEqual(text.count('"deadzone": 0.5'), 3)

    def test_cutscene_shape(self):
        text = read("cutscene.gd")
        for needle in ("signal cutscene_finished(skipped: bool)",
                       "ERR_BUSY", "ERR_ALREADY_IN_USE",
                       "ERR_UNAVAILABLE", "ERR_INVALID_DATA",
                       "func advance(", "func skip_step(",
                       "func skip_all(", "SAY_SECONDS_PER_CHAR"):
            self.assertIn(needle, text)

    def test_main_shape(self):
        text = read("main.gd")
        self.assertIn("is_playing()", text)
        self.assertIn('"type": "move"', text)
        scene = read("main.tscn")
        for node in ('name="Hero"', 'name="Npc"', 'name="Fade"',
                     'name="Caption"'):
            self.assertIn(node, scene)


class MirrorTests(unittest.TestCase):
    def test_play_say_duration_and_caption(self):
        m = make()
        self.assertEqual(m.play(), "OK")
        self.assertEqual(m.caption, "Ada: You came. Walk with me.")
        # 23 chars * 0.05 = 1.15 -> floor 1.2
        m.advance(1.19)
        self.assertEqual(m.index, 0)
        m.advance(0.01)
        self.assertEqual(m.index, 1)

    def test_move_lerp_and_leftover_carry(self):
        m = make()
        m.play()
        m.advance(1.2 + 0.8)  # halfway through the move
        self.assertAlmostEqual(m.actors["Hero"][0], 340.0)
        m.advance(0.8 + 0.4)  # finish move + whole wait
        self.assertEqual(m.actors["Hero"][0], 520.0)
        self.assertEqual(m.index, 3)

    def test_fade_and_natural_finish_once(self):
        m = make()
        m.play()
        m.advance(99.0)
        self.assertEqual(m.state, "done")
        self.assertEqual(m.alpha, 0.0)
        self.assertEqual(m.caption, "")
        self.assertEqual(m.finished, [False])
        m.advance(1.0)
        self.assertEqual(m.finished, [False])

    def test_skip_step_applies_end_state(self):
        m = make()
        m.play()
        self.assertEqual(m.skip_step(), "OK")  # say done
        self.assertEqual(m.skip_step(), "OK")  # move done instantly
        self.assertEqual(m.actors["Hero"][0], 520.0)
        self.assertEqual(m.index, 2)

    def test_skip_all_applies_everything_once(self):
        m = make()
        m.play()
        self.assertEqual(m.skip_all(), "OK")
        self.assertEqual(m.state, "done")
        self.assertEqual(m.actors["Hero"][0], 520.0)
        self.assertEqual(m.alpha, 0.0)
        self.assertEqual(m.finished, [True])
        self.assertEqual(m.skip_all(), "ERR_UNAVAILABLE")

    def test_pause_freezes_and_skip_stays_paused(self):
        m = make()
        m.play()
        m.advance(1.2)
        m.state = "paused"
        m.advance(5.0)
        self.assertEqual(m.actors["Hero"][0], 160.0)
        self.assertEqual(m.skip_step(), "OK")
        self.assertEqual(m.actors["Hero"][0], 520.0)
        self.assertEqual(m.state, "paused")

    def test_refusals_unchanged(self):
        m = Mirror({"Hero": [0.0, 0.0]})
        self.assertEqual(m.play(), "ERR_UNAVAILABLE")
        self.assertEqual(m.set_steps([]), "ERR_INVALID_DATA")
        bad = [
            [{"type": "wait", "seconds": 0}],
            [{"type": "wait", "seconds": float("nan")}],
            [{"type": "say", "speaker": "", "text": "hi"}],
            [{"type": "move", "actor": "Ghost", "to": (1, 2),
              "seconds": 1}],
            [{"type": "move", "actor": "Hero",
              "to": (float("inf"), 2), "seconds": 1}],
            [{"type": "fade", "to_alpha": 1.5, "seconds": 1}],
            [{"type": "dance", "seconds": 1}],
            [{"type": "wait", "seconds": 1},
             {"type": "fade", "to_alpha": -0.1, "seconds": 1}],
        ]
        for steps in bad:
            self.assertEqual(m.set_steps(steps), "ERR_INVALID_DATA", steps)
            self.assertEqual(m.steps, [])
        m2 = make()
        m2.play()
        self.assertEqual(m2.play(), "ERR_ALREADY_IN_USE")
        self.assertEqual(m2.set_steps(DEMO), "ERR_BUSY")
        self.assertEqual(m2.index, 0)

    def test_say_long_text_duration(self):
        m = Mirror({})
        m.set_steps([{"type": "say", "speaker": "A",
                      "text": "x" * 100}])
        m.play()
        self.assertAlmostEqual(m.duration, 5.0)
        m.advance(4.9)
        self.assertEqual(m.state, "playing")
        m.advance(0.1)
        self.assertEqual(m.state, "done")


if __name__ == "__main__":
    unittest.main()
