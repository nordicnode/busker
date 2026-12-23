"""Static + JSON-contract tests for the standalone sample-save project.

No Godot engine on this VM: GDScript is NOT executed here. These tests
prove file shape, schema/InputMap alignment with the Busker package,
absence of fixture traps, and the save JSON contract via a Python
mirror of game.gd's guards. Engine proof is tests/engine_test.gd,
to be run headless by whoever has Godot (E1/E2 owed).
PROTOTYPE — NOT SHIPPED.
"""
import json
import math
import os
import re
import tempfile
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
        # save_system.gd + its test are the repo's own save system,
        # kept alongside the consolidated template (PR #67).
        self.assertEqual(sorted(found), [
            ".gitignore", "README.md", "game.gd", "main.tscn",
            "player.gd", "project.godot", "save_system.gd",
            "tests/engine_test.gd", "tests/test_sample_save.py",
            "tests/test_save_system.gd",
        ])
        # Fixture traps explicitly absent.
        for trap in ("secret.gd", ".env", "ignored.gd", "Player.cs",
                     "binary.bin", "bom.gd", "crlf.gd"):
            self.assertNotIn(trap, found)

    def test_project_godot_alignment(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertIn('Game="*res://game.gd"', text)
        jump = re.search(r"^jump=\{.*\}$", text, re.M)
        self.assertIsNotNone(jump)
        self.assertIn('"physical_keycode":32', jump.group(0))  # Space
        self.assertIn('"deadzone": 0.5', jump.group(0))

    def test_game_gd_schema(self):
        text = read("game.gd")
        for needle in ('const SAVE_PATH := "user://save.json"',
                       "const SAVE_VERSION := 1",
                       "func save_game() -> Error:",
                       "func load_game() -> Error:",
                       "func delete_save() -> Error:",
                       '"version": SAVE_VERSION',
                       '"score": score',
                       '"player_position": [player_position.x, player_position.y]',
                       "ERR_FILE_NOT_FOUND", "ERR_INVALID_DATA",
                       "is_finite"):
            self.assertIn(needle, text)
        # No Godot 3 idioms.
        for bad in ("File.new(", "JSON.parse(", "export var", "yield("):
            self.assertNotIn(bad, text)

    def test_player_and_scene_geometry(self):
        player = read("player.gd")
        for needle in ("extends CharacterBody2D", "get_gravity()",
                       'Input.is_action_just_pressed("jump")',
                       "is_on_floor()", "Game.load_game()",
                       "func save_progress() -> Error:"):
            self.assertIn(needle, player)
        scene = read("main.tscn")
        self.assertIn("[gd_scene load_steps=4 format=3]", scene)
        self.assertNotIn("uid://", scene)  # no hand-authored UID
        self.assertIn("size = Vector2(32, 48)", scene)
        self.assertIn("size = Vector2(1152, 32)", scene)
        self.assertIn("position = Vector2(100, 100)", scene)
        self.assertIn("position = Vector2(576, 140)", scene)
        # Player bottom 100+24=124; floor top 140-16=124: exact rest.
        self.assertEqual(100 + 48 // 2, 140 - 32 // 2)


def _finite_number(value):
    return (isinstance(value, (int, float))
            and not isinstance(value, bool)
            and math.isfinite(value))


def mirror_load(path):
    """Python mirror of game.gd load_game() guards. Returns
    (error_name, score, position)."""
    if not os.path.exists(path):
        return ("ERR_FILE_NOT_FOUND", 0, (0.0, 0.0))
    with open(path, encoding="utf-8") as fh:
        try:
            data = json.load(fh)
        except ValueError:
            return ("ERR_INVALID_DATA", 0, (0.0, 0.0))
    if not isinstance(data, dict):
        return ("ERR_INVALID_DATA", 0, (0.0, 0.0))
    version = data.get("version", 0)
    if not _finite_number(version) or int(version) != 1:
        return ("ERR_INVALID_DATA", 0, (0.0, 0.0))
    score = data.get("score", 0)
    if not _finite_number(score):
        return ("ERR_INVALID_DATA", 0, (0.0, 0.0))
    pos = data.get("player_position", [0.0, 0.0])
    if (not isinstance(pos, list) or len(pos) != 2
            or not all(_finite_number(v) for v in pos)):
        return ("ERR_INVALID_DATA", 0, (0.0, 0.0))
    return ("OK", int(score), (float(pos[0]), float(pos[1])))


class TestSaveContract(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "save.json")

    def write(self, obj):
        with open(self.path, "w", encoding="utf-8") as fh:
            if isinstance(obj, str):
                fh.write(obj)
            else:
                json.dump(obj, fh)

    def test_missing_roundtrip_delete(self):
        self.assertEqual(mirror_load(self.path)[0], "ERR_FILE_NOT_FOUND")
        self.write({"version": 1, "score": 7,
                    "player_position": [12.5, -3.0]})
        self.assertEqual(mirror_load(self.path),
                         ("OK", 7, (12.5, -3.0)))
        os.remove(self.path)
        self.assertEqual(mirror_load(self.path)[0], "ERR_FILE_NOT_FOUND")

    def test_invalid_saves_rejected(self):
        cases = [
            "not json{",
            [1, 2],
            {"version": 2, "score": 0, "player_position": [0, 0]},
            {"version": "1", "score": 0, "player_position": [0, 0]},
            {"version": True, "score": 0, "player_position": [0, 0]},
            {"version": 1, "score": "7", "player_position": [0, 0]},
            {"version": 1, "score": 0, "player_position": "0,0"},
            {"version": 1, "score": 0, "player_position": [0]},
            {"version": 1, "score": 0, "player_position": [[], 0]},
            {"version": 1, "score": 0, "player_position": [True, 0]},
            '{"version": 1, "score": NaN, "player_position": [0, 0]}',
            '{"version": 1, "score": 0, "player_position": [Infinity, 0]}',
        ]
        for case in cases:
            self.write(case)
            self.assertEqual(mirror_load(self.path)[0],
                             "ERR_INVALID_DATA", repr(case))

    def test_defaults_for_missing_fields(self):
        self.write({"version": 1})
        self.assertEqual(mirror_load(self.path), ("OK", 0, (0.0, 0.0)))


if __name__ == "__main__":
    unittest.main()
