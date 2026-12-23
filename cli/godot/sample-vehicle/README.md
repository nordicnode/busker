# Busker sample-vehicle — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 arcade vehicle template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `vehicle.gd` (`RefCounted`, no autoload): **pure
  driving logic** — no rendering, no physics bodies,
  no RNG. The game calls
  `advance(delta, throttle, steer, handbrake)` each
  frame (throttle/steer in −1..1) and draws at
  `position()` / `heading_degrees()` (0° = east,
  −90° = north). Large deltas are subdivided into
  ≤1/60 s steps, so behaviour is frame-rate stable.
- Velocity is a world vector split into forward and
  lateral parts. Grip decays the lateral part, so
  turning at speed, the handbrake, and low-grip
  surfaces produce real **drift** (`skid_started` /
  `skid_ended(duration)`) instead of the car snapping
  to its heading. Steering is speed-sensitive (34°
  lock parked, ~10° at top speed) and does nothing
  while parked; reverse steering flips naturally.
- Engine 280 px/s² with taper toward the 420 px/s
  forward cap (drag settles top speed near
  370 px/s ≈ 133 km/h; 1 px = 0.1 m), brake
  560 px/s², reverse capped at 140 px/s, coasting
  roll + quadratic drag, handbrake decel that also
  drops lateral grip. Opposing throttle brakes first,
  then reverses. Gears R/N/1–5 derive from speed
  (`gear_changed`, `rpm()` for a dashboard).
- Surfaces as data: `road` grip 1.0, `gravel` 0.55,
  `ice` 0.25 via `set_surface()` (unknown refused,
  unchanged). Grip scales traction, braking,
  handbrake and lateral decay, so ice both
  accelerates slower and slides further.
- Fuel 100 units, burned by throttle use;
  `fuel_empty` fires once per tank, empty means no
  engine (coast/brake/steer still work), `refuel()`
  caps at capacity and re-arms the signal.
- Refused inputs (negative/non-finite delta,
  throttle/steer outside −1..1, bad surface/place/
  refuel) change and emit nothing. `place()` teleports
  and stops; `reset()` returns to start with a full
  tank and keeps records.
- Only records persist via `ConfigFile` (top speed,
  total distance, best drift), whole-file validated;
  corrupt refuses untouched (`ERR_INVALID_DATA`),
  missing is `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: arrows/WASD drive, `Space` is the
  handbrake (`handbrake` InputMap = physical `Space`
  `32`, deadzone 0.5; hold while turning to drift,
  skid marks drawn), tan strip is gravel, pale patch
  is ice, stop in the green pit and press `F` to
  refuel, `R` resets, walls kill momentum. Records
  persist to `user://vehicle.cfg`.
- Proposed repo home: `cli/godot/sample-vehicle/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `handbrake` = Space |
| `vehicle.gd` | Driving logic (drift, surfaces, fuel) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_vehicle.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-vehicle
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_VEHICLE_PASS, exit 0
```

## Known limits

- Arcade bicycle-ish model only: no per-wheel
  suspension, weight transfer, tyre curves, damage,
  collisions (the game owns walls; demo clamps and
  stops), drafting, or AI drivers.
- One fixed car tune; surfaces are three grip values,
  no slope/wind/water. Fuel is a simple tank, no
  consumption by gear/load beyond throttle.
- `advance` subdivides but applies inputs constantly
  across the step; use per-frame deltas for feel.
- Records are an editable `ConfigFile`: no anti-cheat.
