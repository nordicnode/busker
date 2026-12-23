# Busker sample-fishing — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 fishing template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `fishing.gd` (`RefCounted`, no autoload): **pure
  fishing logic** — no rendering. Its own 32-bit LCG
  (never engine RNG), so the same seed and inputs
  produce the same fish everywhere; `reseed()` while
  idle for reproducible spots.
- Flow: `cast(power)` (0..1 → 10–50 m; shallow
  <20 m, mid <35 m, deep beyond) → `waiting` → `bite`
  with a 0.9 s hook window → `hook()` (within
  0.25 s is "perfect" and starts at lower tension)
  → `reeling` via `advance(delta, reeling)`, which
  subdivides into ≤1/60 s steps. Missing the window
  counts a miss; `reel_in()` abandons a cast.
- The reeling game: the fish struggles for 1.2 s of
  every 3 s cycle. Reeling gains line fast while it
  is calm and slowly while it struggles, but tension
  climbs either way (faster against stronger fish
  and while struggling); easing off sheds tension
  but lets it run. Tension at 100 snaps the line;
  letting it run 15 m past the cast spools you out;
  bringing it within 2 m lands it. Reel calm,
  release struggling.
- Six species as data (minnow, perch, trout, bass,
  catfish, rare golden koi) with weight ranges,
  strength and value; depth zone sets the odds, bait
  bends them — worm (minnow/perch/catfish), lure
  (bass/trout/perch, bites 20% sooner), fly (trout,
  bites 10% sooner) via `set_bait()` / `cycle_bait()`
  while idle. Roll order at cast is contractual:
  species, weight, bite delay (2–6 s × bait factor).
- Refused inputs (power outside 0..1, cast/hook in
  the wrong state, unknown bait, bad seed/delta)
  change and emit nothing.
- Only records persist via `ConfigFile` (caught
  count, total weight, biggest species/weight, total
  value), whole-file validated including consistency
  (biggest never exceeds total; no catch means no
  weight); corrupt refuses untouched
  (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` clears session
  counters and keeps records.
- `main.gd` demo: `Space` (`cast_hook` InputMap =
  physical `Space` `32`, deadzone 0.5) casts at the
  swinging power meter, hooks inside the bite
  window, then hold to reel / release while the fish
  shadow flashes red; `B` cycles bait, `R` resets.
  Records persist to `user://fishing.cfg`.
- Proposed repo home: `cli/godot/sample-fishing/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `cast_hook` = Space |
| `fishing.gd` | Fishing logic (cast/bite/reel/records) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_fishing.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-fishing
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_FISHING_PASS, exit 0
```

## Known limits

- One rod, one fish at a time; struggle rhythm is a
  fixed 3 s cycle for every species (strength only
  scales tension), no stamina, jumps, snags, weather,
  time-of-day, or tackle upgrades.
- Species odds are zone/bait tables only; weight is
  uniform in range. Bite delay does not depend on
  zone. Records are an editable `ConfigFile`: no
  anti-cheat.
- `advance` subdivides but applies the reeling input
  constantly across the step; use per-frame deltas
  for feel.
