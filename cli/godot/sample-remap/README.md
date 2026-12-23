# Busker sample-remap — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating input
remapping, separate from the package fixture traps
(`secret.gd`, `.env`, `ignored.gd`, `Player.cs`,
hand-authored UIDs — none present). Local draft only.
No publish, no PR. Licence/D1/provider/clearance/owners
gates unchanged; this decides none of them.

## How it works

- Defaults in `project.godot`: `jump` = physical Space
  (`32`), `move_left` = physical A (`65`), `move_right` =
  physical D (`68`), deadzone 0.5. One physical key per
  action (layout-safe `physical_keycode`).
- `Remap` autoload (`remap.gd`) owns the rules: remap
  replaces the action's live InputMap events and persists
  to `user://remap.cfg` (ConfigFile, section `input`,
  action → physical keycode int). `project.godot` is never
  edited; **Reset defaults** restores the defaults and saves.
- Click **Remap**, press a key. Escape cancels capture (and
  can therefore never be bound through this template). A key
  already bound to another action is **refused**
  (`ERR_ALREADY_EXISTS`, message shown) — never silently
  stolen or swapped. Same key on the same action is a no-op.
- Load is strict: missing file → defaults; unknown action,
  non-int/non-positive code, Escape, or duplicate codes
  (after merging a partial file over defaults) →
  `ERR_INVALID_DATA` with the live InputMap left unchanged.
  Validation completes before anything is applied.
- The square moves/jumps with the live bindings, so a remap
  is visible immediately. Gameplay input is ignored while
  a capture is in progress.
- Proposed repo home: `cli/godot/sample-remap/`. This
  directory is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, Remap autoload, default InputMap |
| `remap.gd` | Remap/conflict/reset/persistence rules |
| `main.gd` | Capture UI + proof square (UI built in code) |
| `main.tscn` | Main → Square, Floor |
| `tests/test_sample_remap.py` | Static shape + remap-rule simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # A/D move, Space jumps; remap from the panel
```

Headless engine test, against a copy (it writes/deletes
`user://remap.cfg` in the copy's user dir and restores
defaults at the end):

```sh
cp -r . /tmp/sample-remap && godot --headless --path /tmp/sample-remap \
  --script res://tests/engine_test.gd   # expect SAMPLE_REMAP_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape + Python
  mirror of the remap rules only. Needs its own engine run,
  verbatim stdout/stderr, before any claim.
- Scene/project files hand-authored (no editor), trap-free
  and UID-free; editor import may add `.godot/` and `*.uid`.
- `--script` autoload handling is a flagged risk in the
  engine test: it uses the `Remap` autoload if present,
  else instantiates `remap.gd` itself and says so.
- Scope limits, deliberate: keyboard physical keys only
  (no joypad/mouse, no multi-bind, no modifier chords);
  conflict = refuse, not swap.
