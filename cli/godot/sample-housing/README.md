# Busker sample-housing — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 housing-decoration
template, trap-free and UID-free. Local draft only.
No publish, no PR. Licence/D1/provider/clearance/
owners gates unchanged; decides none.

## How it works

- `housing.gd` (`RefCounted`, no autoload): **pure
  decoration logic** — no rendering, no RNG. Eight
  furniture pieces as data (rug, chair, table,
  sofa, bed, lamp, plant, bookshelf), each with a
  tile footprint, price, comfort and category,
  placed on a 10x7 room grid whose two door tiles
  must stay clear.
- Start with 300 gold and a starter inventory
  (rug, two chairs, table, lamp, plant).
  `buy(item, count)` (1-99, gold permitting) adds
  to inventory; `place(item, x, y, rotated)`
  consumes one owned piece — rotation swaps the
  footprint — and refuses unknown/unowned pieces,
  overlaps, out-of-bounds and door tiles.
  `remove_at(x, y)` returns the piece covering a
  tile to inventory; `move_at(...)` relocates a
  piece atomically (moving onto its own cells is
  allowed). `sell(item, count)` sells from
  inventory at half price. Refusals change and
  emit nothing.
- Comfort = sum of placed comfort + 5 per
  distinct category present (decor, seating,
  table, sleep, light, storage), so variety beats
  stacking one kind. Rating bands: bare 0,
  sparse <20, cozy <45, comfy <75, luxurious
  75+. `free_tiles()` counts placeable tiles.
- The whole house persists via `ConfigFile`
  (gold, inventory, placements, totals),
  whole-file validated including placement
  legality replayed in order (bounds, door,
  overlap); corrupt refuses untouched
  (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` restores the
  starting house.
- `main.gd` demo: arrows move the cursor (the
  outline previews the selected footprint), `1`-`8`
  select furniture, `Space` (`place_furniture`
  InputMap = physical `Space` `32`, deadzone 0.5)
  places at the cursor, `T` toggles rotation, `X`
  removes the piece under the cursor, `B` buys
  the selected piece, `S` sells one, `R` resets.
  The house persists to `user://housing.cfg`.
- Proposed repo home: `cli/godot/sample-housing/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `place_furniture` = Space |
| `housing.gd` | Decoration logic (grid/economy/comfort) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_housing.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-housing
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
```

Expect `SAMPLE_HOUSING_PASS`, exit 0.

## Limits

- One rectangular room, axis-aligned footprints,
  90-degree rotation only; no walls/windows,
  wall-mounted items, wallpaper/flooring, or
  multi-room houses.
- Comfort is a simple sum plus variety bonus; no
  adjacency rules (lamp by chair), feng-shui
  scoring, or NPC visitors judging the room.
- Fixed catalogue/prices; sell-back is always
  half price, no haggling or used-furniture wear.
- Save file is editable; no anti-cheat.
- Engine behaviour unproven locally (no Godot on
  the authoring VM); rendered look unasserted
  headless.
