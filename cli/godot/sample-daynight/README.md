# Busker sample-daynight — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 day/night cycle: one drop-in node drives a
`CanvasModulate` ambient tint, sky colour, sun/moon arcs and
stars from a 24-hour clock, with a lamp that fades in at
dusk. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `day_night.gd`: `time_hours` 0.0–24.0, wrapping; a full
  cycle takes `day_length_seconds` (default 120) at speed
  1.0. Starts at 10:00.
  - **Colour stops, not special cases**: ambient tint and
    sky colour are piecewise-linear between keyframed
    `[hour, Color]` stops (night → dawn 06:30 → day →
    dusk 17:30 → night, wrap-seamless). Retune dawn by
    editing stops.
  - **Phases**: night <05:00, dawn 05–07, day 07–17,
    dusk 17–19, night after; `phase_changed(from, to)`
    fires once per change. `daylight()` ramps 0→1 over
    dawn, holds 1, ramps down over dusk — the number to
    drive lamps, spawns, or music from.
  - **Sun/moon**: same elliptical arc twelve hours apart
    (sun rises 06:00 left horizon, overhead at noon, sets
    18:00; moon rises 18:00, overhead at midnight). Each
    hides below its horizon. 90 stars (deterministic
    scatter, no RNG) fade with `1 - daylight`.
  - **Time control**: `advance(delta)` is the deterministic
    core (called from `_process`); crossing midnight
    increments `days_elapsed` and emits `day_passed`.
    `set_time(hours)` scrubs (wraps, negative allowed) and
    never counts a day. `set_paused`, `set_speed`
    (0–100×), `set_day_length` (1–86400 s).
  - **Refusals change nothing**: non-finite time/delta,
    negative delta, day length outside 1–86400, speed
    outside 0–100 → `ERR_INVALID_PARAMETER`.
  - Sky/sun/stars share the world canvas, so the ambient
    tint multiplies them too; their stop colours are
    chosen bright to compensate. The HUD is on its own
    `CanvasLayer` and is never tinted.
- `main.gd`/`main.tscn`: player on a flat floor (top
  y=560), hills, a house, and a lamp post whose
  `PointLight2D` (radial gradient texture generated in
  code, no binary assets) runs at `1.4 × (1 - daylight)`.
  Arrows move, **Space** (`jump`, physical 32) jumps,
  **H** (`advance_hour`, 72) scrubs +1 h, **T**
  (`toggle_time`, 84) pauses/resumes time, **F**
  (`cycle_speed`, 70) cycles 1×/10×/60×. Status shows
  day, clock, phase, daylight % and speed.
- Intended repo home if adopted: `cli/godot/sample-daynight/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/H/T/F |
| `day_night.gd` | Clock, colour stops, phases, sun/moon/stars |
| `main.gd` / `main.tscn` | Player, floor, house, lamp, HUD |
| `tests/test_sample_daynight.py` | Static shape + clock/colour mirror tests |
| `tests/engine_test.gd` | Headless clock/tint/arc test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # H scrubs an hour, T pauses time, F speed
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-daynight && godot --headless \
  --path /tmp/sample-daynight --script res://tests/engine_test.gd
# expect SAMPLE_DAYNIGHT_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape +
  Python mirror only. Engine test needs a HAL run with
  verbatim stdout/stderr.
- Engine draft disables main/rig processing and steps
  `advance()` with fixed deltas; it asserts node state
  (tint/sky colours, sun/moon position/visibility, star
  alpha, lamp energy), not rendered pixels. Whether the
  tinted sky/lamp actually looks right, and how
  `PointLight2D` interacts with `CanvasModulate` in the
  real renderer, is unproven until run in-engine.
- Single fixed screen: sky/sun/stars are authored for
  1152×648 with no camera. In a scrolling level, parent
  the rig to the camera or move sky/stars to a
  `CanvasLayer` at layer −1 (then they escape the tint
  and the stop colours need re-darkening).
- No weather, seasons, latitude, or per-object shadows;
  the sun is a polygon, not a `DirectionalLight2D`.
  Hand-authored scenes/project, trap-free and UID-free;
  editor import may add `.godot/` and `*.uid`
  (gitignored / expected).
