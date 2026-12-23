"""Static shape + patrol mirror tests for sample-enemy.

PROTOTYPE — NOT SHIPPED. No engine needed; the mirror encodes
the same patrol/wait/chase/contact rules as enemy.gd.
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
    "enemy.gd",
    "enemy.tscn",
    "tests/test_sample_enemy.py",
    "tests/engine_test.gd",
}

TRAPS = (".env", "secret", "ignored", "api_key", "password")


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class EnemyMirror:
    """Same rules as enemy.gd, minus physics."""

    LOSE = 1.4
    SIGHT_H = 80.0

    def __init__(self, home=620.0):
        self.home = home
        self.x = home
        self.y = 542.0
        self.distance = 160.0
        self.speed = 80.0
        self.wait_time = 0.8
        self.sight = 220.0
        self.chase_speed = 130.0
        self.damage = 20
        self.cooldown_time = 1.0
        self.direction = 1
        self.state = "patrol"
        self.target = None
        self.wait_left = 0.0
        self.cooldown_left = 0.0
        self.turns = []
        self.hits = []

    def set_patrol(self, distance, speed, wait):
        if (not math.isfinite(distance) or distance <= 0
                or not math.isfinite(speed) or speed <= 0
                or not math.isfinite(wait) or wait < 0):
            return "ERR_INVALID_PARAMETER"
        self.distance, self.speed, self.wait_time = distance, speed, wait
        return "OK"

    def _in_range(self, rng):
        if self.target is None:
            return False
        return (abs(self.target[0] - self.x) <= rng
                and abs(self.target[1] - self.y) <= self.SIGHT_H)

    def _face_target(self):
        if self.target is None:
            return
        want = 1 if self.target[0] >= self.x else -1
        if want != self.direction:
            self.direction = want
            self.turns.append(want)

    def _turn(self, direction, pause=True):
        self.direction = direction
        self.turns.append(direction)
        if pause and self.wait_time > 0:
            self.wait_left = self.wait_time
            self.state = "wait"

    def try_contact(self):
        if self.cooldown_left > 0:
            return 0
        self.cooldown_left = self.cooldown_time
        self.hits.append(self.damage)
        return self.damage

    def step(self, dt, wall=False):
        if dt <= 0 or not math.isfinite(dt):
            return
        self.cooldown_left = max(0.0, self.cooldown_left - dt)
        if self.state == "chase":
            if not self._in_range(self.sight * self.LOSE):
                self.state = "patrol"
            else:
                self._face_target()
        elif self._in_range(self.sight):
            self.state = "chase"
            self._face_target()
        elif self.state == "wait":
            self.wait_left -= dt
            if self.wait_left <= 0:
                self.state = "patrol"
        vx = {"wait": 0.0, "chase": self.direction * self.chase_speed}.get(
            self.state, self.direction * self.speed)
        self.x += vx * dt
        if self.state == "patrol":
            if self.x <= self.home - self.distance and self.direction < 0:
                self.x = self.home - self.distance
                self._turn(1)
            elif self.x >= self.home + self.distance and self.direction > 0:
                self.x = self.home + self.distance
                self._turn(-1)
            elif wall:
                self._turn(-self.direction)
        elif self.state == "chase" and wall:
            self.state = "patrol"
            self._turn(-self.direction, pause=False)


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
        self.assertIn('"physical_keycode":32', text)
        self.assertNotIn("[autoload]", text)

    def test_enemy_shape(self):
        text = read("enemy.gd")
        for needle in ("extends CharacterBody2D", "signal turned",
                       "signal state_changed", "signal player_hit",
                       "func set_patrol", "func try_contact",
                       "ERR_INVALID_PARAMETER", "is_on_wall()",
                       "LOSE_SIGHT_FACTOR := 1.4",
                       'is_in_group("player")'):
            self.assertIn(needle, text)
        scene = read("enemy.tscn")
        self.assertIn('type="Area2D"', scene)
        self.assertIn('name="Eye"', scene)

    def test_main_shape(self):
        text = read("main.gd")
        for needle in ("enemy.set_target(player)",
                       "enemy.player_hit.connect", "func take_damage",
                       "KNOCKBACK", "_knock_left"):
            self.assertIn(needle, text)
        scene = read("main.tscn")
        self.assertIn('groups=["player"]', scene)
        self.assertIn("position = Vector2(620, 542)", scene)
        # Enemy rests on floor top y=560: 542 + 18 = 560.
        self.assertEqual(542 + 18, 560)

    def test_engine_draft_markers(self):
        text = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_ENEMY_PASS", text)
        self.assertIn("SAMPLE_ENEMY_FAIL", text)


class TestMirror(unittest.TestCase):
    def test_patrol_bounces_and_waits(self):
        e = EnemyMirror()
        e.set_patrol(80.0, 80.0, 0.5)
        for _ in range(70):  # 70 * 1/60 s at 80 px/s = 93 px
            e.step(1 / 60)
            self.assertLessEqual(e.x, 700.0)
        self.assertEqual(e.direction, -1)
        self.assertEqual(e.state, "wait")
        x_at_wait = e.x
        for _ in range(10):
            e.step(1 / 60)
        self.assertEqual(e.x, x_at_wait)  # waits in place

    def test_no_wait_when_zero(self):
        e = EnemyMirror()
        e.set_patrol(10.0, 600.0, 0.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "patrol")
        self.assertEqual(e.direction, -1)

    def test_wall_flip(self):
        e = EnemyMirror()
        e.step(1 / 60, wall=True)
        self.assertEqual(e.direction, -1)
        self.assertEqual(e.state, "wait")

    def test_chase_acquire_and_hysteresis(self):
        e = EnemyMirror()
        e.target = (100.0, 536.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "patrol")  # 520 px away
        e.target = (500.0, 536.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "chase")
        self.assertEqual(e.direction, -1)
        # 260 px away: past sight 220, inside lose range 308.
        e.target = (e.x - 260.0, 536.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "chase")
        e.target = (100.0, 536.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "patrol")

    def test_sight_height_gate(self):
        e = EnemyMirror()
        e.target = (620.0, 200.0)  # directly above, far in y
        e.step(1 / 60)
        self.assertEqual(e.state, "patrol")

    def test_chase_wall_gives_up(self):
        e = EnemyMirror()
        e.target = (500.0, 536.0)
        e.step(1 / 60)
        self.assertEqual(e.state, "chase")
        e.step(1 / 60, wall=True)
        self.assertEqual(e.state, "patrol")

    def test_contact_cooldown(self):
        e = EnemyMirror()
        self.assertEqual(e.try_contact(), 20)
        self.assertEqual(e.try_contact(), 0)
        for _ in range(61):
            e.step(1 / 60)
        self.assertEqual(e.try_contact(), 20)
        self.assertEqual(e.hits, [20, 20])

    def test_config_refusals_unchanged(self):
        e = EnemyMirror()
        for args in ((0, 80, 0.8), (-5, 80, 0.8), (160, 0, 0.8),
                     (160, 80, -0.1), (float("nan"), 80, 0.8),
                     (160, float("inf"), 0.8)):
            self.assertEqual(e.set_patrol(*args),
                             "ERR_INVALID_PARAMETER")
            self.assertEqual((e.distance, e.speed, e.wait_time),
                             (160.0, 80.0, 0.8))
        self.assertEqual(e.set_patrol(120.0, 90.0, 0.0), "OK")
        self.assertEqual((e.distance, e.speed, e.wait_time),
                         (120.0, 90.0, 0.0))


if __name__ == "__main__":
    unittest.main()
