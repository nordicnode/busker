# Busker sample-weather — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 weather system: one drop-in node blends
between clear/cloudy/rain/storm/snow, driving pooled
rain/snow particles, drifting clouds, fog/darkness
overlays and deterministic storm lightning. Local draft
only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `weather.gd`: states are data. Each names target values
  for `cloud_cover`, `precipitation`, `wind` (-1..1),
  `fog` and `darkness`; `set_weather(state, seconds)`
  blends the live values toward the targets over the
  transition (default 3 s, 0 snaps, max 60) instead of
  snapping, so rain fades in and wind picks up.
  `weather_changed(from, to)` fires at the switch,
  `transition_finished(state)` once when every parameter
  arrives. Re-selecting the current state is a silent
  no-op, even mid-transition toward it; redirecting
  mid-transition blends back from the current values.
  - **Precipitation**: two pooled `CPUParticles2D`
    emitters built in code (400 rain streaks, 300 snow
    dots; textures generated, no binary assets).
    `amount` follows the blended precipitation
    value and wind bends gravity sideways. The kind
    follows the target state, so drops start/stop at the
    switch while the amount fades.
  - **Clouds/overlays**: six generated cloud polygons
    drift with the wind and fade with `cloud_cover`;
    full-screen darkness and fog overlays take their
    alpha from the blended values. HUD sits on its own
    `CanvasLayer`, above all three overlays.
  - **Lightning**: only in storm once precipitation
    passes 0.7. Spacing is deterministic from the strike
    count (`2.0 + fmod(count * 1.37, 4.0)` s, no RNG),
    flash alpha decays at 4/s, `lightning_struck(count)`
    fires per strike — headless tests can step it exactly.
  - **Auto-cycle**: `set_auto_cycle(true, interval)`
    walks clear → cloudy → rain → storm → snow in order,
    one state per interval (1-3600 s), wrapping.
  - **Refusals change nothing**: unknown state,
    transition outside 0-60 s, auto interval outside
    1-3600 s, negative/non-finite delta or values →
    `ERR_INVALID_PARAMETER`. `param(name)` returns the
    live blended value, `NAN` for an unknown name.
  - `advance(delta)` is the deterministic core;
    `_process` just calls it. Note a single large
    `advance()` blends first, then runs auto/lightning
    for the whole step — step in frame-sized deltas for
    exact interleaving.
- `main.gd`/`main.tscn`: player on a flat floor (top
  y=560), hills, house, tree. Arrows move, **Space**
  (`jump`, physical 32) jumps, **1-5** pick
  clear/cloudy/rain/storm/snow, **W** (`cycle_weather`,
  87) cycles, **T** (`toggle_auto`, 84) toggles
  auto-cycle every 20 s. Status shows state, cloud %,
  precip %, wind and fog %.
- Intended repo home if adopted: `cli/godot/sample-weather/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/W/T |
| `weather.gd` | State targets, blending, particles, lightning |
| `main.gd` / `main.tscn` | Player, floor, house, tree, HUD |
| `tests/test_sample_weather.py` | Static checks + Python mirror |
| `tests/engine_test.gd` | Headless engine draft (unrun locally) |
| `.gitignore` | `.godot/`, `*.import` |

## Tests

```
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Static exact-file-set/shape checks plus a Python mirror
of the blend/auto/lightning math (halfway values,
mid-transition redirect, deterministic strikes, refusals
unchanged). The engine draft expects `SAMPLE_WEATHER_PASS`
under `godot --headless --path <copy> --script
res://tests/engine_test.gd`; it has **not** been run
locally (no Godot on this VM, E1/E2 owed). Particle
emitting/amount and overlay alphas are asserted as node
state, not rendered pixels; whether `CPUParticles2D`
advances under the headless dummy renderer, and the
rendered look generally, are unproven.

## Limits

Single fixed 1152x648 screen; overlays/clouds/particle
emitters are sized for it, with no camera/scrolling
story. No temperature/seasons, no sound, no gameplay
effects (wind does not push the player — read
`param("wind")` and apply it yourself), no persistence.
