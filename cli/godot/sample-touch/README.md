# Busker sample-touch — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 touch-controls template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `touch.gd` (`RefCounted`, no autoload): pure logic with
  no `Input` calls. The demo feeds it
  `InputEventScreenTouch`/`InputEventScreenDrag` data
  (index, position, time in seconds) and reads back a
  joystick vector, button states and gestures, so every
  rule is testable headless without a touchscreen.
- Virtual joystick: in `dynamic` mode (default) the first
  touch on the left half claims it and the base lands
  under the finger; in `fixed` mode only a touch within
  135px of the home base (180,468) claims it. A second
  left touch never steals it, and freeing it does not
  retro-claim a touch already down. `vector()` applies a
  radial deadzone (default 0.15, 0.00-0.50 in 0.01 steps)
  with rescaling: deadzone edge is exactly zero, full
  deflection exactly magnitude 1. `knob_position()` is
  clamped to the 90px radius for drawing.
- Buttons as data (jump/dash/pause circles, right side):
  multi-touch — joystick plus two buttons at once works.
  A button is held only while its owning touch stays
  inside its radius; sliding off releases, sliding back
  re-presses, a second finger on a held button is tracked
  only. `button_pressed`/`button_released` fire only on
  real changes.
- Gestures on release, classified from the touch start:
  `tap` (<=24px, <=0.35s), `swipe` (>=80px, dominant-axis
  direction), otherwise `drag`, via
  `gesture(kind, direction, position)`.
- Refusals change and emit nothing: negative/duplicate
  touch index, non-finite position/time
  (`ERR_INVALID_PARAMETER`); move/release of an unknown
  index (`ERR_UNAVAILABLE`). `cancel_all()` drops every
  touch with button releases but no gestures (focus loss).
- Settings (mode, deadzone, opacity 20-100% in 10 steps,
  show/hide) validate like the other templates: refused
  or same-value setters are silent, `changed(setting)`
  only on a real change. Save/load via `ConfigFile`,
  whole-file validated; corrupt refuses untouched,
  missing is `ERR_FILE_NOT_FOUND`. Touches not persisted.
- `main.gd` demo: square moves with the joystick, jump
  button (or Space) hops, controls drawn with `_draw` at
  the opacity setting. `T` show/hide (`toggle_controls`
  InputMap = physical T `84`, deadzone 0.5), `M` mode,
  `D` deadzone, `+/-` opacity, `R` reset; persists to
  `user://touch.cfg`. Project emulates touch from mouse
  (desktop demo works) and does not emulate mouse from
  touch (no double events).
- Proposed repo home: `cli/godot/sample-touch/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, InputMap, touch emulation |
| `touch.gd` | Joystick/buttons/gestures/settings core |
| `main.gd` / `main.tscn` | Demo drawing, event feed |
| `tests/test_sample_touch.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # drag left, buttons right, T/M/D/+/-/R
cp -r . /tmp/sample-touch && godot --headless --path /tmp/sample-touch \
  --script res://tests/engine_test.gd   # expect SAMPLE_TOUCH_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- No real touchscreen here: multi-touch index behaviour,
  palm rejection, and OS gesture interference are wired to
  the documented event shape but unproven on hardware.
  Layout is fixed 1152x648 design space — no safe-area,
  aspect-ratio or DPI scaling story, no button glyphs,
  no haptics, and gestures are tap/swipe/drag only
  (no pinch/rotate/long-press).
