import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
WORLD = (0.0, 0.0, 3456.0, 648.0)  # x, y, w, h
MAP = (288.0, 54.0)

def clamp(v, lo, hi):
    return max(lo, min(hi, v))

class Minimap:
    """Mirror of minimap.gd mapping/marker/mode math."""
    FULL, FOLLOW = 0, 1
    MIN_FOLLOW_RANGE = 144.0
    def __init__(self):
        self.world = WORLD; self.map_size = MAP
        self.mode = self.FULL; self.follow_range = 1152.0
        self.markers = {}; self.player = None
        self.viewport = None
        self.added = []; self.removed = []; self.mode_changes = []
    @staticmethod
    def world_to_map(pos, bounds, map_size):
        if bounds[2] <= 0 or bounds[3] <= 0 \
                or map_size[0] <= 0 or map_size[1] <= 0:
            return (0.0, 0.0)
        fx = clamp((pos[0] - bounds[0]) / bounds[2], 0.0, 1.0)
        fy = clamp((pos[1] - bounds[1]) / bounds[3], 0.0, 1.0)
        return (fx * map_size[0], fy * map_size[1])
    @staticmethod
    def map_to_world(pos, bounds, map_size):
        if bounds[2] <= 0 or bounds[3] <= 0 \
                or map_size[0] <= 0 or map_size[1] <= 0:
            return (bounds[0], bounds[1])
        fx = clamp(pos[0] / map_size[0], 0.0, 1.0)
        fy = clamp(pos[1] / map_size[1], 0.0, 1.0)
        return (bounds[0] + fx * bounds[2],
                bounds[1] + fy * bounds[3])
    @staticmethod
    def follow_bounds(center, range_width, map_size, bounds):
        if map_size[0] <= 0 or map_size[1] <= 0:
            return bounds
        width = min(range_width, bounds[2])
        height = width * map_size[1] / map_size[0]
        if height > bounds[3]:
            height = bounds[3]
            width = height * map_size[0] / map_size[1]
        ox = clamp(center[0] - width / 2, bounds[0],
                   bounds[0] + bounds[2] - width)
        oy = clamp(center[1] - height / 2, bounds[1],
                   bounds[1] + bounds[3] - height)
        return (ox, oy, width, height)
    def effective_bounds(self):
        if self.mode == self.FOLLOW and self.player is not None:
            return self.follow_bounds(self.player,
                self.follow_range, self.map_size, self.world)
        return self.world
    def to_map(self, pos):
        return self.world_to_map(pos, self.effective_bounds(),
                                 self.map_size)
    @staticmethod
    def _finite(pos):
        return all(math.isfinite(v) for v in pos)
    def add_marker(self, mid, pos):
        if not mid or not self._finite(pos):
            return "ERR_INVALID_PARAMETER"
        if mid in self.markers:
            return "ERR_ALREADY_IN_USE"
        self.markers[mid] = pos; self.added.append(mid)
        return "OK"
    def move_marker(self, mid, pos):
        if not self._finite(pos):
            return "ERR_INVALID_PARAMETER"
        if mid not in self.markers:
            return "ERR_DOES_NOT_EXIST"
        self.markers[mid] = pos; return "OK"
    def remove_marker(self, mid):
        if mid not in self.markers:
            return "ERR_DOES_NOT_EXIST"
        del self.markers[mid]; self.removed.append(mid)
        return "OK"
    def set_player(self, pos):
        if not self._finite(pos):
            return "ERR_INVALID_PARAMETER"
        self.player = pos; return "OK"
    def set_viewport(self, rect):
        if not self._finite(rect[:2]) \
                or not self._finite(rect[2:]) \
                or rect[2] <= 0 or rect[3] <= 0:
            return "ERR_INVALID_PARAMETER"
        self.viewport = rect; return "OK"
    def set_mode(self, mode):
        if mode not in (self.FULL, self.FOLLOW):
            return "ERR_INVALID_PARAMETER"
        if self.mode == mode:
            return "OK"
        self.mode = mode; self.mode_changes.append(mode)
        return "OK"
    def set_follow_range(self, range_width):
        if not math.isfinite(range_width) or range_width <= 0:
            return "ERR_INVALID_PARAMETER"
        self.follow_range = max(range_width,
                                self.MIN_FOLLOW_RANGE)
        return "OK"
    def demo(self):
        for mid, pos in [("coin1", (900, 520)),
                         ("coin2", (1700, 520)),
                         ("enemy", (2300, 536)),
                         ("goal", (3300, 500))]:
            assert self.add_marker(mid, pos) == "OK"
        assert self.set_player((100, 536)) == "OK"
        return self

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "main.gd", "main.tscn", "minimap.gd",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_minimap.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name,
                    {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main.tscn"', t)
        # jump Space, toggle_minimap_mode M, toggle_minimap N
        for code in (32, 77, 78):
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_minimap_shape(self):
        r = (ROOT / "minimap.gd").read_text()
        for s in ["extends Control", "signal marker_added",
                  "signal marker_removed", "signal mode_changed",
                  "enum Mode { FULL, FOLLOW }",
                  "func add_marker", "func move_marker",
                  "func remove_marker", "func set_player_position",
                  "func set_viewport_rect", "func set_mode",
                  "func set_follow_range", "func effective_bounds",
                  "static func world_to_map",
                  "static func map_to_world",
                  "static func follow_bounds",
                  "ERR_INVALID_PARAMETER", "ERR_ALREADY_IN_USE",
                  "ERR_DOES_NOT_EXIST", "func _draw",
                  "world_bounds", "follow_range"]:
            self.assertIn(s, r)
        m = (ROOT / "main.gd").read_text()
        for s in ["toggle_minimap_mode", "toggle_minimap",
                  "add_marker", "set_player_position",
                  "set_viewport_rect", "CAMERA_MIN_X",
                  "CAMERA_MAX_X"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_MINIMAP_PASS", e)
        self.assertIn("SAMPLE_MINIMAP_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="Player" type="CharacterBody2D"',
                  'groups=["player"]',
                  'name="Camera2D" type="Camera2D"',
                  'name="HUD" type="CanvasLayer"',
                  'name="Minimap" type="Control" parent="HUD"',
                  "offset_left = 848.0", "offset_right = 1136.0",
                  "offset_top = 16.0", "offset_bottom = 70.0"]:
            self.assertIn(s, t)
        # Map is 288x54, same 16:3 aspect as the world.
        self.assertEqual((1136 - 848, 70 - 16), (288, 54))
        self.assertAlmostEqual(3456 / 648, 288 / 54)

class Mirror(unittest.TestCase):
    def test_corners_and_center(self):
        m = Minimap()
        self.assertEqual(m.to_map((0, 0)), (0.0, 0.0))
        self.assertEqual(m.to_map((3456, 648)), MAP)
        self.assertEqual(m.to_map((1728, 324)), (144.0, 27.0))
        # One screen (1152 world px) is a third of the map.
        self.assertEqual(m.to_map((1152, 648))[0], 96.0)
    def test_outside_pins_to_edge(self):
        m = Minimap()
        self.assertEqual(m.to_map((-500, 324)), (0.0, 27.0))
        self.assertEqual(m.to_map((9999, -50)), (288.0, 0.0))
    def test_roundtrip_inside(self):
        for pos in [(0, 0), (900, 520), (1728, 324),
                    (3300, 500), (3456, 648)]:
            back = Minimap.map_to_world(
                Minimap.world_to_map(pos, WORLD, MAP), WORLD, MAP)
            self.assertAlmostEqual(back[0], pos[0])
            self.assertAlmostEqual(back[1], pos[1])
    def test_degenerate_bounds(self):
        self.assertEqual(Minimap.world_to_map(
            (10, 10), (0, 0, 0, 648), MAP), (0.0, 0.0))
        self.assertEqual(Minimap.map_to_world(
            (10, 10), WORLD, (0, 54)), (0.0, 0.0))
    def test_follow_bounds_center_and_edges(self):
        # Range 1152 at map aspect -> 1152x216 window.
        b = Minimap.follow_bounds((1728, 324), 1152, MAP, WORLD)
        self.assertEqual(b, (1152.0, 216.0, 1152.0, 216.0))
        # At the left edge the window clamps to the world.
        b = Minimap.follow_bounds((100, 536), 1152, MAP, WORLD)
        self.assertEqual(b, (0.0, 428.0, 1152.0, 216.0))
        # At the right edge likewise.
        b = Minimap.follow_bounds((3400, 536), 1152, MAP, WORLD)
        self.assertEqual(b[0], 3456 - 1152)
    def test_follow_range_covering_world_is_full(self):
        b = Minimap.follow_bounds((1728, 324), 99999, MAP, WORLD)
        self.assertEqual(b, WORLD)
    def test_follow_mode_recentres_and_pins_goal(self):
        m = Minimap().demo()
        self.assertEqual(m.set_mode(Minimap.FOLLOW), "OK")
        self.assertEqual(m.effective_bounds(),
                         (0.0, 428.0, 1152.0, 216.0))
        # Player near window centre-left; goal far right pins.
        self.assertAlmostEqual(m.to_map(m.player)[0], 25.0)
        self.assertEqual(m.to_map(m.markers["goal"])[0], 288.0)
        # Moving right slides the window with the player.
        m.set_player((1728, 536))
        self.assertEqual(m.effective_bounds()[0], 1152.0)
        self.assertAlmostEqual(m.to_map(m.player)[0], 144.0)
    def test_marker_lifecycle(self):
        m = Minimap().demo()
        self.assertEqual(len(m.markers), 4)
        self.assertEqual(m.move_marker("enemy", (2400, 536)),
                         "OK")
        self.assertEqual(m.markers["enemy"], (2400, 536))
        self.assertEqual(m.remove_marker("coin1"), "OK")
        self.assertEqual(m.removed, ["coin1"])
        self.assertEqual(len(m.markers), 3)
    def test_marker_refusals_change_nothing(self):
        m = Minimap().demo()
        before = dict(m.markers)
        self.assertEqual(m.add_marker("", (0, 0)),
                         "ERR_INVALID_PARAMETER")
        for bad in [(math.nan, 0), (0, math.inf)]:
            self.assertEqual(m.add_marker("new", bad),
                             "ERR_INVALID_PARAMETER")
            self.assertEqual(m.move_marker("enemy", bad),
                             "ERR_INVALID_PARAMETER")
        self.assertEqual(m.add_marker("goal", (0, 0)),
                         "ERR_ALREADY_IN_USE")
        self.assertEqual(m.move_marker("nope", (0, 0)),
                         "ERR_DOES_NOT_EXIST")
        self.assertEqual(m.remove_marker("nope"),
                         "ERR_DOES_NOT_EXIST")
        self.assertEqual(m.markers, before)
        self.assertEqual(m.added,
                         ["coin1", "coin2", "enemy", "goal"])
    def test_player_and_viewport_refusals(self):
        m = Minimap().demo()
        self.assertEqual(m.set_player((math.nan, 0)),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(m.player, (100, 536))
        for bad in [(0, 0, 0, 648), (0, 0, 1152, -1),
                    (math.inf, 0, 1152, 648)]:
            self.assertEqual(m.set_viewport(bad),
                             "ERR_INVALID_PARAMETER")
        self.assertIsNone(m.viewport)
        self.assertEqual(m.set_viewport((0, 0, 1152, 648)),
                         "OK")
        # Viewport rect maps to the left third in FULL mode.
        self.assertEqual(m.to_map((1152, 648)), (96.0, 54.0))
    def test_mode_and_range(self):
        m = Minimap().demo()
        self.assertEqual(m.set_mode(Minimap.FULL), "OK")  # no-op
        self.assertEqual(m.mode_changes, [])
        self.assertEqual(m.set_mode(7), "ERR_INVALID_PARAMETER")
        self.assertEqual(m.mode, Minimap.FULL)
        self.assertEqual(m.set_mode(Minimap.FOLLOW), "OK")
        self.assertEqual(m.mode_changes, [Minimap.FOLLOW])
        for bad in (0, -100, math.nan, math.inf):
            self.assertEqual(m.set_follow_range(bad),
                             "ERR_INVALID_PARAMETER")
        self.assertEqual(m.follow_range, 1152.0)
        # Tiny ranges clamp up to the minimum, not refuse.
        self.assertEqual(m.set_follow_range(10), "OK")
        self.assertEqual(m.follow_range, 144.0)
        self.assertEqual(m.effective_bounds()[2], 144.0)

if __name__ == "__main__":
    unittest.main()
