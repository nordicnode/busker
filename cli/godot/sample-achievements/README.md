# Busker sample-achievements — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 achievements template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `achievements.gd` (`RefCounted`, no autoload): eight
  achievements as data, each watching one integer stat
  (`coins`, `jumps`, `wins`, `steps`) with a target and a
  point value. The game reports what happened via
  `record("coins")` / `record("coins", 5)`; this never
  polls gameplay.
- An achievement unlocks exactly once, when its stat
  reaches the target, and stays unlocked until `reset()`.
  One `record` crossing several targets unlocks them in
  definition order. Signal order per record:
  `progress_changed`, then `achievement_unlocked` per new
  unlock, then `all_unlocked` if that was the last one,
  then `state_changed`. Unknown stats and non-positive
  amounts return `ERR_INVALID_PARAMETER` and change and
  emit nothing.
- Unlocks queue a toast; the UI drains it oldest-first
  with `pop_toast()` (`""` when empty), so a burst of
  unlocks shows one at a time instead of overwriting.
  The queue is session-only: loading a save never
  re-toasts old unlocks.
- Two achievements are hidden: while locked,
  `display_title()` / `display_description()` mask them
  as `???` / `Hidden achievement.`; progress is still
  tracked. `progress(id)` clamps at the target, so
  overshoot never displays as 60/50. Points and
  completion are derived from the unlock set, never
  stored apart.
- Save/load via `ConfigFile`, whole-file validated
  including stat/unlock consistency: an unlock the stats
  do not justify, or a target met but not unlocked, is
  corrupt. Unknown sections/keys, wrong types, negative
  stats, and unknown/duplicate unlocks refuse with live
  state untouched; a missing file returns
  `ERR_FILE_NOT_FOUND`; missing keys take defaults.
- `main.gd` demo: arrows walk (a step every 40px),
  Space jumps, `C` collects a coin, `W` wins a round.
  `A` toggles the panel (`show_achievements` InputMap =
  physical A `65`, deadzone 0.5), `R` resets. Progress
  persists to `user://achievements.cfg`.
- Proposed repo home: `cli/godot/sample-achievements/`
  only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, show_achievements InputMap |
| `achievements.gd` | Definitions, stats, unlocks, toasts, save/load |
| `main.gd` / `main.tscn` | Demo actions, panel, toast UI |
| `tests/test_sample_achievements.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # arrows, Space, C coin, W win, A panel, R
cp -r . /tmp/sample-achievements && godot --headless --path /tmp/sample-achievements \
  --script res://tests/engine_test.gd   # expect SAMPLE_ACHIEVEMENTS_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Fixed definition list and integer stats only: no
  platform achievements (Steam etc.), no timestamps or
  unlock dates, no per-achievement custom conditions
  beyond one stat target, no partial-credit tiers, no
  icons, and no anti-cheat — a player can edit the save.
  Stats only ever increase via `record`; a game that
  tracks an absolute value must diff it before reporting.
