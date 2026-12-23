# Busker sample-procgen — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 procedural-level template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `procgen.gd` (`RefCounted`, no autoload): **pure
  generation logic** — no rendering, no TileMap. The
  game owns one `ProcGen`, calls
  `generate(seed, width, height, rooms)`, then paints
  the grid (`tile_at` / `is_floor`) however it likes.
- **Deterministic**: generation uses its own 32-bit
  LCG (`state = state * 1664525 + 1013904223`, masked
  to 32 bits), never the engine RNG, so the same seed
  and parameters produce the identical level on every
  run and platform — share a seed, share the level.
  `rand_below` uses modulo; the slight bias is
  accepted. Seed range `0..4294967295`;
  `regenerate_next()` increments it, wrapping.
- Parameters are bounded: width 24–80, height 18–60,
  rooms 3–20 (default seed 12345, 48×30, 8 rooms,
  generated on construction). Out-of-range parameters
  refuse `ERR_INVALID_PARAMETER`, changing and
  emitting nothing; the previous level stays live.
- Layout: rooms (4–10 × 3–8) are placed by rejection
  sampling with 1-tile padding so they never overlap
  or touch the border, then each room centre is
  joined to the previous one with an L-shaped
  corridor. Every floor tile is therefore reachable
  from spawn **by construction** —
  `all_floor_reachable()` and `reachable(a, b)`
  (flood fill) let a game assert it anyway. Spawn is
  the first room centre, exit the last.
- A crowded grid may place fewer rooms than
  requested; `rooms_placed` in the result and
  `stats()` reports the honest count, never padded.
- Pickups (one per placed room) and enemies (half as
  many) sit on distinct floor tiles, never on spawn
  or exit. `ascii_map()` renders `#` wall, `.` floor,
  `S` spawn, `E` exit, `*` pickup, `e` enemy — handy
  for debugging and golden tests. Out-of-bounds
  `tile_at` is wall.
- Only the generation parameters persist via
  `ConfigFile`, whole-file validated; corrupt refuses
  untouched (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. The level is re-derived from
  the parameters on load, never saved.
- `main.gd` demo: arrows/WASD walk the player on
  floor tiles only, `G` generates the next seed
  (`regenerate` InputMap = physical G `71`, deadzone
  0.5), `R` returns to the default seed, `+`/`-`
  change the room target, reaching the exit counts a
  clear and generates the next seed. Parameters
  persist to `user://procgen.cfg`. Drawing is plain
  rects; a real game would paint a tile map.
- Proposed repo home: `cli/godot/sample-procgen/`
  only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, regenerate InputMap |
| `procgen.gd` | Seeded generation, settings save/load |
| `main.gd` / `main.tscn` | Walkable demo |
| `tests/test_sample_procgen.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-procgen
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_PROCGEN_PASS, exit 0
```

## Known limits

- Rooms-and-corridors only: no BSP, cellular caves,
  locked doors/keys, loops beyond corridor crossings,
  height, or biome/room typing.
- Corridors are 1 tile wide and always join rooms in
  placement order; no dead-end pruning or hidden
  rooms.
- Placement is rejection sampling, so very crowded
  parameter combinations place fewer rooms than
  requested (reported, not hidden).
- No difficulty scaling, enemy AI, or item tables —
  pickups/enemies are positions only.
