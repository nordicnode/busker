"""Static shape + autotile mirror tests for sample-tilemap.

PROTOTYPE — NOT SHIPPED. No engine needed; the mirror encodes
the same mask/atlas/refusal rules as autotile.gd.
"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

EXPECTED = {
    ".gitignore",
    "README.md",
    "project.godot",
    "main.gd",
    "main.tscn",
    "autotile.gd",
    "autotile.tscn",
    "tests/test_sample_tilemap.py",
    "tests/engine_test.gd",
}

TRAPS = (".env", "secret", "ignored", "api_key", "password")


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


class AutotileMirror:
    """Same rules as autotile.gd, minus rendering."""

    WIDTH = 36
    HEIGHT = 18
    BITS = {(0, -1): 1, (1, 0): 2, (0, 1): 4, (-1, 0): 8}

    def __init__(self):
        self.cells = set()
        self.signals = 0

    def in_bounds(self, cell):
        return 0 <= cell[0] < self.WIDTH and \
            0 <= cell[1] < self.HEIGHT

    def mask_for(self, cell):
        return sum(bit for (dx, dy), bit in self.BITS.items()
                   if (cell[0] + dx, cell[1] + dy) in self.cells)

    @staticmethod
    def atlas(mask):
        return (mask % 4, mask >> 2)

    def paint_at(self, cell):
        if not self.in_bounds(cell):
            return "ERR_INVALID_PARAMETER"
        if cell in self.cells:
            return "OK"
        self.cells.add(cell)
        self.signals += 1
        return "OK"

    def erase_at(self, cell):
        if not self.in_bounds(cell):
            return "ERR_INVALID_PARAMETER"
        if cell not in self.cells:
            return "OK"
        self.cells.discard(cell)
        self.signals += 1
        return "OK"

    def load_pattern(self, rows):
        if not rows or len(rows) > self.HEIGHT:
            return "ERR_INVALID_DATA"
        width = len(rows[0])
        if width == 0 or width > self.WIDTH:
            return "ERR_INVALID_DATA"
        nxt = set()
        for y, row in enumerate(rows):
            if len(row) != width:
                return "ERR_INVALID_DATA"
            for x, ch in enumerate(row):
                if ch == "#":
                    nxt.add((x, y))
                elif ch != ".":
                    return "ERR_INVALID_DATA"
        self.cells = nxt
        self.signals += 1
        return "OK"


class TestShape(unittest.TestCase):
    def test_exact_file_set(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)

    def test_no_traps_uid_crlf(self):
        for rel in EXPECTED:
            text = read(rel)
            self.assertNotIn("\r\n", text, rel)
            self.assertNotIn("uid" + "://", text, rel)
            for trap in TRAPS:
                self.assertNotIn(trap, rel.lower(), rel)

    def test_project(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('run/main_scene="res://main.tscn"', text)
        self.assertIn('"physical_keycode":67', text)  # C
        self.assertIn('"physical_keycode":82', text)  # R
        self.assertNotIn("[autoload]", text)

    def test_autotile_shape(self):
        text = read("autotile.gd")
        for needle in ("extends TileMapLayer",
                       "signal cell_changed",
                       "const GRID_WIDTH := 36",
                       "const GRID_HEIGHT := 18",
                       "const BIT_NORTH := 1",
                       "const BIT_WEST := 8",
                       "func mask_for", "func paint_at",
                       "func erase_at", "func load_pattern",
                       "ERR_INVALID_PARAMETER",
                       "ERR_INVALID_DATA",
                       "TileSetAtlasSource.new()",
                       "source.create_tile",
                       "ImageTexture.create_from_image",
                       "set_cell(cell, _source_id"):
            self.assertIn(needle, text)
        # Native TileMapLayer names must not be shadowed.
        self.assertNotIn("func paint_cell", text)
        self.assertNotIn("func erase_cell", text)
        scene = read("autotile.tscn")
        self.assertIn('type="TileMapLayer"', scene)
        self.assertIn("position = Vector2(0, 72)", scene)

    def test_main_shape_and_demo_pattern(self):
        text = read("main.gd")
        for needle in ("func apply_at_screen",
                       "func screen_to_cell",
                       "MOUSE_BUTTON_LEFT",
                       "MOUSE_BUTTON_RIGHT",
                       'event.is_action_pressed("clear_tiles")',
                       'event.is_action_pressed("demo_pattern")'):
            self.assertIn(needle, text)
        rows = re.findall(r'"([.#]+)"', text)
        self.assertEqual([len(r) for r in rows], [36] * 13)
        self.assertEqual(sum(r.count("#") for r in rows), 96)
        # Grid fits under the status bar: 72 + 18*32 = 648.
        self.assertEqual(72 + 18 * 32, 648)
        self.assertEqual(36 * 32, 1152)

    def test_engine_draft_markers(self):
        text = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_TILEMAP_PASS", text)
        self.assertIn("SAMPLE_TILEMAP_FAIL", text)


class TestMirror(unittest.TestCase):
    def test_isolated_and_join(self):
        m = AutotileMirror()
        self.assertEqual(m.paint_at((5, 5)), "OK")
        self.assertEqual(m.mask_for((5, 5)), 0)
        self.assertEqual(m.atlas(0), (0, 0))
        m.paint_at((6, 5))
        self.assertEqual(m.mask_for((5, 5)), 2)
        self.assertEqual(m.atlas(2), (2, 0))
        self.assertEqual(m.mask_for((6, 5)), 8)
        self.assertEqual(m.atlas(8), (0, 2))

    def test_block_corners_and_erase_rerim(self):
        m = AutotileMirror()
        for cell in [(5, 5), (6, 5), (5, 6), (6, 6)]:
            m.paint_at(cell)
        self.assertEqual(m.mask_for((5, 5)), 6)
        self.assertEqual(m.mask_for((6, 6)), 9)
        self.assertEqual(m.atlas(9), (1, 2))
        m.erase_at((6, 6))
        self.assertEqual(m.mask_for((6, 5)), 8)
        self.assertEqual(m.mask_for((5, 6)), 1)

    def test_full_surround_and_border(self):
        m = AutotileMirror()
        for cell in [(1, 0), (2, 1), (1, 2), (0, 1), (1, 1)]:
            m.paint_at(cell)
        self.assertEqual(m.mask_for((1, 1)), 15)
        self.assertEqual(m.atlas(15), (3, 3))
        # Border cell: out-of-bounds neighbours count empty.
        m.paint_at((0, 0))
        self.assertEqual(m.mask_for((0, 0)), 2 + 4)

    def test_noops_are_silent(self):
        m = AutotileMirror()
        m.paint_at((3, 3))
        before = m.signals
        self.assertEqual(m.paint_at((3, 3)), "OK")
        self.assertEqual(m.erase_at((4, 4)), "OK")
        self.assertEqual(m.signals, before)

    def test_bounds_refusals_unchanged(self):
        m = AutotileMirror()
        m.paint_at((0, 0))
        for cell in [(-1, 0), (36, 0), (0, -1), (0, 18)]:
            self.assertEqual(m.paint_at(cell),
                             "ERR_INVALID_PARAMETER")
            self.assertEqual(m.erase_at(cell),
                             "ERR_INVALID_PARAMETER")
        self.assertEqual(m.cells, {(0, 0)})

    def test_pattern_validation(self):
        m = AutotileMirror()
        m.paint_at((9, 9))
        for bad in ([], ["##", "#"], ["#x#"], [""], ["#" * 37],
                    ["#"] * 19):
            self.assertEqual(m.load_pattern(bad),
                             "ERR_INVALID_DATA", bad)
            self.assertEqual(m.cells, {(9, 9)})
        self.assertEqual(m.load_pattern(["#.#", "###"]), "OK")
        self.assertEqual(len(m.cells), 5)
        self.assertEqual(m.mask_for((1, 1)), 10)

    def test_atlas_covers_all_masks(self):
        coords = {AutotileMirror.atlas(mask)
                  for mask in range(16)}
        self.assertEqual(len(coords), 16)


if __name__ == "__main__":
    unittest.main()
