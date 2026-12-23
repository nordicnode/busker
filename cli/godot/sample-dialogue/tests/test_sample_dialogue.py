"""Static + dialogue-state simulation tests for sample-dialogue.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap/scene alignment, absence of fixture
traps, and typewriter/advance/choice behaviour via a Python
mirror. Engine proof is tests/engine_test.gd, run headless by
whoever has Godot (E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

LINES = [
    {"speaker": "Ada", "text": "Oh! You can see the dialogue box."},
    {"speaker": "Ada", "text": "Ready?",
     "choices": [{"text": "Ready", "next": 3},
                 {"text": "Not yet", "next": 2}]},
    {"speaker": "Ada", "text": "No rush."},
    {"speaker": "Ada", "text": "Either way, bye!"},
]


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class DialogueMirror:
    """Mirror of dialogue.gd state machine (40 chars/second)."""

    CPS = 40.0

    def __init__(self):
        self.active = False
        self.visible = False
        self.lines = []
        self.index = 0
        self.chars = 0.0
        self.choices_visible = False
        self.finished_count = 0

    def start(self, lines):
        if not lines:
            return
        self.lines, self.active, self.visible = lines, True, True
        self._show(0)

    def _show(self, i):
        self.index, self.chars = i, 0.0
        self.choices_visible = False

    @property
    def text(self):
        return self.lines[self.index]["text"]

    def complete(self):
        return self.chars >= len(self.text)

    def _on_complete(self):
        if "choices" in self.lines[self.index]:
            self.choices_visible = True

    def frame(self, delta=1.0 / 60.0):
        if not self.active or self.complete():
            return
        self.chars += self.CPS * delta
        if self.complete():
            self._on_complete()

    def advance(self):
        if not self.active:
            return
        if not self.complete():
            self.chars = float(len(self.text))
            self._on_complete()
            return
        if "choices" in self.lines[self.index]:
            return
        if self.index + 1 < len(self.lines):
            self._show(self.index + 1)
        else:
            self.active = self.visible = False
            self.finished_count += 1

    def choose(self, nxt):
        if 0 <= nxt < len(self.lines):
            self._show(nxt)
        else:
            self.active = self.visible = False
            self.finished_count += 1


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
            ".gitignore", "README.md", "dialogue.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_dialogue.py",
        ])
        for trap in ("secret.gd", ".env", "ignored.gd", "Player.cs"):
            self.assertNotIn(trap, found)

    def test_no_uids_or_crlf(self):
        for rel in ("project.godot", "main.tscn", "main.gd",
                    "dialogue.gd", "tests/engine_test.gd"):
            data = read(rel)
            self.assertNotIn("uid://", data, rel)
            self.assertNotIn("\r", data, rel)

    def test_project_godot_interact_inputmap(self):
        data = read("project.godot")
        self.assertIn("config_version=5", data)
        self.assertIn('run/main_scene="res://main.tscn"', data)
        self.assertIn('"physical_keycode":69', data)   # E
        self.assertIn('"physical_keycode":32', data)   # Space
        self.assertIn('"deadzone": 0.5', data)
        self.assertNotIn("[autoload]", data)

    def test_scene_shape(self):
        data = read("main.tscn")
        self.assertIn("[gd_scene load_steps=3 format=3]", data)
        for node in ('name="Dialogue" type="CanvasLayer"',
                     'name="Panel" type="PanelContainer" '
                     'parent="Dialogue"',
                     'name="Speaker" type="Label"',
                     'name="Text" type="Label"',
                     'name="Choices" type="HBoxContainer"',
                     'name="Hint" type="Label"'):
            self.assertIn(node, data)
        self.assertIn("autowrap_mode = 2", data)

    def test_dialogue_script_shape(self):
        data = read("dialogue.gd")
        self.assertIn("signal finished", data)
        self.assertIn("CHARS_PER_SECOND := 40.0", data)
        self.assertIn('event.is_action_pressed("interact")', data)
        self.assertIn("_started_frame", data)  # start-press guard
        self.assertIn("visible_characters", data)
        self.assertIn("button.pressed.connect(_on_choice.bind(", data)
        main = read("main.gd")
        self.assertIn("_finished_frame", main)  # finish-press guard
        self.assertIn('"next": 3', main)
        self.assertIn('"next": 2', main)

    def test_engine_draft_markers(self):
        data = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_DIALOGUE_PASS", data)
        self.assertIn("SAMPLE_DIALOGUE_FAIL", data)
        self.assertIn("NOT RUN locally", data)


class TestDialogueMirror(unittest.TestCase):
    def setUp(self):
        self.d = DialogueMirror()
        self.d.start(LINES)

    def test_typewriter_reveals_then_completes(self):
        self.assertTrue(self.d.active and self.d.visible)
        self.assertEqual(self.d.index, 0)
        for _ in range(10):
            self.d.frame()
        self.assertGreater(self.d.chars, 0)
        self.assertFalse(self.d.complete())
        for _ in range(200):
            self.d.frame()
        self.assertTrue(self.d.complete())
        self.assertFalse(self.d.choices_visible)

    def test_press_completes_then_advances(self):
        self.d.advance()  # complete line 0, do not skip it
        self.assertEqual(self.d.index, 0)
        self.assertTrue(self.d.complete())
        self.d.advance()
        self.assertEqual(self.d.index, 1)

    def test_choices_block_advance_and_branch(self):
        self.d.advance(); self.d.advance()  # to choice line
        self.d.advance()  # complete -> choices appear
        self.assertTrue(self.d.choices_visible)
        self.d.advance()  # refused
        self.assertEqual(self.d.index, 1)
        self.d.choose(2)  # "Not yet"
        self.assertEqual(self.d.index, 2)
        self.assertEqual(self.d.text, "No rush.")
        self.assertFalse(self.d.choices_visible)

    def test_ready_branch_and_finish_once(self):
        self.d.advance(); self.d.advance(); self.d.advance()
        self.d.choose(3)  # "Ready" jumps over branch line
        self.assertEqual(self.d.index, 3)
        self.d.advance()  # complete final
        self.d.advance()  # finish
        self.assertFalse(self.d.active or self.d.visible)
        self.assertEqual(self.d.finished_count, 1)
        self.d.advance()  # inactive: no-op
        self.assertEqual(self.d.finished_count, 1)

    def test_empty_start_and_bad_choice(self):
        d = DialogueMirror()
        d.start([])
        self.assertFalse(d.active)
        d.start(LINES)
        d.choose(99)
        self.assertFalse(d.active)
        self.assertEqual(d.finished_count, 1)


if __name__ == "__main__":
    unittest.main()
