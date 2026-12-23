# Busker sample-cutscene (PROTOTYPE — NOT SHIPPED)

Standalone minimal Godot 4 cutscene sequencer. Local draft only;
no publish/PR. Proposed repo home `cli/godot/sample-cutscene/`
only; nothing copied anywhere.

Steps are data, validated whole before anything plays — a bad
list changes nothing:

- `wait` — hold for `seconds`.
- `say` — caption `Speaker: text`; duration is reading time
  (`max(1.2, chars * 0.05)` s) unless `seconds` is given.
- `move` — lerp a named actor `Node2D` to `to` over `seconds`.
- `fade` — lerp a `ColorRect` overlay alpha to `to_alpha`.

`advance(delta)` is the deterministic core (`_process` calls it),
so tests step time manually. Leftover delta carries into the
next step. `skip_step()` applies the current end state instantly
(works while paused, stays paused); `skip_all()` applies every
remaining end state and emits `cutscene_finished(true)` once.
`pause()`/`resume()` freeze/unfreeze; `set_steps` while playing
is `ERR_BUSY`, `play` with no steps `ERR_UNAVAILABLE`, re-play
while playing `ERR_ALREADY_IN_USE`. The game locks player input
while `is_playing()` — the demo's arrows only work when idle.

Demo: **C** plays (Ada talks, Hero walks over, fade dip),
**Space** skips a step, **Escape** skips all.

## Tests

Python (static + sequencer mirror):

    python3 -m unittest discover -s tests -p 'test_*.py'

Engine draft `tests/engine_test.gd` is not run locally (no Godot
on this VM; E1/E2 owed). HAL run against a copy, expect
`SAMPLE_CUTSCENE_PASS` exit 0 with verbatim stdout/stderr.
Flagged: caption/fade visuals and real-frame pacing unproven
headless; linear interpolation only (no easing/camera/timeline
editor); actors are plain `Node2D` (no pathfinding/animation
sync).
