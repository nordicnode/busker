# Busker sample-tutorial — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 tutorial/onboarding template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `tutorial.gd` (`RefCounted`, no autoload): five steps as
  data (move, jump, collect, dash, reach the goal), each
  waiting for one named game event. The game reports what
  the player actually did via `notify("moved")` etc.; the
  tutorial never polls input, so steps complete on real
  actions, not on pressing the prompted key in a menu.
- Only the current step's trigger advances. Other events
  return `ERR_UNAVAILABLE`, are counted, and the third one
  surfaces the step's hint — struggling players get help
  without a timer alone deciding. Empty events return
  `ERR_INVALID_PARAMETER`; events before start or after
  finishing refuse unchanged.
- Hints also appear after `hint_after` seconds on a step
  (`advance_time(delta)` from `_process`) or immediately
  via `request_hint()`. Hint/wrong-event/elapsed state
  resets on every step change; `hint_shown` fires once.
- `skip_step()` skips one step (skipping the last completes
  the tutorial, with `skipped_steps` recording how);
  `skip_all()` works from the first-run prompt or mid-run
  and lands in `skipped`. `should_show()` is the first-run
  gate: true until completed or skipped, then never nag.
  `restart()` reruns from step one; `reset()` returns to
  the never-seen state. Signals: `step_started`,
  `step_completed`, `step_skipped`, `hint_shown`,
  `tutorial_completed`, `tutorial_skipped`, plus
  `state_changed` for UI refresh/persistence.
- Save/load via `ConfigFile`, whole-file validated
  including status/index/count consistency (an `active`
  save's completed+skipped must equal its index, a
  `completed` save must account for every step, ...).
  Corrupt files refuse with live state untouched; a missing
  file returns `ERR_FILE_NOT_FOUND`. Elapsed/hint/wrong
  state is session-only and never persisted.
- `main.gd` demo: arrows walk (`moved` after 120px),
  Space jumps, E collects the coin, Shift dashes, walking
  to the goal finishes. `H` shows the hint (`show_hint`
  InputMap = physical H `72`, deadzone 0.5), `K` skips the
  step, Esc skips all, `R` restarts. Progress persists to
  `user://tutorial.cfg`, so a finished/skipped tutorial
  stays done across runs until `R`.
- Proposed repo home: `cli/godot/sample-tutorial/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, show_hint InputMap |
| `tutorial.gd` | Steps, events, hints, skip, save/load |
| `main.gd` / `main.tscn` | Demo actions, prompt UI |
| `tests/test_sample_tutorial.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # arrows, Space, E, Shift, H hint, K/Esc skip, R
cp -r . /tmp/sample-tutorial && godot --headless --path /tmp/sample-tutorial \
  --script res://tests/engine_test.gd   # expect SAMPLE_TUTORIAL_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Fixed linear step list: no branching, optional steps,
  per-step retry/fail states, highlight/arrow pointing at
  UI, input-gating (the demo lets you dash before its step;
  the event is just counted wrong), analytics, or
  localisation of step text (see sample-i18n). Wrong-event
  counting treats every non-trigger event alike, so a game
  should only notify tutorial-relevant events.
