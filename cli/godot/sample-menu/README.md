# Busker sample-menu — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 settings-menu template: staged edits with
Apply/Cancel/Reset over a persistent settings store. Sibling of
`sample-settings/` (immediate-apply keys) and `sample-pause/`
(menu layer); this one is the form pattern. Local draft only.
No publish, no PR. Licence/D1/provider/clearance/owners gates
unchanged.

## Behaviour

- `settings.gd` store (owned by `main.gd`, no autoload):
  `user://menu_settings.cfg` with `audio/volume_db` (float,
  clamped −60..0), `audio/muted` (bool), `display/fullscreen`
  (bool). Missing file → defaults, `OK`. Wrong types / non-finite
  volume → `ERR_INVALID_DATA`, state unchanged.
- `settings_menu.gd` CanvasLayer: volume `HSlider` (−60..0 dB,
  1 dB steps), Mute/Fullscreen `CheckBox`es, Apply/Cancel/Reset.
  Controls hold **staged** values only — nothing commits, saves,
  or touches AudioServer/window mode before Apply.
- **Apply** commits + saves + applies, then closes; a save error
  keeps the menu open with the error in the status line.
  **Cancel** or **Escape** (`ui_cancel`, or Escape by keycode /
  physical keycode — built-in `ui_cancel` binds keycode only, so
  synthetic physical-only presses would otherwise miss) discards
  and resyncs controls from committed values. **Reset** only stages defaults;
  it still needs Apply. Apply is disabled while not dirty.
- `main.gd`: loads + applies committed settings on start; **O**
  (`open_settings`, physical 79) or the Settings button opens the
  menu; status line mirrors committed values only.
- Intended repo home if adopted: `cli/godot/sample-menu/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, `open_settings` = physical O |
| `settings.gd` | Committed store: save/load/apply/delete/reset |
| `settings_menu.gd` | Staged-edit menu: open/apply/cancel/reset/dirty |
| `main.gd` / `main.tscn` | Store owner, open key/button, menu scene |
| `tests/test_sample_menu.py` | Static shape + staging-mirror tests |
| `tests/engine_test.gd` | Headless menu test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # O opens; stage edits, Apply/Cancel/Reset
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-menu && godot --headless \
  --path /tmp/sample-menu --script res://tests/engine_test.gd
# expect SAMPLE_MENU_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft never stages fullscreen true, so the window-mode
  apply path is exercised windowed-only headless; fullscreen
  apply itself is unproven in-engine.
- Hand-authored scene/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
