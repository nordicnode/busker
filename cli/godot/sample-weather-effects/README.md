# Busker sample-weather-effects — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 weather **gameplay
effects** template, trap-free and UID-free. Local
draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates
unchanged; decides none. Companion to
`sample-weather` (states, blending, particles):
that template owns the sky, this one owns what
the weather does to gameplay.

## How it works

- `weather_effects.gd` (`RefCounted`, no autoload,
  no RNG): **pure effects logic**. Seven conditions
  as data — clear, rain, storm, snow, blizzard,
  fog, heatwave — each with per-minute
  wetness/chill/heat rates plus visibility,
  movement, stamina, detection, fire and crop
  factors, slipperiness and projectile drift.
  `set_condition(name, intensity)` with intensity
  0-1 scales positive rates and pulls every
  factor toward 1 (half-strength storm is halfway
  to neutral).
- Three exposure meters (wetness, chill,
  heat_stress, each 0-100) advance over game
  minutes via `advance(minutes)` (at most 240 per
  call, stepped per minute). Wetness amplifies
  chill and blunts heat. Named stages per meter
  (dry/damp/wet/soaked, comfortable/chilly/
  freezing/hypothermic, comfortable/warm/
  overheated/heatstroke) signal on entry;
  hypothermia and heatstroke are counted and
  drain health, freezing/overheated drain it
  slower, and health recovers once both meters
  are comfortable. Collapse at 0 health zeroes
  movement until recovery.
- `set_sheltered(true)` cuts exposure rates to a
  tenth and doubles recovery (and stops the
  unsheltered-minutes record). Gear — umbrella,
  coat, boots, sunhat, scarf — is bought with
  gold (`buy`, start 120) and equipped/unequipped;
  wet/chill/heat/slip resistances stack
  multiplicatively.
- Derived queries for the game to consume:
  `movement_factor()` (condition x slip x stage
  penalty), `visibility_factor()` /
  `visibility_radius(base)`, `detection_factor()`
  (fog and blizzards hide you),
  `stamina_factor()`, `fire_factor()` (rain
  douses, heatwave spreads), `crop_factor()`
  (rain waters, blizzard kills), `slip()` and
  `projectile_drift()`. Refusals (unknown
  condition/gear, bad intensity/advance, unowned,
  unaffordable, already owned/equipped) change
  and emit nothing.
- The whole state persists via `ConfigFile`
  (condition, intensity, shelter, meters, health,
  gold, owned/equipped gear, unsheltered minutes
  per condition, worst chill/heat, hypothermia/
  heatstroke counts), whole-file validated
  including consistency (equipped subset of
  owned, worst at least current, danger counts
  exactly when worst reached 85); corrupt refuses
  untouched (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` restores clear
  skies and 120 gold.
- `main.gd` demo: `1`-`7` pick the condition,
  `Space` (`toggle_shelter` InputMap = physical
  `Space` `32`, deadzone 0.5) toggles shelter,
  `+`/`-` adjust intensity, `Q` cycles gear, `B`
  buys it, `E` equips/unequips, arrows/WASD move
  the dot at `movement_factor()` speed inside its
  visibility ring, `R` resets. One real second is
  one game minute. Persists to
  `user://weather_effects.cfg`.
- Proposed repo home:
  `cli/godot/sample-weather-effects/` only.
  Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `toggle_shelter` = Space |
| `weather_effects.gd` | Effects logic (meters/gear/modifiers) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_weather_effects.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-weather-effects
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
```

Expect `SAMPLE_WEATHER_EFFECTS_PASS`, exit 0.

## Limits

- One exposed character; no per-NPC exposure,
  clothing wetness per layer, wind direction
  (drift is a signed scalar), lightning strikes,
  flooding, or seasonal acclimatisation.
- Factors are flat multipliers the game must
  apply itself; nothing here moves, hides or
  burns anything on its own.
- Shelter is a boolean the game sets; no roof
  detection. The save file is editable. No
  anti-cheat.
- Engine behaviour unproven locally (no Godot on
  the authoring VM); rendered look unasserted
  headless.
