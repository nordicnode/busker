# Busker sample-camera — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 camera-follow template: a `Camera2D` rig
with exponential smoothing, a deadzone, velocity lookahead,
world limits, trauma-based screen shake and clamped zoom,
over a level three screens wide so all of it is visible.
Sibling of `sample-coyote/` (platforming feel) and
`sample-checkpoint/` (respawn loop); this one is the view.
Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `camera_rig.gd`: manual follow math. Godot has built-in
  `position_smoothing`, limits and drag margins; this spells
  the math out so it is unit-testable and tunable:
  - **Goal**: target position plus horizontal lookahead
    (`velocity.x * 0.35`, capped ±160 px; no vertical
    lookahead, so jumping does not bob the camera), pulled
    back to the nearest edge of a 64×48 deadzone — small
    target moves do not move the camera at all.
  - **Smoothing**: exponential damp, weight
    `1 - exp(-5 * delta)` — frame-rate independent, monotonic,
    no overshoot. `smoothing_enabled = false` snaps to goal.
  - **Limits**: centre clamped so the whole view stays
    inside `world_limits` (default 0,0–3456,648); a world
    smaller than the view centres instead. Zoom shrinks the
    half-view, so limits loosen as you zoom in.
  - **Shake**: `add_trauma(amount)` accumulates to a 1.0
    cap; offset is `24 * trauma²` on deterministic sine
    curves, trauma decays 1.6/s, `shake_finished` fires once
    when it reaches zero. Shake lives on `offset`, so the
    follow position is never polluted.
  - **Zoom**: `set_zoom_level` clamps 0.5–2.0 and re-clamps
    the centre immediately.
  - Refusals change nothing: null target, non-positive or
    non-finite trauma/zoom → `ERR_INVALID_PARAMETER`; snap
    with no target → `ERR_UNAVAILABLE`; non-positive or
    non-finite `delta` is ignored.
- `main.gd`/`main.tscn`: player on a flat floor (top y=560)
  between end walls at x=0 and x=3456, landmark pillars
  every 576 px generated in code. Arrows move, **Space**
  (`jump`, physical 32) jumps, **S** (`shake`, 83) adds
  trauma, **T** (`toggle_smoothing`, 84) toggles smoothing,
  **Q/E** (`zoom_out` 81 / `zoom_in` 69) zoom. Status label
  on a `CanvasLayer`, so it does not scroll.
- Intended repo home if adopted: `cli/godot/sample-camera/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/shake/T/Q/E |
| `camera_rig.gd` | Follow/deadzone/lookahead/limits/shake/zoom rig |
| `main.gd` / `main.tscn` | Player, wide floor, walls, landmarks, HUD |
| `tests/test_sample_camera.py` | Static shape + camera-math mirror tests |
| `tests/engine_test.gd` | Headless follow/limits/shake test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # run right; watch lookahead, limits, S shake
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-camera && godot --headless \
  --path /tmp/sample-camera --script res://tests/engine_test.gd
# expect SAMPLE_CAMERA_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft disables rig/main processing and steps
  `update_camera` with fixed deltas for determinism; real
  per-frame feel (smoothing rate, deadzone size, lookahead)
  is unproven until someone plays it in-engine. Headless
  `get_viewport_rect()` size and `enabled`/current-camera
  behaviour are asserted only loosely.
- One flat floor, horizontal emphasis: vertical follow exists
  in the math but the demo limits pin the centre y. No
  room-based cameras, no target switching UI, no parallax.
  Out of scope.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
