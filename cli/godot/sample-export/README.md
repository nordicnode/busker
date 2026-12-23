# Busker sample-export — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 export-preset template: `export_presets.cfg` with
Linux / Windows Desktop / Web presets plus a structure validator.
Local draft only. No publish, no PR. Licence/D1/provider/clearance/
owners gates unchanged. **No export templates are included or
downloaded**, and no export is run by this template.

## Behaviour

- `export_presets.cfg`: three presets, `export_path` under
  `build/` (gitignored): Linux `.x86_64`, Windows `.exe`,
  Web `index.html`. Editor fills platform option defaults on open;
  option blocks here are minimal, not a complete editor dump.
- `export_presets.gd` (`RefCounted`, no autoload):
  `load_presets()` parses via `ConfigFile`;
  `validate_presets()` checks non-empty unique names, known
  platform, platform-matching extension, relative `build/` path
  with no `..`, bool `runnable`. Structure only — a clean
  validation is **not** proof an export would succeed (templates,
  signing, platform SDKs all out of scope).
- `main.gd`/`main.tscn`: lists presets + validation result.
- Intended repo home if adopted: `cli/godot/sample-export/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project |
| `export_presets.cfg` | Linux/Windows/Web presets |
| `export_presets.gd` | Parser + validator |
| `main.gd` / `main.tscn` | Preset listing label |
| `tests/test_sample_export.py` | Static shape + validation-mirror tests |
| `tests/engine_test.gd` | Headless parse/validate test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # lists presets; does not export
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-export && godot --headless \
  --path /tmp/sample-export --script res://tests/engine_test.gd
# expect SAMPLE_EXPORT_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Presets hand-authored from the Godot 4 format, not editor-saved;
  editor may rewrite/normalise `export_presets.cfg` on open and
  will require separately installed export templates to export.
- Hand-authored scene/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
