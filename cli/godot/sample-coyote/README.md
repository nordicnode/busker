# Busker sample-coyote — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating coyote time +
jump buffering, separate from the package fixture traps
(`secret.gd`, `.env`, `ignored.gd`, `Player.cs`, hand-authored
UIDs, etc. — none present). Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this does
not decide any of them.

## Alignment

- Timer logic identical to the package coyote task diff:
  `coyote_time = jump_buffer_time = 0.10` s; coyote timer
  refreshes on floor, buffer timer refreshes on jump press;
  jump fires when both > 0, consuming both timers (no double
  jump from stale windows).
- InputMap identical to the fixture: `jump` = physical Space
  (`physical_keycode: 32`, deadzone 0.5); movement via built-in
  `ui_left`/`ui_right`; gravity + 32×48 player shape.
- Scene differs from sample-save in one deliberate way: the
  floor is a 400-wide ledge (x 0..400, top y=124 = player
  bottom at rest) so walking right leaves the floor and the
  coyote window is actually exercisable.
- Proposed repo home: `cli/godot/sample-coyote/`. This
  directory is the local draft of that; nothing has been copied
  into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, jump InputMap (no autoload) |
| `player.gd` | Gravity/movement + coyote/buffer timers |
| `main.tscn` | Main (Node2D) → Player, ledge Floor |
| `tests/test_sample_coyote.py` | Static shape/alignment + timer-window simulation |
| `tests/engine_test.gd` | Headless engine test (coyote fire + expired window), **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # arrows move; walk off the ledge, Space within
                 # 0.10 s still jumps; press just before landing
                 # and the buffered jump fires on touchdown
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-coyote && godot --headless --path /tmp/sample-coyote \
  --script res://tests/engine_test.gd   # expect SAMPLE_COYOTE_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python timer
  simulation only. This tree needs its own engine run, verbatim
  stdout/stderr, before any claim.
- Scene/project files are hand-authored (no editor), though
  trap-free and UID-free; editor import may add `.godot/` and
  `*.uid` files (gitignored / expected).
- `Input.parse_input_event` timing vs `is_action_just_pressed`
  is a flagged risk in the engine test; if the press is missed,
  report that — do not silently switch to `Input.action_press`,
  which proves mechanics but not the InputMap binding.
- Jump buffering is covered by the Python simulation, not the
  engine draft (landing-frame timing is the flaky part);
  coyote fire/expire are the engine assertions.
