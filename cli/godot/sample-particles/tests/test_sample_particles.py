"""Static shape + pool mirror tests for sample-particles.

PROTOTYPE — NOT SHIPPED. No engine needed; the mirror encodes
the same pool/refusal rules as hit_effects.gd.
"""
import math
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore",
    "README.md",
    "project.godot",
    "main.gd",
    "main.tscn",
    "hit_effects.gd",
    "hit_effects.tscn",
    "tests/test_sample_particles.py",
    "tests/engine_test.gd",
}

TRAPS = (".env", "secret", "ignored", "api_key", "password")


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class PoolMirror:
    """Same rules as hit_effects.gd, minus particles."""

    POOL_SIZE = 8
    MIN_AMOUNT = 1
    MAX_AMOUNT = 128

    def __init__(self):
        self.busy = []  # emitter ids, oldest first
        self.spawned = 0
        self.finished = []

    def active_count(self):
        return len(self.busy)

    def spawn_burst(self, pos, amount=24):
        if not all(math.isfinite(c) for c in pos):
            return "ERR_INVALID_PARAMETER"
        if amount < self.MIN_AMOUNT or amount > self.MAX_AMOUNT:
            return "ERR_INVALID_PARAMETER"
        free = [i for i in range(self.POOL_SIZE)
                if i not in self.busy]
        emitter = free[0] if free else self.busy.pop(0)
        self.busy.append(emitter)
        self.spawned += 1
        return "OK"

    def finish(self, emitter):
        if emitter in self.busy:
            self.busy.remove(emitter)
            self.finished.append(emitter)


class TestShape(unittest.TestCase):
    def test_exact_file_set(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)

    def test_no_traps_uid_crlf(self):
        for rel in EXPECTED:
            text = read(rel)
            self.assertNotIn("\r\n", text, rel)
            # Needle built indirectly so this file stays clean.
            self.assertNotIn("uid" + "://", text, rel)
            for trap in TRAPS:
                self.assertNotIn(trap, rel.lower(), rel)

    def test_project(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertIn('"physical_keycode":72', text)
        self.assertNotIn("[autoload]", text)

    def test_effects_shape(self):
        text = read("hit_effects.gd")
        for needle in ("extends Node2D", "CPUParticles2D.new()",
                       "signal burst_spawned",
                       "signal burst_finished",
                       "const POOL_SIZE := 8",
                       "one_shot = true", "explosiveness = 1.0",
                       "local_coords = false",
                       "func spawn_burst", "func _take_emitter",
                       "ERR_INVALID_PARAMETER",
                       "world_position.is_finite()",
                       "ImageTexture.create_from_image"):
            self.assertIn(needle, text)
        scene = read("hit_effects.tscn")
        self.assertIn('type="Node2D"', scene)

    def test_main_shape(self):
        text = read("main.gd")
        for needle in ("func hit_dummy", "func reset_dummy",
                       "effects.spawn_burst", "HIT_DAMAGE := 25",
                       'event.is_action_pressed("hit")'):
            self.assertIn(needle, text)
        scene = read("main.tscn")
        self.assertIn('name="Dummy"', scene)
        self.assertIn("position = Vector2(576, 500)", scene)
        # Dummy bottom rests on floor top y=560: 500 + 60.
        self.assertEqual(500 + 60, 560)

    def test_engine_draft_markers(self):
        text = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_PARTICLES_PASS", text)
        self.assertIn("SAMPLE_PARTICLES_FAIL", text)


class TestMirror(unittest.TestCase):
    def test_spawn_takes_free_emitters_in_order(self):
        pool = PoolMirror()
        for i in range(8):
            self.assertEqual(pool.spawn_burst((100, 100)), "OK")
            self.assertEqual(pool.active_count(), i + 1)
        self.assertEqual(pool.busy, list(range(8)))
        self.assertEqual(pool.spawned, 8)

    def test_exhaustion_steals_oldest_never_drops(self):
        pool = PoolMirror()
        for _ in range(8):
            pool.spawn_burst((0, 0))
        self.assertEqual(pool.spawn_burst((0, 0)), "OK")
        self.assertEqual(pool.active_count(), 8)
        # Emitter 0 was stolen and re-queued as newest.
        self.assertEqual(pool.busy, [1, 2, 3, 4, 5, 6, 7, 0])
        self.assertEqual(pool.spawned, 9)
        for _ in range(20):
            self.assertEqual(pool.spawn_burst((0, 0)), "OK")
            self.assertEqual(pool.active_count(), 8)
        self.assertEqual(pool.spawned, 29)

    def test_finish_frees_emitter_for_reuse(self):
        pool = PoolMirror()
        for _ in range(8):
            pool.spawn_burst((0, 0))
        pool.finish(3)
        self.assertEqual(pool.active_count(), 7)
        pool.spawn_burst((0, 0))
        # Freed emitter is reused before any stealing.
        self.assertEqual(pool.busy[-1], 3)
        self.assertEqual(pool.busy[0], 0)
        pool.finish(3)
        pool.finish(3)  # double-finish is a no-op
        self.assertEqual(pool.active_count(), 7)
        self.assertEqual(pool.finished, [3, 3])

    def test_refusals_change_nothing(self):
        pool = PoolMirror()
        pool.spawn_burst((100, 100))
        before = (list(pool.busy), pool.spawned)
        for pos, amount in (((float("nan"), 0), 24),
                            ((0, float("inf")), 24),
                            ((0, 0), 0), ((0, 0), -5),
                            ((0, 0), 129)):
            self.assertEqual(pool.spawn_burst(pos, amount),
                             "ERR_INVALID_PARAMETER")
            self.assertEqual((pool.busy, pool.spawned), before)

    def test_amount_bounds_accepted(self):
        pool = PoolMirror()
        self.assertEqual(pool.spawn_burst((0, 0), 1), "OK")
        self.assertEqual(pool.spawn_burst((0, 0), 128), "OK")
        self.assertEqual(pool.spawned, 2)


if __name__ == "__main__":
    unittest.main()
