# Busker sample-tilemap — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 tilemap-autotile template: paint tiles and
edges/corners resolve themselves from a 4-bit neighbour
mask. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `autotile.gd`/`autotile.tscn`: a `TileMapLayer` over a
  36×18 grid of 32 px tiles (fills the 1152×648 window
  under the status bar). The grid dictionary is the source
  of truth; the layer only renders it. Each filled cell
  picks one of 16 atlas tiles by neighbour mask
  (N=1, E=2, S=4, W=8; atlas coords `(mask % 4, mask >> 2)`),
  and painting/erasing refreshes the cell plus its four
  neighbours, so joins re-rim immediately. This is the
  TileSet-terrain idea spelled out in code — no
  editor-authored peering bits to hand-write or drift.
- The atlas is generated at runtime (`Image` +
  `ImageTexture`, `TileSetAtlasSource` built in `_ready`):
  green body, pale rim on every exposed side, no rim where
  a neighbour joins. No binary assets.
- `paint_at(cell)` / `erase_at(cell)` (named to avoid
  shadowing the native `TileMapLayer` cell methods):
  out-of-bounds → `ERR_INVALID_PARAMETER`, nothing changes;
  repainting a filled cell or erasing an empty one is a
  silent no-op `OK`. `cell_changed(cell, filled)` fires on
  real changes only. Out-of-bounds neighbours count as
  empty, so border cells get rims.
- `load_pattern(rows)` replaces the grid from text rows
  (`#` filled, `.` empty), validated whole first: ragged
  rows, unknown characters, empty or oversized patterns →
  `ERR_INVALID_DATA`, grid untouched.
- `main.gd`/`main.tscn`: demo pattern (96 tiles) on start;
  **left mouse** paints (drag too), **right mouse**
  erases, **C** (`clear_tiles`, physical 67) clears,
  **R** (`demo_pattern`, physical 82) reloads the demo.
  Status label shows the tile count.
- Intended repo home if adopted:
  `cli/godot/sample-tilemap/` (proposal only; nothing
  copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, C/R actions |
| `main.gd` / `main.tscn` | Mouse painting, demo pattern, status |
| `autotile.gd` / `autotile.tscn` | Grid model, mask autotile, generated atlas |
| `tests/test_sample_tilemap.py` | Static shape + autotile mirror tests |
| `tests/engine_test.gd` | Headless mask/atlas test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # left paint, right erase, C clear, R demo
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-tilemap && godot --headless \
  --path /tmp/sample-tilemap --script res://tests/engine_test.gd
# expect SAMPLE_TILEMAP_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape +
  Python mirror only. Engine test needs a HAL run with
  verbatim stdout/stderr.
- Engine draft asserts the demo count, isolated/join/corner
  masks and atlas coords via `get_cell_atlas_coords`,
  erase re-rimming, bounds/pattern refusals and screen
  mapping; runtime `TileSet`/`TileSetAtlasSource`
  construction and `TileMapLayer` cell storage under
  `--headless` are exactly what that run must prove —
  visual look is unproven either way.
- 4-bit (edge) autotile only: no diagonal/corner peering
  (47-tile blob), no terrain sets, no multiple tile types,
  and **no collision layer** — painted tiles are visual
  only, nothing stands on them. Out of scope.
- Hand-authored scenes/project, trap-free and UID-free;
  editor import may add `.godot/` and `*.uid`
  (gitignored / expected).
