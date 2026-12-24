# Busker sample-buffs — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 status-effects template, trap-free
and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; decides
none.

## How it works

- `buffs.gd` (`RefCounted`, no autoload, one per character):
  definitions are data (`DEFS`: might/regen/poison/shield/
  weaken/haste); runtime state is one entry per effect id —
  stacks, remaining seconds, tick accumulator, power. Time
  only moves via `advance(delta)`, never wall-clock, so
  behaviour is deterministic and headless-assertable.
- Stacking modes: `stack` (+1 to max, duration refreshed;
  at cap stacks stay, duration refreshes), `refresh`
  (duration refreshed, tick accumulator preserved), `ignore`
  (re-apply refused `ERR_UNAVAILABLE`, unchanged),
  `strongest` (higher power replaces + refreshes, equal
  refreshes, weaker refused unchanged). Unknown id is
  `ERR_INVALID_PARAMETER`.
- DoT/HoT: `tick_amount` HP per `tick_interval` × stacks.
  Ticks accrue only for time the effect is alive — advancing
  past expiry never over-ticks. `advance` returns total
  signed tick HP, emits `ticked` per tick and `expired`
  once per effect; processing order is sorted effect id.
  Non-positive delta does nothing.
- `modifier(stat)` sums power × stacks (might x3 = +15
  attack, weaken = -4). `dispel_tag("debuff")` removes by
  tag and returns the count.
- Save/load via `ConfigFile`, whole-file validated: unknown
  ids/sections, wrong shapes/types, stacks outside 1..max,
  remaining outside (0, duration], tick accumulator outside
  [0, interval) (0 for non-ticking), or power outside
  -99..99 are refused with live state untouched; missing
  file is `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: `1`–`6` apply might/regen/poison/shield/
  weaken/haste (`M` also applies might via the `apply_might`
  InputMap action, physical M `77`, deadzone 0.5), `D`
  dispel debuffs, `R` reset. `_process` advances effects;
  tick HP moves the demo pool.
- Proposed repo home: `cli/godot/sample-buffs/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, apply_might InputMap |
| `buffs.gd` | Definitions, stacking, ticks, save/load |
| `main.gd` / `main.tscn` | Demo keys, HP/modifier label |
| `tests/test_sample_buffs.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # 1-6 apply, D dispel, R reset
cp -r . /tmp/sample-buffs && godot --headless --path /tmp/sample-buffs \
  --script res://tests/engine_test.gd   # expect SAMPLE_BUFFS_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Fixed definition set; no per-source instances (two casters'
  poisons share one entry), no diminishing returns, no
  stat caps/clamps — the caller owns derived-stat policy.
  Demo HP pool is the demo's own.
