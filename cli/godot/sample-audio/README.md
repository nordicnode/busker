# Busker sample-audio — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 template, sibling of `sample-save/` /
`sample-settings/`: Music + SFX audio buses. Local draft only.
No publish, no PR. Licence/D1/provider/clearance/owners gates
unchanged.

## Behaviour

- `audio.gd` autoload (`Audio`): creates `Music` and `SFX` buses
  at runtime, both sending to `Master` — no binary bus-layout
  resource needed. `ensure_buses()` is idempotent.
- `set_bus_volume_db(name, db)` clamps −60..0; unknown bus or
  non-finite dB → `ERR_INVALID_PARAMETER`, nothing changed.
  `set_bus_muted` / `is_bus_muted` / `get_bus_volume_db` likewise
  guard unknown names. `Master` is index 0.
- `make_tone(hz, seconds)` generates a 16-bit mono sine
  `AudioStreamWAV` in code — no binary audio assets.
- `main.gd` / `main.tscn`: two `AudioStreamPlayer`s routed to
  Music/SFX (routing re-asserted in `_ready` after buses exist).
  **1** Music tone, **2** SFX tone, **Q/A** Music volume ±3 dB,
  **W/S** SFX volume ±3 dB, **M/N** mute Music/SFX. Status label
  shows per-bus dB/mute.
- Intended repo home if adopted: `cli/godot/sample-audio/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, `Audio` autoload |
| `audio.gd` | Autoload: buses, volume/mute API, tone generator |
| `main.gd` / `main.tscn` | Routed players + key handling |
| `tests/test_sample_audio.py` | Static shape + bus-logic mirror tests |
| `tests/engine_test.gd` | Headless bus test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # 1/2 tones, Q/A/W/S volume, M/N mute
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-audio && godot --headless \
  --path /tmp/sample-audio --script res://tests/engine_test.gd
# expect SAMPLE_AUDIO_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Headless dummy audio driver maintains bus layout but audibility,
  latency, and device behaviour are untested anywhere.
- Bus volumes are not persisted (that is `sample-settings/`
  territory; combining them is a separate decision).
- Hand-authored scene/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
