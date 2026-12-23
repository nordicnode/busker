# Busker sample-save — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating the save system,
separate from the package fixture traps (`secret.gd`, `.env`,
`ignored.gd`, `Player.cs`, hand-authored UIDs, etc. — none present).
Local draft only. No publish, no PR. Licence/D1/provider/clearance/
owners gates unchanged; this does not decide any of them.

## Alignment

- Save schema identical to the package save-system task:
  `{"version": 1, "score": int, "player_position": [x, y]}`
  at `user://save.json`; missing → `ERR_FILE_NOT_FOUND`,
  corrupt/wrong-version → `ERR_INVALID_DATA`.
  One deliberate strictness addition vs the package mock diff:
  NaN/Infinity values are rejected via `is_finite` (schema unchanged).
- InputMap identical to the fixture: `jump` = physical Space
  (`physical_keycode: 32`, deadzone 0.5); movement via built-in
  `ui_left`/`ui_right`; gravity + 32×48 player shape + floor
  (top y=124 = player bottom at rest), same geometry as fixture.
- Intended repo home (per integration mapping): `cli/godot/sample-save/`.
  This directory is the local draft of that; nothing has been copied
  into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, `Game` autoload, jump InputMap |
| `game.gd` | Autoload: `save_game()` / `load_game()` / `delete_save()` |
| `player.gd` | Gravity/jump movement; loads on `_ready`, each jump scores + saves |
| `main.tscn` | Main (Node2D) → Player (CharacterBody2D+shape+visual), Floor (StaticBody2D+shape+visual) |
| `tests/test_sample_save.py` | Static shape/alignment + JSON-contract mirror tests |
| `tests/engine_test.gd` | Headless engine test (save round-trip + jump), **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .            # arrows move, Space jumps (scores + saves)
# restart: player position and score restore from user://save.json
```

Headless engine test, against a copy so `user://` stays disposable:

```sh
cp -r . /tmp/sample-save && godot --headless --path /tmp/sample-save \
  --script res://tests/engine_test.gd   # expect SAMPLE_SAVE_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python JSON mirror only.
  HAL's external Godot 4.7.2 `SAVE_ROUNDTRIP_PASS` covered the PR10
  sample-save, not this draft — this tree needs its own engine run,
  verbatim stdout/stderr, before any claim.
- Scene/project files are hand-authored (no editor), though trap-free
  and UID-free; editor import may add `.godot/` and `*.uid` files
  (gitignored / expected).
- `--script` mode may not instantiate autoloads; `engine_test.gd`
  adds its own node named `Game` to satisfy `player.gd`. If the
  engine still complains, that stderr is a finding, not to be
  silently worked around.
- Score increments on jump purely to make the round-trip visible;
  it is sample behaviour, not a product decision.
