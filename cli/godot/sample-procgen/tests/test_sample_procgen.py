"""Static shape + Python mirror for sample-procgen.

PROTOTYPE — NOT SHIPPED. The mirror replicates
procgen.gd rules (including the exact 32-bit LCG)
so behaviour is verified without a Godot binary
(none on this VM; engine proof E1/E2 owed via HAL).
"""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OK, INVALID, INVALID_DATA, NOT_FOUND = 0, 31, 30, 7
MIN_W, MAX_W, MIN_H, MAX_H = 24, 80, 18, 60
MIN_R, MAX_R, MAX_SEED = 3, 20, 4294967295
DEF = (12345, 48, 30, 8)


def params_valid(seed, w, h, rooms):
    return (isinstance(seed, int)
            and not isinstance(seed, bool)
            and 0 <= seed <= MAX_SEED
            and MIN_W <= w <= MAX_W
            and MIN_H <= h <= MAX_H
            and MIN_R <= rooms <= MAX_R)


class ProcGen:
    def __init__(self):
        self.log = []
        self.seed, self.width = DEF[0], DEF[1]
        self.height, self.room_target = DEF[2], DEF[3]
        self.grid, self.rooms = [], []
        self.spawn = self.exit = (0, 0)
        self.pickups, self.enemies = [], []
        self.generate(*DEF)

    def _next(self):
        self._rng = (self._rng * 1664525
                     + 1013904223) & MAX_SEED
        return self._rng

    def _below(self, n):
        return self._next() % n

    def generate(self, seed, width, height, rooms):
        if not params_valid(seed, width, height, rooms):
            return {"ok": False, "error": INVALID,
                    "rooms_placed": len(self.rooms),
                    "floor_count": self.floor_count()}
        self._rng = seed
        grid = [list("#" * width) for _ in range(height)]
        placed, attempts = [], rooms * 20
        while len(placed) < rooms and attempts > 0:
            attempts -= 1
            w, h = 4 + self._below(7), 3 + self._below(6)
            x = 1 + self._below(width - w - 1)
            y = 1 + self._below(height - h - 1)
            if any(x < r["x"] + r["w"] + 1
                   and r["x"] < x + w + 1
                   and y < r["y"] + r["h"] + 1
                   and r["y"] < y + h + 1
                   for r in placed):
                continue
            for ry in range(y, y + h):
                for rx in range(x, x + w):
                    grid[ry][rx] = "."
            placed.append({"x": x, "y": y, "w": w, "h": h,
                           "cx": x + w // 2,
                           "cy": y + h // 2})
        if len(placed) < 2:
            return {"ok": False, "error": INVALID_DATA,
                    "rooms_placed": len(self.rooms),
                    "floor_count": self.floor_count()}

        def carve_h(x1, x2, y):
            for x in range(min(x1, x2), max(x1, x2) + 1):
                grid[y][x] = "."

        def carve_v(y1, y2, x):
            for y in range(min(y1, y2), max(y1, y2) + 1):
                grid[y][x] = "."

        for i in range(1, len(placed)):
            ax, ay = placed[i - 1]["cx"], placed[i - 1]["cy"]
            bx, by = placed[i]["cx"], placed[i]["cy"]
            if self._below(2) == 0:
                carve_h(ax, bx, ay)
                carve_v(ay, by, bx)
            else:
                carve_v(ay, by, ax)
                carve_h(ax, bx, by)
        spawn = (placed[0]["cx"], placed[0]["cy"])
        exit_tile = (placed[-1]["cx"], placed[-1]["cy"])
        free = [(x, y) for y in range(height)
                for x in range(width)
                if grid[y][x] == "."
                and (x, y) not in (spawn, exit_tile)]
        pickups, enemies = [], []
        for _ in range(len(placed)):
            if free:
                pickups.append(
                    free.pop(self._below(len(free))))
        for _ in range(len(placed) // 2):
            if free:
                enemies.append(
                    free.pop(self._below(len(free))))
        self.seed, self.width = seed, width
        self.height, self.room_target = height, rooms
        self.grid = ["".join(r) for r in grid]
        self.rooms, self.spawn, self.exit = \
            placed, spawn, exit_tile
        self.pickups, self.enemies = pickups, enemies
        self.log.append("generated:%d" % seed)
        return {"ok": True, "error": OK,
                "rooms_placed": len(placed),
                "floor_count": self.floor_count()}

    def regenerate_next(self):
        return self.generate((self.seed + 1) & MAX_SEED,
                             self.width, self.height,
                             self.room_target)

    def tile_at(self, x, y):
        if not (0 <= x < self.width
                and 0 <= y < self.height):
            return "#"
        return self.grid[y][x]

    def is_floor(self, x, y):
        return self.tile_at(x, y) == "."

    def floor_count(self):
        return sum(r.count(".") for r in self.grid)

    def ascii_map(self):
        rows = [list(r) for r in self.grid]
        for x, y in self.pickups:
            rows[y][x] = "*"
        for x, y in self.enemies:
            rows[y][x] = "e"
        rows[self.exit[1]][self.exit[0]] = "E"
        rows[self.spawn[1]][self.spawn[0]] = "S"
        return "\n".join("".join(r) for r in rows)

    def flood(self, start):
        if not self.is_floor(*start):
            return set()
        seen, queue = {start}, [start]
        while queue:
            x, y = queue.pop()
            for nxt in [(x + 1, y), (x - 1, y),
                        (x, y + 1), (x, y - 1)]:
                if nxt not in seen \
                        and self.is_floor(*nxt):
                    seen.add(nxt)
                    queue.append(nxt)
        return seen

    def load_settings_dict(self, data):
        if not isinstance(data, dict) \
                or set(data) - {"seed", "width",
                                "height", "rooms"}:
            return INVALID_DATA
        vals = (data.get("seed", DEF[0]),
                data.get("width", DEF[1]),
                data.get("height", DEF[2]),
                data.get("rooms", DEF[3]))
        if any(not isinstance(v, int)
               or isinstance(v, bool) for v in vals):
            return INVALID_DATA
        if not params_valid(*vals):
            return INVALID_DATA
        return OK if self.generate(*vals)["ok"] \
            else INVALID_DATA


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "procgen.gd", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_procgen.py"])
        for name in files:
            data = (ROOT / name).read_bytes()
            self.assertNotIn(b"\r\n", data, name)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"),
                             name)
            self.assertNotIn(b"uid" + b"://", data, name)
            for trap in [b"." + b"env", b"sec" + b"ret",
                         b"api" + b"_key",
                         b"pass" + b"word"]:
                self.assertNotIn(trap, data.lower(), name)

    def test_project_inputmap_no_autoload(self):
        proj = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", proj)
        self.assertIn("regenerate={", proj)
        self.assertIn('"physical_keycode":71', proj)
        self.assertIn('"deadzone": 0.5', proj)
        self.assertNotIn("[autoload]", proj)
        self.assertIn('run/main_scene="res://main.tscn"',
                      proj)

    def test_source_shape(self):
        src = (ROOT / "procgen.gd").read_text()
        for token in ["extends RefCounted",
                      "signal generated",
                      "1664525", "1013904223",
                      "func generate(",
                      "func regenerate_next(",
                      "func ascii_map(",
                      "func all_floor_reachable(",
                      "func save_settings(",
                      "func load_settings(",
                      "ERR_INVALID_PARAMETER",
                      "ERR_INVALID_DATA",
                      "ERR_FILE_NOT_FOUND"]:
            self.assertIn(token, src, token)
        for banned in ["RandomNumberGenerator", "randi(",
                       "randf(", "HTTPRequest",
                       "TileMap"]:
            self.assertNotIn(banned, src, banned)
        engine = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_PROCGEN_PASS", engine)
        self.assertIn("SAMPLE_PROCGEN_FAIL", engine)


class MirrorTests(unittest.TestCase):
    def test_defaults(self):
        p = ProcGen()
        self.assertEqual((p.seed, p.width, p.height,
                          p.room_target), DEF)
        self.assertEqual(len(p.grid), 30)
        self.assertTrue(all(len(r) == 48
                            for r in p.grid))
        self.assertGreaterEqual(len(p.rooms), 2)
        self.assertLessEqual(len(p.rooms), 8)
        self.assertTrue(p.is_floor(*p.spawn))
        self.assertTrue(p.is_floor(*p.exit))
        self.assertNotEqual(p.spawn, p.exit)

    def test_determinism_and_seed_sensitivity(self):
        a, b = ProcGen(), ProcGen()
        self.assertEqual(a.ascii_map(), b.ascii_map())
        a.generate(999, 48, 30, 8)
        b.generate(999, 48, 30, 8)
        self.assertEqual(a.ascii_map(), b.ascii_map())
        self.assertEqual(a.rooms, b.rooms)
        self.assertEqual(a.pickups, b.pickups)
        c = ProcGen()
        c.generate(1000, 48, 30, 8)
        self.assertNotEqual(a.ascii_map(), c.ascii_map())

    def test_border_is_wall(self):
        for seed in range(20):
            p = ProcGen()
            p.generate(seed, 40, 24, 6)
            for x in range(40):
                self.assertEqual(p.tile_at(x, 0), "#")
                self.assertEqual(p.tile_at(x, 23), "#")
            for y in range(24):
                self.assertEqual(p.tile_at(0, y), "#")
                self.assertEqual(p.tile_at(39, y), "#")
            self.assertEqual(p.tile_at(-1, 5), "#")
            self.assertEqual(p.tile_at(40, 5), "#")

    def test_rooms_do_not_overlap(self):
        for seed in range(30):
            p = ProcGen()
            p.generate(seed * 7 + 1, 48, 30, 12)
            for i, r in enumerate(p.rooms):
                self.assertTrue(1 <= r["x"]
                                and r["x"] + r["w"] < 48)
                self.assertTrue(1 <= r["y"]
                                and r["y"] + r["h"] < 30)
                self.assertTrue(4 <= r["w"] <= 10)
                self.assertTrue(3 <= r["h"] <= 8)
                for o in p.rooms[i + 1:]:
                    separated = (
                        r["x"] + r["w"] + 1 <= o["x"]
                        or o["x"] + o["w"] + 1 <= r["x"]
                        or r["y"] + r["h"] + 1 <= o["y"]
                        or o["y"] + o["h"] + 1 <= r["y"])
                    self.assertTrue(separated, (r, o))

    def test_connectivity_many_seeds(self):
        for seed in range(50):
            p = ProcGen()
            result = p.generate(seed, 48, 30, 8)
            self.assertTrue(result["ok"], seed)
            self.assertIn(p.exit, p.flood(p.spawn), seed)
            self.assertEqual(len(p.flood(p.spawn)),
                             p.floor_count(), seed)
            for tile in p.pickups + p.enemies:
                self.assertIn(tile, p.flood(p.spawn), seed)

    def test_placements(self):
        p = ProcGen()
        self.assertEqual(len(p.pickups), len(p.rooms))
        self.assertEqual(len(p.enemies),
                         len(p.rooms) // 2)
        tiles = p.pickups + p.enemies
        self.assertEqual(len(set(tiles)), len(tiles))
        for tile in tiles:
            self.assertTrue(p.is_floor(*tile))
            self.assertNotIn(tile, (p.spawn, p.exit))
        ascii_map = p.ascii_map()
        self.assertEqual(ascii_map.count("S"), 1)
        self.assertEqual(ascii_map.count("E"), 1)
        self.assertEqual(ascii_map.count("*"),
                         len(p.pickups))
        self.assertEqual(ascii_map.count("e"),
                         len(p.enemies))

    def test_refusals_unchanged(self):
        p = ProcGen()
        before = (p.ascii_map(), p.seed, list(p.log))
        for bad in [(-1, 48, 30, 8),
                    (MAX_SEED + 1, 48, 30, 8),
                    (1, MIN_W - 1, 30, 8),
                    (1, MAX_W + 1, 30, 8),
                    (1, 48, MIN_H - 1, 8),
                    (1, 48, MAX_H + 1, 8),
                    (1, 48, 30, MIN_R - 1),
                    (1, 48, 30, MAX_R + 1)]:
            result = p.generate(*bad)
            self.assertFalse(result["ok"], bad)
            self.assertEqual(result["error"], INVALID, bad)
            self.assertEqual(
                (p.ascii_map(), p.seed, list(p.log)),
                before, bad)

    def test_bounds_accepted(self):
        p = ProcGen()
        for params in [(0, MIN_W, MIN_H, MIN_R),
                       (MAX_SEED, MAX_W, MAX_H, MAX_R),
                       (7, MIN_W, MAX_H, MAX_R)]:
            result = p.generate(*params)
            self.assertTrue(result["ok"], params)
            self.assertEqual(len(p.flood(p.spawn)),
                             p.floor_count(), params)
            self.assertLessEqual(len(p.rooms), params[3])

    def test_regenerate_next_wraps(self):
        p = ProcGen()
        p.generate(MAX_SEED, 48, 30, 8)
        result = p.regenerate_next()
        self.assertTrue(result["ok"])
        self.assertEqual(p.seed, 0)
        p.regenerate_next()
        self.assertEqual(p.seed, 1)

    def test_settings_validation(self):
        p = ProcGen()
        self.assertEqual(p.load_settings_dict(
            {"seed": 42, "width": 40, "height": 24,
             "rooms": 6}), OK)
        self.assertEqual((p.seed, p.width, p.height,
                          p.room_target), (42, 40, 24, 6))
        before = p.ascii_map()
        for bad in [{"seed": -1}, {"seed": "42"},
                    {"width": 10}, {"height": 100},
                    {"rooms": 2}, {"rooms": True},
                    {"extra": 1}, "nope"]:
            self.assertEqual(p.load_settings_dict(bad),
                             INVALID_DATA, bad)
            self.assertEqual(p.ascii_map(), before, bad)
        # Missing keys fall back to defaults.
        self.assertEqual(p.load_settings_dict({}), OK)
        self.assertEqual(p.seed, DEF[0])

    def test_floor_count_and_stats(self):
        p = ProcGen()
        self.assertEqual(
            p.floor_count(),
            sum(r.count(".") for r in p.grid))
        self.assertGreater(p.floor_count(), 0)
        self.assertLess(p.floor_count(), 48 * 30)


if __name__ == "__main__":
    unittest.main()
