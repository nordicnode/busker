# Busker sample-minimap — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 minimap template: a self-drawing `Control`
over a level three screens wide, with registered markers,
a player dot, a camera-viewport outline, and FULL/FOLLOW
modes. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `minimap.gd`: extends `Control`, draws itself in `_draw()`
  (background, one grid line per 1152 px screen of world,
  viewport outline, marker dots, player dot with ring,
  border). No `SubViewport`/second camera: for a bounded
  level the mapping is just a scale, and spelling it out
  makes it unit-testable. For a huge/streamed world a
  SubViewport minimap rendering the real scene is the
  usual alternative — it costs a second render pass and
  shows only what the scene draws, where markers here show
  exactly what you register.
  - **Mapping**: `world_to_map` / `map_to_world` are static
    and clamp, so a marker outside the visible window
    **pins to the nearest map edge** instead of vanishing —
    an off-screen goal still points the way.
  - **FULL mode** fits the whole `world_bounds`
    (default 3456×648) into the map (288×54 in the demo,
    same 16:3 aspect, so no distortion).
  - **FOLLOW mode** shows a `follow_range`-wide window
    (default 1152, one screen; height from map aspect),
    centred on the player and clamped inside the world,
    so the window never shows outside the level. A range
    covering the world degenerates to FULL; tiny ranges
    clamp up to a 144 px minimum.
  - **Markers**: `add_marker(id, pos, color)` /
    `move_marker` / `remove_marker`, with
    `marker_added`/`marker_removed` signals. The game owns
    what markers mean; the minimap only places dots.
  - **Refusals change nothing**: empty id, non-finite
    position, non-positive/non-finite range, invalid mode
    → `ERR_INVALID_PARAMETER`; duplicate id →
    `ERR_ALREADY_IN_USE`; unknown id on move/remove →
    `ERR_DOES_NOT_EXIST`. Same-mode `set_mode` is a silent
    no-op (`mode_changed` fires once per real change).
- `main.gd`/`main.tscn`: player on a flat floor (top
  y=560) between end walls at x=0 and x=3456, plain
  clamped follow camera (x 576–2880; see
  `sample-camera/` for a real rig), landmark pillars every
  576 px. Main registers coin/coin/enemy/goal markers
  (matching diamond shapes in the world) and feeds the
  minimap the player position + camera viewport rectangle
  every frame. Arrows move, **Space** (`jump`, physical
  32) jumps, **M** (`toggle_minimap_mode`, physical 77)
  toggles FULL/FOLLOW, **N** (`toggle_minimap`, physical
  78) hides/shows. The minimap sits on the HUD
  `CanvasLayer` (top-right, 288×54), so it does not scroll.
- Intended repo home if adopted: `cli/godot/sample-minimap/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/M/N |
| `minimap.gd` | Mapping math, markers, modes, `_draw()` |
| `main.gd` / `main.tscn` | Player, wide floor, walls, HUD + minimap |
| `tests/test_sample_minimap.py` | Static shape + mapping mirror tests |
| `tests/engine_test.gd` | Headless mapping/refusal test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # run right; M toggles follow, N hides
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-minimap && godot --headless \
  --path /tmp/sample-minimap --script res://tests/engine_test.gd
# expect SAMPLE_MINIMAP_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape +
  Python mirror only. Engine test needs a HAL run with
  verbatim stdout/stderr.
- Engine draft disables main processing and sets positions
  directly for determinism; the `_draw()` output itself
  (colours, dot sizes, how pinning reads visually) is not
  asserted headless and is unproven until run in-engine.
- Bounded world only: one `world_bounds` rectangle, no
  fog-of-war/exploration, no rotation (north-up only), no
  marker labels/icons beyond coloured dots, and markers
  are not auto-discovered from the scene — main registers
  them explicitly. Pinned edge markers do not indicate
  distance beyond the edge.
- Hand-authored scenes/project, trap-free and UID-free;
  editor import may add `.godot/` and `*.uid`
  (gitignored / expected).
