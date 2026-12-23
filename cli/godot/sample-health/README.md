# Busker sample-health — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 health/damage template, trap-free and
UID-free. Local draft only. No publish, no PR. Licence/D1/
provider/clearance/owners gates unchanged; decides none.

## How it works

- `health.gd` (`RefCounted`, no autoload, one per entity):
  `take_damage`/`heal` return actual amount after clamping;
  non-positive, invulnerable, and dead-state damage refused;
  heal never revives — `revive(to)` is explicit and clamps
  1..max; `died` fires once per death; `health_changed` only on
  real change; `set_max_health` clamps current down, never
  grows it for free.
- `main.gd` demo: `H` hurt 25 (`hurt` InputMap = physical H
  `72`, deadzone 0.5), `J` heal 25, `R` revive 50, `I` toggle
  invulnerable; status label + HP bar via signals.
- Proposed repo home: `cli/godot/sample-health/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, hurt InputMap |
| `health.gd` | Damage/heal/death/revive/invulnerable |
| `main.gd` / `main.tscn` | Demo keys, label, bar |
| `tests/test_sample_health.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # H hurt, J heal, R revive, I invulnerable
cp -r . /tmp/sample-health && godot --headless --path /tmp/sample-health \
  --script res://tests/engine_test.gd   # expect SAMPLE_HEALTH_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run with
  verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- `parse_input_event` timing vs `_unhandled_input` flagged;
  report a missed press, do not silently use `action_press`.
- No armour/resistance, damage types, regen, or persistence —
  deliberately minimal.
