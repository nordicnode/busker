# Busker sample-rhythm — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 rhythm-game
template, trap-free and UID-free. Local draft
only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; decides none.

## How it works

- `rhythm.gd` (`RefCounted`, no autoload):
  **pure logic** — no rendering, no RNG, no
  audio. Three charts as data: pattern strings
  over four lanes (`0`-`3` taps, `x` chord
  lanes 0+3, `y` chord lanes 1+2, `-` rest),
  one step per `step_beats`, plus one hold
  note per chart. `validate_charts()` checks
  pattern alphabet, length, duplicate
  same-lane notes, and no same-lane note
  inside a hold.
  - `first_steps` — 100 BPM, eighth steps,
    29 notes incl. a 2-beat hold.
  - `neon_run` — 132 BPM, sixteenth steps,
    36 notes incl. a 2-beat hold.
  - `final_encore` — 150 BPM, sixteenth
    steps with chords, 50 notes incl. a
    3-beat hold.
- `start(chart)` runs a 1.5 s countdown, then
  the song clock (4-beat lead-in before the
  first note). The game feeds `advance(delta)`
  (subdivided to 0.01 s steps, max 5 s/call),
  `press(lane)`, and `release(lane)`, and
  draws from `notes()`.
- Judgement windows: perfect ≤ 45 ms,
  great ≤ 90 ms, good ≤ 140 ms; later than
  that the note misses. A press with no note
  in window is a stray. Hold heads judge like
  taps; releasing more than 140 ms before the
  tail breaks the hold, holding to the tail
  (or releasing inside the last 140 ms)
  completes it for a bonus.
- Score 300/200/100 per judgement, 150 per
  completed hold, times a combo multiplier
  x1-x4 (one step per 10 combo). Miss, stray,
  and hold-break reset combo. Health starts
  at 100: miss -10, hold-break -6, stray -2,
  perfect +2, great +1; at 0 the song fails.
- Accuracy is weighted (perfect 1, great 0.8,
  good 0.5, hold complete 1) over notes plus
  holds; grades S/A/B/C/D/F at
  95/90/80/65/50%. Full combo = finished with
  no miss, hold-break, or stray.
- `pause()`/`resume()` freeze countdown or
  song; `quit_song()` abandons without a
  record; `restart()` replays the chart.
  Calibration offset -100..100 ms shifts
  press judgement (set only outside a song).
  Refused calls (unknown chart, bad lane,
  bad delta, wrong state) change and emit
  nothing.
- Per-chart records (best score, best
  accuracy/grade, plays, full combos) plus
  calibration persist via `ConfigFile`,
  whole-file validated including grade/
  accuracy consistency, full-combo implying
  100% best accuracy, and score bounds;
  corrupt refuses untouched
  (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` clears
  records and calibration.
- `main.gd` demo: `D`/`F`/`J`/`K` hit lanes
  (hold for holds), `Space` (`start_pause`
  InputMap = physical `Space` `32`, deadzone
  0.5) starts/pauses/resumes, `1`-`3` select
  chart, `[`/`]` calibration -/+ 5 ms, `R`
  resets records. Notes fall to the hit line
  on the chart clock; persists to
  `user://rhythm.cfg`.
- Proposed repo home:
  `cli/godot/sample-rhythm/` only. Nothing
  copied anywhere.

## Files

- `project.godot` — Godot 4 project, no
  autoload, `start_pause` action.
- `rhythm.gd` — chart/judgement logic.
- `main.gd` / `main.tscn` — demo scene.
- `tests/test_sample_rhythm.py` — Python
  mirror tests (static; no Godot needed).
- `tests/engine_test.gd` — headless engine
  test draft, **not run locally** (no Godot
  on the authoring VM; E1/E2 owed). Expect
  `SAMPLE_RHYTHM_PASS`, exit 0, run against
  a copy with verbatim stdout/stderr.

## Honest limits

No audio or beat sync to a real track (the
chart clock is the only clock, so input/audio
latency is the game's problem beyond the
calibration offset), three fixed charts with
no editor/importer, tap/chord/hold notes only
(no slides, mines, or variable scroll speed),
one player, save is editable (no anti-cheat).
