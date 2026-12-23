# Busker sample-levelup — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 level-up/XP template, trap-free and
UID-free. Local draft only. No publish, no PR. Licence/D1/
provider/clearance/owners gates unchanged; decides none.

## How it works

- `levelup.gd` (`RefCounted`, no autoload, one per character):
  curve `50*L*(L-1)` total XP to reach level L (L2=100, L3=300,
  L4=600, L5=1000), cap level 20 (19000 XP). Level is derived
  from total XP, never stored apart. `gain_xp` returns the
  amount actually applied — non-positive amounts and gains at
  the cap apply 0 and emit nothing; excess past the cap is
  discarded. A gain crossing several thresholds emits
  `level_up` once per level gained, in order.
- Each level grants 3 stat points; `spend_point` on
  attack/defense/vitality (unknown stat refused, empty pool
  refused, refusals change nothing). Derived stats also grow
  per level: HP `100+10/level` (+5/vitality point), ATK
  `10+2/level` (+1/point), DEF `5+1/level` (+1/point).
- Save/load via `ConfigFile`, whole-file validated: wrong
  types, negative/over-cap XP, unknown spent keys, or more
  points spent than the loaded level earned are refused with
  live state untouched; missing file is `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: `X` gain 40 XP (`gain_xp` InputMap =
  physical X `88`, deadzone 0.5), `K` gain 75, `1`/`2`/`3`
  spend on attack/defense/vitality, `R` reset. Persists to
  `user://levelup.cfg` after each change; `R` deletes it.
  Status label + XP bar; level-up called out in the note.
- Proposed repo home: `cli/godot/sample-levelup/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, gain_xp InputMap |
| `levelup.gd` | XP curve, levels, stat points, save/load |
| `main.gd` / `main.tscn` | Demo keys, label, bar |
| `tests/test_sample_levelup.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # X/K gain XP, 1/2/3 spend, R reset
cp -r . /tmp/sample-levelup && godot --headless --path /tmp/sample-levelup \
  --script res://tests/engine_test.gd   # expect SAMPLE_LEVELUP_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run with
  verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- `parse_input_event` timing vs `_unhandled_input` flagged;
  report a missed press, do not silently use `action_press`.
- Fixed curve/stats only — no XP sources/scaling by enemy,
  skill trees, respec, or party sharing; deliberately minimal.
  Demo save is the demo's own; a real game decides when to save.
