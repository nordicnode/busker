import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, NOT_FOUND = 0, 2, 7
INVALID_DATA, INVALID_PARAMETER = 30, 31
STATUSES = ["not_started", "active", "completed", "skipped"]
STEPS = [
    {"id": "move", "trigger": "moved", "hint_after": 8.0,
     "title": "Move", "body": "Walk with the arrow keys.",
     "hint": "Hold Right to walk toward the coin."},
    {"id": "jump", "trigger": "jumped", "hint_after": 8.0,
     "title": "Jump", "body": "Press Space to jump.",
     "hint": "Space jumps; you must be on the ground."},
    {"id": "collect", "trigger": "collected", "hint_after": 10.0,
     "title": "Collect", "body": "Pick up the coin with E.",
     "hint": "Stand by the coin and press E."},
    {"id": "dash", "trigger": "dashed", "hint_after": 10.0,
     "title": "Dash", "body": "Dash with Shift.",
     "hint": "Shift dashes in the direction you face."},
    {"id": "finish", "trigger": "reached_goal", "hint_after": 12.0,
     "title": "Reach the goal",
     "body": "Walk to the flag on the right.",
     "hint": "Keep walking right until you reach the flag."},
]


class Tutorial:
    def __init__(self):
        self.status, self.index = "not_started", -1
        self.completed = self.skipped = 0
        self.furthest, self.elapsed = -1, 0.0
        self.wrong, self.hint = 0, False
        self.log = []

    def is_active(self):
        return self.status == "active"

    def should_show(self):
        return self.status in ("not_started", "active")

    def has_finished(self):
        return self.status in ("completed", "skipped")

    def current_step(self):
        return dict(STEPS[self.index]) if self.is_active() else {}

    def progress_fraction(self):
        return (self.completed + self.skipped) / len(STEPS)

    def _begin(self, index):
        self.status, self.index = "active", index
        self.furthest = max(self.furthest, index)
        self.elapsed, self.wrong, self.hint = 0.0, 0, False
        self.log.append(f"started:{index}:{STEPS[index]['id']}")

    def _advance(self):
        if self.index + 1 >= len(STEPS):
            self.status, self.index = "completed", len(STEPS)
            self.elapsed, self.wrong, self.hint = 0.0, 0, False
            self.log.append("tutorial_completed")
        else:
            self._begin(self.index + 1)

    def start(self):
        if self.is_active():
            return OK
        if self.has_finished():
            return UNAVAILABLE
        self._begin(0)
        return OK

    def restart(self):
        self.completed = self.skipped = 0
        self.furthest = -1
        self._begin(0)
        return OK

    def reset(self):
        self.__init__()

    def _show_hint(self):
        if self.hint or not self.is_active():
            return False
        self.hint = True
        self.log.append(
            f"hint:{self.index}:{STEPS[self.index]['id']}")
        return True

    def notify(self, event):
        if not event:
            return INVALID_PARAMETER
        if not self.is_active():
            return UNAVAILABLE
        if event != STEPS[self.index]["trigger"]:
            self.wrong += 1
            if self.wrong >= 3:
                self._show_hint()
            return UNAVAILABLE
        done = self.index
        self.completed += 1
        self.log.append(f"completed:{done}:{STEPS[done]['id']}")
        self._advance()
        return OK

    def skip_step(self):
        if not self.is_active():
            return UNAVAILABLE
        done = self.index
        self.skipped += 1
        self.log.append(f"skipped:{done}:{STEPS[done]['id']}")
        self._advance()
        return OK

    def skip_all(self):
        if self.has_finished():
            return UNAVAILABLE
        self.status, self.index = "skipped", len(STEPS)
        self.elapsed, self.wrong, self.hint = 0.0, 0, False
        self.log.append("tutorial_skipped")
        return OK

    def request_hint(self):
        if not self.is_active():
            return UNAVAILABLE
        self._show_hint()
        return OK

    def advance_time(self, delta):
        if not math.isfinite(delta) or delta < 0:
            return INVALID_PARAMETER
        if not self.is_active() or delta == 0:
            return OK
        self.elapsed += delta
        if self.elapsed >= STEPS[self.index]["hint_after"]:
            self._show_hint()
        return OK

    def load_dict(self, data):
        known = {"status", "index", "completed_steps",
                 "skipped_steps", "furthest"}
        if set(data) - known:
            return INVALID_DATA
        status = data.get("status", "not_started")
        index = data.get("index", -1)
        completed = data.get("completed_steps", 0)
        skipped = data.get("skipped_steps", 0)
        furthest = data.get("furthest", -1)
        if status not in STATUSES:
            return INVALID_DATA
        for value in (index, completed, skipped, furthest):
            if not isinstance(value, int) \
                    or isinstance(value, bool):
                return INVALID_DATA
        count = len(STEPS)
        if not -1 <= index <= count or completed < 0 \
                or skipped < 0 or completed + skipped > count \
                or not -1 <= furthest < count:
            return INVALID_DATA
        if status == "not_started" and (
                index != -1 or completed or skipped):
            return INVALID_DATA
        if status == "active" and (
                not 0 <= index < count
                or completed + skipped != index
                or furthest < index):
            return INVALID_DATA
        if status == "completed" and (
                index != count
                or completed + skipped != count
                or furthest != count - 1):
            return INVALID_DATA
        if status == "skipped" and (
                index != count
                or completed + skipped >= count):
            return INVALID_DATA
        self.status, self.index = status, index
        self.completed, self.skipped = completed, skipped
        self.furthest = furthest
        self.elapsed, self.wrong, self.hint = 0.0, 0, False
        return OK


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(
            str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "main.gd", "main.tscn", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_tutorial.py",
            "tutorial.gd"])
        for rel in found:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r", data, rel)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"uid" + b"://", data, rel)
            for trap in (b"." + b"env", b"sec" + b"ret",
                         b"ignored" + b".gd"):
                self.assertNotIn(trap, data.lower(), rel)

    def test_project_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("config_version=5", project)
        self.assertIn("show_hint={", project)
        self.assertIn('"physical_keycode":72', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertNotIn("[autoload]", project)
        self.assertIn('run/main_scene="res://main.tscn"', project)

    def test_source_shape_and_step_data(self):
        source = read("tutorial.gd")
        self.assertTrue(source.startswith("extends RefCounted"))
        for token in ("signal step_started", "signal hint_shown",
                      "signal tutorial_completed",
                      "signal tutorial_skipped", "func notify",
                      "func skip_step", "func skip_all",
                      "func advance_time", "ERR_INVALID_DATA",
                      "cfg.load"):
            self.assertIn(token, source)
        # Every mirror step string must exist in the GDScript.
        for step in STEPS:
            for key in ("id", "trigger", "title", "body", "hint"):
                self.assertIn(f'"{step[key]}"', source)
            self.assertIn(str(step["hint_after"]), source)
        ids = [s["id"] for s in STEPS]
        triggers = [s["trigger"] for s in STEPS]
        self.assertEqual(len(set(ids)), len(ids))
        self.assertEqual(len(set(triggers)), len(triggers))
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_TUTORIAL_PASS", engine)
        self.assertIn("SAMPLE_TUTORIAL_FAIL", engine)


class MirrorTests(unittest.TestCase):
    def test_defaults_and_prestart_refusals(self):
        t = Tutorial()
        self.assertEqual(t.status, "not_started")
        self.assertTrue(t.should_show())
        self.assertFalse(t.has_finished())
        self.assertEqual(t.current_step(), {})
        self.assertEqual(t.notify("moved"), UNAVAILABLE)
        self.assertEqual(t.notify(""), INVALID_PARAMETER)
        self.assertEqual(t.skip_step(), UNAVAILABLE)
        self.assertEqual(t.request_hint(), UNAVAILABLE)
        self.assertEqual(t.advance_time(5.0), OK)
        self.assertEqual(t.elapsed, 0.0)
        self.assertEqual(t.log, [])

    def test_start_idempotent_and_wrong_event_hint(self):
        t = Tutorial()
        self.assertEqual(t.start(), OK)
        self.assertEqual(t.current_step()["id"], "move")
        self.assertEqual(t.start(), OK)
        self.assertEqual(t.log, ["started:0:move"])
        self.assertEqual(t.notify("jumped"), UNAVAILABLE)
        self.assertEqual(t.notify("dashed"), UNAVAILABLE)
        self.assertFalse(t.hint)
        self.assertEqual(t.notify("collected"), UNAVAILABLE)
        self.assertTrue(t.hint)
        self.assertEqual(t.wrong, 3)
        self.assertEqual(t.index, 0)

    def test_full_sequence_signal_order(self):
        t = Tutorial()
        t.start()
        for event in ("moved", "jumped", "collected",
                      "dashed", "reached_goal"):
            self.assertEqual(t.notify(event), OK)
        self.assertEqual(t.status, "completed")
        self.assertEqual(t.progress_fraction(), 1.0)
        self.assertFalse(t.should_show())
        self.assertEqual(t.log, [
            "started:0:move", "completed:0:move",
            "started:1:jump", "completed:1:jump",
            "started:2:collect", "completed:2:collect",
            "started:3:dash", "completed:3:dash",
            "started:4:finish", "completed:4:finish",
            "tutorial_completed"])
        self.assertEqual(t.notify("moved"), UNAVAILABLE)
        self.assertEqual(t.start(), UNAVAILABLE)
        self.assertEqual(t.skip_all(), UNAVAILABLE)

    def test_timed_and_requested_hint(self):
        t = Tutorial()
        t.start()
        self.assertEqual(t.advance_time(-1.0), INVALID_PARAMETER)
        self.assertEqual(t.advance_time(math.nan),
                         INVALID_PARAMETER)
        self.assertEqual(t.advance_time(math.inf),
                         INVALID_PARAMETER)
        self.assertEqual(t.elapsed, 0.0)
        t.advance_time(7.0)
        self.assertFalse(t.hint)
        t.advance_time(1.0)
        self.assertTrue(t.hint)
        t.notify("moved")
        self.assertFalse(t.hint)
        self.assertEqual(t.request_hint(), OK)
        self.assertTrue(t.hint)
        log_len = len(t.log)
        self.assertEqual(t.request_hint(), OK)
        self.assertEqual(len(t.log), log_len)

    def test_skip_step_and_last_step_skip_completes(self):
        t = Tutorial()
        t.start()
        t.notify("moved")
        self.assertEqual(t.skip_step(), OK)
        self.assertEqual((t.index, t.skipped), (2, 1))
        self.assertAlmostEqual(t.progress_fraction(), 0.4)
        for _ in range(3):
            self.assertEqual(t.skip_step(), OK)
        self.assertEqual(t.status, "completed")
        self.assertEqual((t.completed, t.skipped), (1, 4))
        self.assertEqual(t.skip_step(), UNAVAILABLE)

    def test_skip_all_before_and_mid_run(self):
        t = Tutorial()
        self.assertEqual(t.skip_all(), OK)
        self.assertEqual(t.status, "skipped")
        self.assertFalse(t.should_show())
        self.assertEqual(t.skip_all(), UNAVAILABLE)
        t.restart()
        t.notify("moved")
        t.notify("jumped")
        self.assertEqual(t.skip_all(), OK)
        self.assertEqual(t.completed, 2)
        self.assertEqual(t.furthest, 2)

    def test_restart_and_reset(self):
        t = Tutorial()
        t.start()
        t.notify("moved")
        t.skip_step()
        self.assertEqual(t.restart(), OK)
        self.assertEqual(
            (t.index, t.completed, t.skipped, t.furthest),
            (0, 0, 0, 0))
        t.notify("moved")
        t.reset()
        self.assertEqual(t.status, "not_started")
        self.assertEqual(t.index, -1)
        self.assertTrue(t.should_show())
        self.assertEqual(t.log, [])

    def test_load_roundtrip_and_defaults(self):
        t = Tutorial()
        self.assertEqual(t.load_dict({}), OK)
        self.assertEqual(t.status, "not_started")
        self.assertEqual(t.load_dict({
            "status": "active", "index": 2,
            "completed_steps": 1, "skipped_steps": 1,
            "furthest": 2}), OK)
        self.assertEqual(t.current_step()["id"], "collect")
        self.assertEqual(t.load_dict({
            "status": "completed", "index": 5,
            "completed_steps": 4, "skipped_steps": 1,
            "furthest": 4}), OK)
        self.assertEqual(t.load_dict({
            "status": "skipped", "index": 5,
            "completed_steps": 1, "skipped_steps": 0,
            "furthest": 1}), OK)

    def test_corrupt_loads_unchanged(self):
        t = Tutorial()
        t.start()
        t.notify("moved")
        before = (t.status, t.index, t.completed, t.furthest)
        corrupt = [
            {"status": "bogus"},
            {"status": "active", "index": 9},
            {"status": "active", "index": 1,
             "completed_steps": 0, "skipped_steps": 0,
             "furthest": 1},
            {"status": "active", "index": 1,
             "completed_steps": 1, "furthest": 0},
            {"status": "completed", "index": 5,
             "completed_steps": 3, "skipped_steps": 1,
             "furthest": 4},
            {"status": "skipped", "index": 5,
             "completed_steps": 5, "furthest": 4},
            {"status": "not_started", "index": 0},
            {"status": "active", "index": "1"},
            {"status": "active", "index": True},
            {"unknown_key": 1},
        ]
        for data in corrupt:
            self.assertEqual(t.load_dict(data), INVALID_DATA, data)
            self.assertEqual(
                (t.status, t.index, t.completed, t.furthest),
                before, data)


if __name__ == "__main__":
    unittest.main()
