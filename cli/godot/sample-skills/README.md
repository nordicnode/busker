# Busker sample-skills — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 skill-tree template, trap-free and
UID-free. Local draft only. No publish, no PR. Licence/D1/
provider/clearance/owners gates unchanged; decides none.

## How it works

- `skills.gd` (`RefCounted`, no autoload, one per character):
  tree as data — three branches (might/magic/agility), eight
  skills with per-rank point costs, max ranks, and rank
  prerequisites (e.g. Fireball needs Spark rank 2). Starts
  with 6 points; `grant_points` adds more.
- `unlock_blocker(id)` returns `""` or
  `unknown`/`maxed`/`prerequisite`/`points` for UI text;
  `unlock` refuses with nothing changed and no signal.
  `unlockable()` lists what can be taken now.
- `refund_skill` returns one rank's cost, refused while an
  unlocked dependent needs that rank (refund the dependent
  first). `respec()` refunds everything, keeps total points.
  Signals only on real mutation.
- Derived bonuses: damage (Power/Cleave/Whirlwind), magic
  (Spark/Fireball/Meteor), speed (Dash/Shadowstep).
- Save/load via `ConfigFile`, whole-file validated: unknown
  sections/skills, wrong types, negative total, rank out of
  range, spent over total, or a rank whose prerequisite is
  unmet are refused with live state untouched; missing file
  is `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: `1`–`8` unlock in tree order, `Shift+1`–`8`
  refund, `G` grant a point (`grant_point` InputMap =
  physical G `71`, deadzone 0.5), `R` respec. Persists to
  `user://skills.cfg` after each change. Status label lists
  every skill with rank/cost/state.
- Proposed repo home: `cli/godot/sample-skills/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, grant_point InputMap |
| `skills.gd` | Tree data, unlock/refund/respec, save/load |
| `main.gd` / `main.tscn` | Demo keys, status list |
| `tests/test_sample_skills.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # 1-8 unlock, Shift+1-8 refund, G grant, R respec
cp -r . /tmp/sample-skills && godot --headless --path /tmp/sample-skills \
  --script res://tests/engine_test.gd   # expect SAMPLE_SKILLS_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run with
  verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- `parse_input_event` timing vs `_unhandled_input` flagged;
  report a missed press, do not silently use `action_press`.
- Fixed tree/bonuses only — no graphical tree layout, skill
  effects/abilities, exclusivity choices, or respec cost;
  deliberately minimal. Demo save is the demo's own; a real
  game decides when to save and where points come from.
