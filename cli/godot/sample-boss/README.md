# Busker sample-boss — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 boss-fight template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `boss.gd` (`RefCounted`, no autoload): **pure fight
  logic** — no rendering, no RNG. The game owns one
  `Boss`, calls `advance(delta)` from `_process`,
  feeds player hits to `take_damage(amount)`, and
  reacts to signals. The boss never touches the
  player: `attack_telegraphed(name, seconds, damage)`
  opens a fair dodge window, then
  `attack_landed(name, damage)` reports what the game
  should apply.
- States: `idle -> intro -> fighting <-> staggered
  -> defeated`. Invulnerable during the 2 s intro and
  during the 1 s roar on each phase change; hits then
  refuse `ERR_UNAVAILABLE`, changing and emitting
  nothing. Non-positive damage and negative/non-finite
  deltas refuse `ERR_INVALID_PARAMETER`.
- Phases follow HP (1000 max): phase 2 at <= 660,
  phase 3 at <= 330. A phase change interrupts
  everything — current attack cancelled, stagger
  cleared, pattern restarts — and emits
  `phase_changed(phase)` once per crossing, even if
  one hit crosses both thresholds (straight to 3).
- Attacks are data (`slash`/`slam`/`barrage`:
  telegraph / recover / damage) rotated in a fixed
  per-phase pattern, deterministic — same fight every
  run. Every attack is telegraph -> strike ->
  recover; `advance` consumes large deltas event by
  event, so no strike or phase is skipped or merged.
- Hits build a stagger meter while fighting; at 200
  the boss staggers for 3 s, takes double damage,
  and its current attack is cancelled and skipped.
  The meter does not build while staggered.
- At 180 s of fight time (intro excluded) the boss
  enrages once: attacks telegraphed afterwards deal
  3/2 damage (floored) with half telegraph/recover
  time. An attack already telegraphed keeps the
  damage and duration it started with.
- Only records persist via `ConfigFile` (attempts,
  victories, best clear time; `-1` = no clear),
  whole-file validated: victories cannot exceed
  attempts and a best time requires a victory.
  Corrupt refuses untouched (`ERR_INVALID_DATA`),
  missing is `ERR_FILE_NOT_FOUND`. Fight state never
  saves; `reset()` keeps records.
- `main.gd` demo: arrows (plus A/W/S) move, `Space`
  hits for 40 in range (`attack_boss` InputMap =
  physical Space `32`, deadzone 0.5), `D` dodges
  (0.4 s invulnerable), `H` heals (3 charges), `R`
  restarts. Boss HP bar shows phase pips and the
  stagger meter; telegraphs flash with a shrinking
  bar. Records persist to `user://boss.cfg`.
- Proposed repo home: `cli/godot/sample-boss/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, attack_boss InputMap |
| `boss.gd` | Phases/telegraphs/stagger/enrage, records |
| `main.gd` / `main.tscn` | Playable demo |
| `tests/test_sample_boss.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-boss
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_BOSS_PASS, exit 0
```

## Known limits

- One boss, fixed patterns: no adds/minions, weak
  points, armor, status effects, or attack tracking/
  aiming — landed damage is the game's to apply or
  dodge, with no hitbox geometry here.
- No player model: HP, dodge and healing live in the
  demo only, not in `boss.gd`.
- Deterministic rotation can feel predictable over
  many attempts; shuffling the pattern is left to
  the game (seed it outside, keep the logic pure).
- Records are an editable `ConfigFile`: no anti-cheat.
