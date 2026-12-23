# Busker sample-state — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a guarded finite
state machine, separate from the package fixture traps (`secret.gd`,
`.env`, `ignored.gd`, `Player.cs`, hand-authored UIDs — none
present). Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this
decides none of them.

## How it works

- `state_machine.gd` (`Node`, no autoload): transitions are data —
  `idle -> walk, jump`; `walk -> idle, run, jump`;
  `run -> idle, walk, jump`; `jump -> idle, walk, run` (landing).
  `change_state()` returns `ERR_INVALID_PARAMETER` for unknown
  states and `ERR_UNAVAILABLE` for disallowed transitions,
  changing nothing either way. Re-entering the current state is a
  no-op `OK` with no signal. `state_changed(from, to)` fires only
  on real changes; `previous_state`, `history`, and
  `time_in_state` (reset on change) are tracked.
- `main.gd` demo: `1` idle, `2` walk, `3` run, Space jump
  (`jump` InputMap action = physical Space `32`, deadzone 0.5).
  Square speed follows the state; jump arcs and auto-lands to
  `idle` after 0.6 s. Refused transitions (e.g. idle -> run) are
  shown in the status label, not hidden.
- Proposed repo home: `cli/godot/sample-state/`. This directory
  is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, jump InputMap (no autoload) |
| `state_machine.gd` | Guarded transitions, signal, history |
| `main.gd` | Demo keys, state-driven speed, jump arc |
| `main.tscn` | Main → StateMachine, Square, Status |
| `tests/test_sample_state.py` | Static shape + FSM simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # 1 idle, 2 walk, 3 run, Space jump
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-state && godot --headless --path /tmp/sample-state \
  --script res://tests/engine_test.gd   # expect SAMPLE_STATE_PASS, exit 0
```

Static tests (no Godot needed):

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers

- GDScript/scene not engine-executed locally (no Godot on the
  authoring VM; E1/E2 owed) — proof is static/simulation only.
  Engine test above is drafted, not run; HAL run against a copy
  with verbatim stdout/stderr is the ask. Flagged risk:
  `parse_input_event` timing vs `_unhandled_input`.
- Licence/D1/provider/clearance UNKNOWN/owners/publish gates
  unchanged. Draft PR only, HAL merges, after licence + D1.
