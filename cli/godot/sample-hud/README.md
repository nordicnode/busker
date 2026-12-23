# Busker sample-hud — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 health-bar HUD template, trap-free
and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `hud.gd` (`CanvasLayer`, builds its own controls in
  `_ready`, no scene wiring): call
  `set_health(current, max_health)` on change; values clamp,
  unchanged calls return `false` and emit nothing.
- Fill animates toward the target at 1.5 fraction/s; a pale
  ghost bar drains at 0.35/s after damage to show recent
  loss, and snaps up instantly on heal (never lags a heal).
- Colour thresholds: green > 50%, amber > 25%, red <= 25%,
  pulsing alpha while alive at low health, steady when dead.
  Numeric `HP current/max` label under the bar.
- Display only: the game owns health state (see sample-health
  for a damage component); the HUD never mutates it.
- `main.gd` demo: `H` hurt 15 (`hurt` InputMap = physical H
  `72`, deadzone 0.5), `J` heal 15, `K` max +20, `R` reset.
- Proposed repo home: `cli/godot/sample-hud/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, hurt InputMap |
| `hud.gd` | Animated bar, ghost, thresholds, label |
| `main.gd` / `main.tscn` | Demo keys + HUD node |
| `tests/test_sample_hud.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # H hurt, J heal, K max+20, R reset
cp -r . /tmp/sample-hud && godot --headless --path /tmp/sample-hud \
  --script res://tests/engine_test.gd   # expect SAMPLE_HUD_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run with
  verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- `parse_input_event` timing vs `_unhandled_input` flagged;
  report a missed press, do not silently use `action_press`.
- Fixed 400px bar, no theming/anchors for other resolutions,
  no damage numbers or screen shake — deliberately minimal.
