# Busker sample-stealth — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 stealth template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `stealth.gd` (`RefCounted`, no autoload): **pure
  guard logic** — no rendering, no physics, no RNG.
  The game owns one guard, calls
  `advance(delta, player_pos, line_of_sight, crouched,
  light)` from `_process`, and reports footsteps or
  thrown distractions via `report_noise(pos, radius)`.
  Line of sight is the game's raycast result; the
  guard applies range, cone, crouch and light.
- Vision: 260 px range, ±40° cone around facing,
  36 px proximity sense (ignores facing, not walls).
  Crouching shrinks range to 65%, darkness to
  `0.55 + 0.45 * light`, so shadow + crouch is the
  safest way past. `can_see()` is a pure query.
- Awareness 0–100 rises while seen — faster when
  close, lit and standing (15–70/s before modifiers)
  — and decays unseen (10/s patrolling, 6/s
  suspicious). At 35 the guard turns **suspicious**
  and investigates the stimulus, scanning 2 s on
  arrival; at 100 it is **alert** (`spotted` once per
  alert entry) and chases the last seen position.
- Losing sight in alert for 3 s drops to **search**
  at the last seen position (`lost_player`), scanning
  4 s, then **return** to the nearest waypoint and
  resume **patrol**. Reappearing during search
  re-alerts immediately.
- Noise within its radius raises awareness to at
  least 60 and draws an investigation, but never
  alerts by itself — distractions work. An alert
  guard ignores noise. Touching the guard (≤ 24 px)
  is `caught` in any state.
- Patrol waypoints default to a rectangle; replace
  with `set_waypoints()` (≥ 2 finite points, refused
  otherwise, unchanged). Refused inputs (negative or
  non-finite delta/position, light outside 0–1,
  non-positive noise radius) change and emit nothing.
- `finish_run()` reports a ghost clear when the run
  was never alerted. Only records persist via
  `ConfigFile` (times spotted / caught / ghost
  clears), whole-file validated; corrupt refuses
  untouched (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` keeps records.
- `main.gd` demo: arrows/WASD move, `C` toggles
  crouch (`crouch` InputMap = physical `C` `67`,
  deadzone 0.5; slow, silent, harder to see),
  `Shift` sprints (loud, 220 px noise; walking
  90 px), dark rectangles are shadow, walls block
  sight, `R` resets. Reach the green exit unseen for
  a ghost clear. Records persist to
  `user://stealth.cfg`.
- Proposed repo home: `cli/godot/sample-stealth/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `crouch` = C |
| `stealth.gd` | Guard logic (states, awareness) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_stealth.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-stealth
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_STEALTH_PASS, exit 0
```

## Known limits

- One guard, no guard-to-guard communication, no
  bodies-found, takedowns, hiding spots, disguises,
  cameras, or light meters beyond the 0–1 input.
- No pathfinding: the guard walks straight at its
  target, so waypoints/stimuli must be reachable in
  a straight line or the game must steer it. The
  demo arena is open enough for its rectangle patrol.
- `advance` applies one step per call (no event
  subdivision); use per-frame deltas, not multi-second
  jumps, or transitions land late.
- Facing snaps to movement direction; scan rotation
  is fixed. No hearing direction falloff beyond the
  noise radius, and no player noise model in
  `stealth.gd` (the demo's radii are illustrative).
- Records are an editable `ConfigFile`: no anti-cheat.
