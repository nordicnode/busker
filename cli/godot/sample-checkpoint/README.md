# Busker sample-checkpoint — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 checkpoint/respawn template: touching a flag
moves the respawn point there, death returns you to it with
full health, and the current checkpoint persists across
restarts. Sibling of `sample-save/` (save slots),
`sample-gameover/` (death overlay) and `sample-coyote/`
(platforming feel); this one is the touch → die → respawn
loop. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `checkpoint.gd`/`checkpoint.tscn`: `Area2D` flag with an
  exported `checkpoint_id` and a `Spawn` marker. A body in
  group `player` entering emits `touched`; the flag itself
  only shows active (green) / inactive (grey).
- `main.gd`/`main.tscn`: Main owns the current checkpoint —
  exactly one flag lit at a time. Arrows move, **Space**
  (`jump`, physical 32) jumps, **H** (`hurt`, physical 72)
  deals 34 damage from 100 HP, **R** (`respawn`, physical 82)
  respawns manually. Two flags, `cp1` at x=400 and `cp2` at
  x=800, on a flat floor (top y=560).
- **Death** — lethal damage or falling past `KILL_Y` (800) —
  increments the death count and respawns at the current
  checkpoint's spawn marker (level start if none), velocity
  zeroed, health restored. Manual R respawn is not a death.
- **Persistence**: activating a checkpoint saves its id to
  `user://checkpoint.cfg` (`checkpoint/id`, ConfigFile); a
  restart resumes there, player placed at its spawn. Missing
  file is a fresh start; wrong type or unknown id falls back
  to start and the file is left untouched.
- Refusals change nothing: unknown id
  `ERR_INVALID_PARAMETER`; re-activating the current
  checkpoint is a no-op `OK` — no signal, no re-save.
  Signals `checkpoint_activated(id)` / `respawned(deaths)`.
- Intended repo home if adopted: `cli/godot/sample-checkpoint/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/hurt/respawn |
| `main.gd` / `main.tscn` | Player, floor, current-checkpoint owner |
| `checkpoint.gd` / `checkpoint.tscn` | Flag area, spawn marker, touch signal |
| `tests/test_sample_checkpoint.py` | Static shape + respawn mirror tests |
| `tests/engine_test.gd` | Headless touch/death/resume test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # run right into a flag, then press H three times
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-checkpoint && godot --headless \
  --path /tmp/sample-checkpoint --script res://tests/engine_test.gd
# expect SAMPLE_CHECKPOINT_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft touches cp1 by teleporting the player into its
  area and awaiting physics frames — `body_entered` timing
  under headless physics is unproven; fall death past `KILL_Y`
  is asserted in the mirror only, not in-engine.
- One flat floor: no one-way/checkpoint-order enforcement
  (cp2 can be lit before cp1), no respawn animation or
  invulnerability window, health is a plain int here (the
  component version is `sample-health/`). Out of scope.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
