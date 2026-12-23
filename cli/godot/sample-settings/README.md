# Busker sample-settings — PROTOTYPE, NOT SHIPPED

Second minimal Godot 4 template, sibling of `sample-save/`:
persistent settings via `ConfigFile`. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `settings.gd` autoload (`Settings`): `user://settings.cfg` with
  `audio/volume_db` (float, clamped −60..0), `audio/muted` (bool),
  `display/fullscreen` (bool).
- Missing file → defaults (0 dB, unmuted, windowed), `OK`.
  Wrong types / non-finite volume → `ERR_INVALID_DATA`, state unchanged.
- `apply_settings()`: AudioServer bus 0 volume/mute +
  DisplayServer window mode.
- `main.gd`: loads + applies on start; **M** mute, **F** fullscreen,
  **Up/Down** volume ±3 dB; each change applies + saves.
- Intended repo home if adopted: `cli/godot/sample-settings/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, `Settings` autoload |
| `settings.gd` | Autoload: `save_settings()` / `load_settings()` / `apply_settings()` / `delete_settings()` |
| `main.gd` / `main.tscn` | Key handling + hint label |
| `tests/test_sample_settings.py` | Static shape + validation-mirror tests |
| `tests/engine_test.gd` | Headless save/load test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # M / F / Up / Down; restart to see persistence
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-settings && godot --headless \
  --path /tmp/sample-settings --script res://tests/engine_test.gd
# expect SAMPLE_SETTINGS_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- `apply_settings()` window-mode path is not exercised headless;
  engine test covers save/load/validation only.
- Hand-authored scene/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
