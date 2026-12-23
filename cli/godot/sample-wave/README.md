# Busker sample-wave — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 wave-spawner
template, trap-free and UID-free. Local draft
only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; decides none.

## How it works

- `wave.gd` (`RefCounted`, no autoload):
  **pure logic** — no rendering, no RNG, no
  enemy scenes. Waves are data: point budget,
  allowed enemy types, spawn interval,
  spawn-point count, intermission seconds.
  Enemy costs: Grunt 10, Runner 15,
  Spitter 25, Brute 40. Five waves, budgets
  60/120/200/320/500.
- **Composition is deterministic**: cycle the
  allowed types in listed order, buying one
  of each while the budget affords it, until
  a full cycle buys nothing. Spawn order is
  purchase order; spawn points round-robin.
  The shipped budgets spend exactly:
  6/10/12/15/23 spawns. `composition(n)`,
  `composition_order(n)`, and
  `composition_cost(n)` preview any wave.
  `validate_waves()` checks the data whole.
- `start()` begins wave 1 and requests the
  first spawn immediately; later spawns every
  `interval` via `advance(delta)`
  (0 < delta ≤ 30 s, phases chain inside one
  call). Spawns are records:
  `spawn_requested(enemy_id, point, wave)`
  tells the game to create the enemy.
- The game reports deaths with
  `notify_death()`; enemies it creates itself
  (summons) register with `notify_spawned()`
  and must also die. A wave clears **only**
  when the queue is empty **and** alive is 0,
  then intermission runs and the next wave
  auto-starts. After wave 5, `all_cleared`
  fires exactly once.
- `call_early()` during intermission starts
  the next wave now and scores
  `ceil(seconds_left) × 10` bonus. That bonus
  is the whole score; kill scoring is the
  game's business.
- Refusals (start while running, early-call
  outside intermission, death at zero alive,
  bad delta) return an `Error` and
  change/emit nothing.
- Persistence: best wave reached and best
  bonus score (recorded at all-clear) via
  ConfigFile `user://wave.cfg`, whole-file
  validated — wrong keys/types/ranges are
  refused with state unchanged; a missing
  file is `ERR_FILE_NOT_FOUND`. `reset()`
  returns to idle keeping records;
  `reset_records()` clears them.
- Boundary: `sample-enemy` is per-enemy AI,
  `sample-boss` is one encounter; this is
  encounter pacing.

## Demo

Open the project and run it. **Space**
(`start_wave`, physical Space) starts or
calls the next wave early, **K** kills one
alive enemy, **R** resets run and records.
Red blocks are alive, grey blocks queued;
recent spawn requests are listed. No Escape
handling.

## Tests

- Python mirror (no Godot needed):
  `python3 -m unittest discover -s tests`
  — exact file set, InputMap, source shape,
  exact composition/order, spawn schedule and
  points, clear rule, early-call bonus,
  intermission auto-start, summon blocking,
  full run all-clear-once, refusals unchanged,
  persistence validation, reset.
- Engine (needs Godot 4, run against a copy):
  `godot --headless --path <copy> --script res://tests/engine_test.gd`
  — expects `SAMPLE_WAVE_PASS`, exit 0.
  Not run on the authoring VM (no Godot
  binary there); local result is SKIP, never
  fake-PASS. HAL's Godot run is the proof.
