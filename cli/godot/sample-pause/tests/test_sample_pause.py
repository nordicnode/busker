"""Static + pause-state simulation tests for sample-pause.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap/process-mode alignment, absence of
fixture traps, and toggle/freeze behaviour via a Python mirror.
Engine proof is tests/engine_test.gd, run headless by whoever
has Godot (E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class PauseMirror:
    """Mirror of pause_menu.gd + main.gd interaction."""

    def __init__(self):
        self.paused = False
        self.menu_visible = False
        self.x = 100.0
        self.direction = 1.0
        self.elapsed = 0.0

    def set_paused(self, value):
        self.paused = value
        self.menu_visible = value

    def press_pause(self):
        self.set_paused(not self.paused)

    def resume(self):
        self.set_paused(False)

    def restart(self):
        self.paused = False  # unpause before reload
        self.menu_visible = False
        self.x, self.elapsed = 100.0, 0.0

    def frame(self, delta=1.0 / 60.0):
        if self.paused:
            return  # pausable _process does not run
        self.elapsed += delta
        self.x += 200.0 * self.direction * delta
        if self.x > 1000.0:
            self.direction = -1.0
        elif self.x < 100.0:
            self.direction = 1.0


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
            "pause_menu.gd", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_pause.py",
        ])
        for trap in ("secret.gd", ".env", "ignored.gd", "Player.cs"):
            self.assertNotIn(trap, found)

    def test_no_uids_or_crlf(self):
        for rel in ("project.godot", "main.tscn", "main.gd",
                    "pause_menu.gd", "tests/engine_test.gd"):
            data = read(rel)
            self.assertNotIn("uid://", data, rel)
            self.assertNotIn("\r", data, rel)

    def test_project_godot_pause_inputmap(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertNotIn("[autoload]", text)
        pause = re.search(r"^pause=\{.*\}$", text, re.M)
        self.assertIsNotNone(pause)
        self.assertIn('"physical_keycode":4194305', pause.group(0))
        self.assertIn('"physical_keycode":80', pause.group(0))
        self.assertIn('"deadzone": 0.5', pause.group(0))

    def test_pause_menu_shape(self):
        menu = read("pause_menu.gd")
        for needle in ("extends CanvasLayer",
                       'event.is_action_pressed("pause")',
                       "set_paused(not get_tree().paused)",
                       "get_tree().paused = value",
                       "visible = value",
                       "grab_focus()",
                       "reload_current_scene()",
                       "get_tree().quit()"):
            self.assertIn(needle, menu)
        # Restart must unpause before reloading.
        self.assertLess(menu.index("get_tree().paused = false"),
                        menu.index("reload_current_scene()"))

    def test_scene_process_mode_and_buttons(self):
        scene = read("main.tscn")
        self.assertIn("[gd_scene load_steps=3 format=3]", scene)
        # PauseMenu always processes; Main stays pausable (default).
        menu_block = scene.split('[node name="PauseMenu"')[1]
        self.assertIn("process_mode = 3", menu_block.split("[node")[0])
        self.assertIn("visible = false", menu_block.split("[node")[0])
        main_block = scene.split('[node name="Main"')[1]
        self.assertNotIn("process_mode", main_block.split("[node")[0])
        for button in ("Resume", "Restart", "Quit"):
            self.assertIn('name="%s" type="Button"' % button, scene)

    def test_main_mover_shape(self):
        main = read("main.gd")
        for needle in ("extends Node2D", "func _process(delta",
                       "speed := 200.0", "$Mover", "$Status"):
            self.assertIn(needle, main)
        self.assertNotIn("process_mode", main)


class TestPauseSimulation(unittest.TestCase):
    def test_toggle_freezes_and_resumes(self):
        sim = PauseMirror()
        for _ in range(30):
            sim.frame()
        self.assertGreater(sim.x, 100.0)
        sim.press_pause()
        self.assertTrue(sim.paused and sim.menu_visible)
        frozen = sim.x
        for _ in range(60):
            sim.frame()
        self.assertEqual(sim.x, frozen)
        sim.resume()
        self.assertFalse(sim.paused or sim.menu_visible)
        for _ in range(30):
            sim.frame()
        self.assertNotEqual(sim.x, frozen)

    def test_escape_toggle_round_trip(self):
        sim = PauseMirror()
        sim.press_pause()
        sim.press_pause()
        self.assertFalse(sim.paused or sim.menu_visible)

    def test_restart_unpauses_and_resets(self):
        sim = PauseMirror()
        for _ in range(30):
            sim.frame()
        sim.press_pause()
        sim.restart()
        self.assertFalse(sim.paused or sim.menu_visible)
        self.assertEqual((sim.x, sim.elapsed), (100.0, 0.0))

    def test_bounce_bounds(self):
        sim = PauseMirror()
        for _ in range(60 * 20):
            sim.frame()
            self.assertGreaterEqual(sim.x, 100.0 - 200.0 / 60.0)
            self.assertLessEqual(sim.x, 1000.0 + 200.0 / 60.0)


if __name__ == "__main__":
    unittest.main()
