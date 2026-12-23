# Busker sample-access — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 accessibility template, trap-free
and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `access.gd` (`RefCounted`, no autoload): one settings core
  for text scale (0.8x-2.0x in 0.1 steps), high contrast,
  colour-vision mode (`none`/`protan`/`deutan`/`tritan`),
  reduced motion, screen-shake amount (0-100% in 10 steps)
  and subtitles on/off. Every setter validates first: a
  refused change (out of range, off-step, non-finite,
  unknown mode) alters nothing and emits nothing; same-value
  setters are silent no-ops; `changed(setting)` fires only
  on a real change.
- Palettes are data per mode. Danger/success stay
  distinguishable in every mode by moving off the red/green
  axis (yellow/blue, yellow/teal) instead of only
  re-tinting. High contrast overrides the mode palette
  (black/white/yellow/orange/cyan). Unknown palette roles
  return magenta so the mistake is visible.
- `scaled_font_size(base)` rounds base x scale, floor 8.
  `shake_amplitude(base)` is zero under reduced motion,
  otherwise scaled by the shake percent.
  `flash_allowed()` is false under reduced motion.
- Save/load via `ConfigFile`, whole-file validated:
  unknown section/key, wrong type, out-of-range or off-step
  values refuse the load with live state untouched; a
  missing file returns `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: `+`/`-` text scale, `C` high contrast,
  `B` cycles colour-vision mode (`cycle_colorblind` InputMap
  = physical B `66`, deadzone 0.5), `M` reduced motion,
  `S` shake 100/0/50, `T` subtitles, `R` reset. Applies
  palette and scaled fonts live, shows/hides the subtitle
  line, persists to `user://access.cfg`.
- Proposed repo home: `cli/godot/sample-access/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, cycle_colorblind InputMap |
| `access.gd` | Settings, palettes, scaling, save/load |
| `main.gd` / `main.tscn` | Demo keys, live apply |
| `tests/test_sample_access.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # +/- text, C contrast, B colour, M motion, S shake, T subtitles
cp -r . /tmp/sample-access && godot --headless --path /tmp/sample-access \
  --script res://tests/engine_test.gd   # expect SAMPLE_ACCESS_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Palettes are illustrative, not clinically validated;
  no achromatopsia mode, no per-element overrides, no
  remapping (see sample-remap), no text-to-speech or
  screen-reader story, and scaled text can overflow fixed
  layouts — real UI needs containers that reflow.
