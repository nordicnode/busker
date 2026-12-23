# Busker sample-gamepad — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 controller-support template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `gamepad.gd` (`RefCounted`, no autoload): pure logic the
  game feeds with `Input.get_connected_joypads()` /
  `get_joy_name()` results and raw axis values, so it is
  testable without hardware. Device registry: first pad
  registered becomes active, last pad to produce input wins
  (`note_input_from`), and unplugging the active pad falls
  back to the lowest remaining id (or none) so prompts never
  point at a disconnected pad. Unknown ids, negative ids and
  empty names are refused, changing nothing.
- Settings, all validated (refusals alter and emit nothing,
  same-value setters are silent, `changed(setting)` only on
  a real change): stick deadzone 0.00-0.50 in 0.01 steps
  (default 0.20), look sensitivity 0.5x-3.0x in 0.1 steps,
  invert-Y, rumble amount 0-100% in 10 steps (0 = off),
  prompt-family override `auto`/`xbox`/`playstation`/
  `nintendo`/`generic`.
- `process_stick(x, y)` is a radial deadzone: inside the
  zone is exactly zero, outside rescales so full deflection
  is still magnitude 1; non-finite input is zero.
  `process_axis` is the single-axis form; `process_look`
  adds sensitivity and invert-Y. `rumble_strength(base)`
  clamps a 0..1 request and scales by the rumble percent.
- Button prompts are text labels per family (Xbox `A`/`B`/
  `X`/`Menu`/`RB`, PlayStation `Cross`/`Circle`/`Square`/
  `Options`/`R1`, Nintendo `B`/`A`/`Y`/`+`/`R`, generic
  Godot JoyButton indices) for `jump`/`confirm`/`cancel`/
  `interact`/`pause`/`dash`; unknown actions return `?`.
  With override `auto`, the family is detected from the
  active pad's device name (Xbox/XInput, DualSense/
  DualShock/PlayStation/Sony, Nintendo/Switch/Pro
  Controller/Joy-Con); anything else is generic, never
  guessed further.
- Save/load via `ConfigFile`, whole-file validated:
  unknown section/key, wrong type or out-of-range values
  refuse the load with live state untouched; a missing file
  returns `ERR_FILE_NOT_FOUND`. Device registry is runtime
  state and is not persisted.
- `main.gd` demo: left stick (or arrows) moves the square
  through the deadzone, `jump` (Space or joypad button 0,
  the bottom face button on every family) rumbles the
  active pad, `P` cycles prompt family (`cycle_prompts`
  InputMap = physical P `80`, deadzone 0.5), `+`/`-`
  deadzone, `S` sensitivity, `I` invert-Y, `V` rumble
  amount, `R` reset. Hot-plug via `joy_connection_changed`;
  persists to `user://gamepad.cfg`.
- Proposed repo home: `cli/godot/sample-gamepad/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, jump/cycle_prompts InputMap |
| `gamepad.gd` | Registry, deadzone, prompts, save/load |
| `main.gd` / `main.tscn` | Demo stick, rumble, hot-plug |
| `tests/test_sample_gamepad.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # stick/arrows move, jump rumbles, P prompts
cp -r . /tmp/sample-gamepad && godot --headless --path /tmp/sample-gamepad \
  --script res://tests/engine_test.gd   # expect SAMPLE_GAMEPAD_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim. No
  real pad was available here either: hot-plug, axis and
  rumble behaviour are wired to Godot's Input API but
  unproven on hardware, and headless runs have no pads.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Prompt labels are text, not glyph icons; family detection
  is name-substring matching and will miss pads with opaque
  names (they fall back to generic indices). No per-pad
  remapping (see sample-remap), no trigger/gyro/touchpad
  story, no split-screen player assignment.
