# Busker sample-enemy — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 enemy-patrol template: an enemy walks a
patrol segment, pauses at each end, chases the player on
sight, and deals contact damage on a cooldown. Sibling of
`sample-health/` (damage component), `sample-state/`
(state machine) and `sample-checkpoint/` (respawn loop);
this one is the patrolling hazard. Local draft only.
No publish, no PR. Licence/D1/provider/clearance/owners
gates unchanged.

## Behaviour

- `enemy.gd`/`enemy.tscn`: `CharacterBody2D` with an
  `Area2D` touch zone and an eye that flips with facing.
  Patrols `home_x ± patrol_distance` (default 160 px at
  80 px/s), pauses `wait_time` (0.8 s) at each end, and
  flips early on `is_on_wall()`. States: `patrol`, `wait`,
  `chase`; signals `turned(direction)`,
  `state_changed(state)`, `player_hit(damage)`.
- **Chase**: a target set via `set_target()` within
  `sight_range` (220 px, |Δy| ≤ 80) is chased at
  130 px/s; sight is lost only past 1.4× range
  (hysteresis, so it does not flicker at the edge).
  Hitting a wall while chasing gives up and resumes
  patrol. No pathfinding, no ledge detection — it will
  walk off a cliff edge inside its patrol segment.
- **Contact**: touching the player deals
  `contact_damage` (20) at most once per
  `contact_cooldown` (1.0 s); `try_contact()` returns the
  damage dealt, 0 while cooling down.
- `set_patrol(distance, speed, wait)` reconfigures live;
  non-positive/non-finite distance or speed, or a
  negative/non-finite wait, returns
  `ERR_INVALID_PARAMETER` and changes nothing.
- `main.gd`/`main.tscn`: arrows move, **Space** (`jump`,
  physical 32) jumps. Enemy placed at x=620 on a flat
  floor (top y=560), so it patrols 460–780. Contact
  costs 20 HP with knockback (0.25 s input lockout);
  lethal damage respawns at start with full HP and
  counts a death. Status label shows HP/deaths/enemy
  state. Health is a plain int here (the component
  version is `sample-health/`).
- Intended repo home if adopted: `cli/godot/sample-enemy/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump action |
| `main.gd` / `main.tscn` | Player, floor, HP/knockback/respawn |
| `enemy.gd` / `enemy.tscn` | Patrol/wait/chase enemy, touch area |
| `tests/test_sample_enemy.py` | Static shape + patrol mirror tests |
| `tests/engine_test.gd` | Headless patrol/chase/contact test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # walk right into its sight range
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-enemy && godot --headless \
  --path /tmp/sample-enemy --script res://tests/engine_test.gd
# expect SAMPLE_ENEMY_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape +
  Python mirror only. Engine test needs a HAL run with
  verbatim stdout/stderr.
- Engine draft drives patrol/chase by teleporting the
  player and awaiting physics frames; `body_entered`
  touch timing is not asserted in-engine (contact is
  exercised via `try_contact()`), and wall-flip is
  mirror-only (demo floor has no walls).
- One enemy, flat floor: no ledge/cliff detection, no
  attack telegraph, no player attack/stomp, no enemy
  health. Out of scope.
- Hand-authored scenes/project, trap-free and UID-free;
  editor import may add `.godot/` and `*.uid`
  (gitignored / expected).
