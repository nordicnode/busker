"""Static + timer-simulation tests for standalone sample-coyote.

No Godot engine on this VM: GDScript is NOT executed here. Tests prove
file shape, InputMap/timer alignment with the package coyote task,
absence of fixture traps, and coyote/buffer window behaviour via a
Python mirror of player.gd's timer logic. Engine proof is
tests/engine_test.gd, to be run headless by whoever has Godot
(E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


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
            ".gitignore", "README.md", "main.tscn", "player.gd",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_coyote.py",
        ])
        for trap in ("secret.gd", ".env", "ignored.gd", "Player.cs",
                     "binary.bin", "bom.gd", "crlf.gd"):
            self.assertNotIn(trap, found)

    def test_project_godot_alignment(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertNotIn("[autoload]", text)
        jump = re.search(r"^jump=\{.*\}$", text, re.M)
        self.assertIsNotNone(jump)
        self.assertIn('"physical_keycode":32', jump.group(0))
        self.assertIn('"deadzone": 0.5', jump.group(0))

    def test_player_coyote_shape(self):
        player = read("player.gd")
        for needle in ("extends CharacterBody2D", "get_gravity()",
                       "var coyote_time := 0.10",
                       "var jump_buffer_time := 0.10",
                       "var coyote_timer := 0.0",
                       "var jump_buffer_timer := 0.0",
                       "coyote_timer = coyote_time",
                       "jump_buffer_timer = jump_buffer_time",
                       "if jump_buffer_timer > 0.0 and coyote_timer > 0.0:",
                       "velocity.y = jump_velocity",
                       'Input.is_action_just_pressed("jump")',
                       "move_and_slide()"):
            self.assertIn(needle, player)
        # Timers consumed on jump (no double jump from stale windows).
        self.assertIn("\t\tcoyote_timer = 0.0\n\t\tjump_buffer_timer = 0.0",
                      player)
        for bad in ("File.new(", "export var", "yield(", "Game."):
            self.assertNotIn(bad, player)

    def test_scene_ledge_geometry(self):
        scene = read("main.tscn")
        self.assertIn("[gd_scene load_steps=4 format=3]", scene)
        self.assertNotIn("uid://", scene)
        self.assertIn("size = Vector2(32, 48)", scene)
        self.assertIn("size = Vector2(400, 32)", scene)
        self.assertIn("position = Vector2(100, 100)", scene)
        self.assertIn("position = Vector2(200, 140)", scene)
        # Player bottom 124 = floor top 124; ledge spans x 0..400,
        # so walking right leaves the floor (coyote window testable).
        self.assertEqual(100 + 48 // 2, 140 - 32 // 2)
        self.assertEqual(200 - 400 // 2, 0)
        self.assertEqual(200 + 400 // 2, 400)


def simulate(frames):
    """Mirror of player.gd timer logic. frames: list of
    (on_floor, jump_just_pressed). Returns list of frame indices
    where a jump fired. delta = 1/60."""
    delta = 1.0 / 60.0
    coyote = buffer = 0.0
    fired = []
    for i, (on_floor, pressed) in enumerate(frames):
        coyote = 0.10 if on_floor else max(coyote - delta, 0.0)
        buffer = 0.10 if pressed else max(buffer - delta, 0.0)
        if buffer > 0.0 and coyote > 0.0:
            fired.append(i)
            coyote = buffer = 0.0
    return fired


class TestTimerWindows(unittest.TestCase):
    def test_ground_jump_fires_once(self):
        frames = [(True, False)] * 5 + [(True, True)] + \
            [(False, False)] * 10
        self.assertEqual(simulate(frames), [5])

    def test_coyote_press_within_window_fires(self):
        # Leave floor, press 3 frames later (~0.05 s < 0.10 s).
        frames = [(True, False)] * 5 + [(False, False)] * 3 + \
            [(False, True)] + [(False, False)] * 10
        self.assertEqual(simulate(frames), [8])

    def test_coyote_press_after_window_does_not_fire(self):
        # Press 10 frames after leaving (~0.167 s > 0.10 s).
        frames = [(True, False)] * 5 + [(False, False)] * 10 + \
            [(False, True)] + [(False, False)] * 10
        self.assertEqual(simulate(frames), [])

    def test_buffered_press_before_landing_fires_on_land(self):
        # Press 3 frames before landing; fires the frame floor returns.
        frames = [(False, False)] * 5 + [(False, True)] + \
            [(False, False)] * 2 + [(True, False)] * 5
        self.assertEqual(simulate(frames), [8])

    def test_stale_buffer_does_not_fire_on_late_landing(self):
        frames = [(False, True)] + [(False, False)] * 10 + \
            [(True, False)] * 5
        self.assertEqual(simulate(frames), [])

    def test_no_double_jump_from_consumed_timers(self):
        frames = [(True, True)] + [(False, False)] * 3 + \
            [(False, False)] * 10
        self.assertEqual(simulate(frames), [0])


if __name__ == "__main__":
    unittest.main()
