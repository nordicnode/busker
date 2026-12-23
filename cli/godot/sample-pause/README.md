# Busker sample-pause — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a pause menu,
separate from the package fixture traps (`secret.gd`, `.env`,
`ignored.gd`, `Player.cs`, hand-authored UIDs — none present).
Local draft only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; this decides none of them.

## How it works

- `pause` InputMap action = physical Escape (`4194305`) and
  P (`80`), deadzone 0.5.
- `PauseMenu` CanvasLayer has `process_mode = 3`
  (`PROCESS_MODE_ALWAYS`) so it receives input and button
  presses while `get_tree().paused` is true; gameplay (`Main`)
  stays pausable by default, so its moving square and elapsed
  counter freeze.
- Esc/P toggles; Resume unpauses; Restart unpauses **before**
  `reload_current_scene()` (a reloaded scene inherits tree
  pause state); Quit exits. Resume grabs focus on open.
- Proposed repo home: `cli/godot/sample-pause/`. This
  directory is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, pause InputMap (no autoload) |
| `main.gd` | Pausable moving square + elapsed label |
| `pause_menu.gd` | Toggle, Resume/Restart/Quit |
| `main.tscn` | Main → Mover, Status, PauseMenu (always) |
| `tests/test_sample_pause.py` | Static shape + pause-state simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # square moves; Esc/P pauses and shows menu
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-pause && godot --headless --path /tmp/sample-pause \
  --script res://tests/engine_test.gd   # expect SAMPLE_PAUSE_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python simulation
  only. Needs its own engine run, verbatim stdout/stderr,
  before any claim.
- Scene/project files hand-authored (no editor), trap-free and
  UID-free; editor import may add `.godot/` and `*.uid` files.
- `Input.parse_input_event` timing vs `_unhandled_input` is a
  flagged risk in the engine test; if the press is missed,
  report that — do not silently switch to `Input.action_press`,
  which proves mechanics but not the InputMap binding.
- Restart/Quit are covered statically/simulation only; the
  engine draft asserts pause freeze, Resume button, and Esc
  toggle (Restart would reload the test scene, Quit would exit
  the runner).
