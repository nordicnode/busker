# Busker sample-particles — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 particle-hit template: pooled one-shot
particle bursts fired where a hit lands. Sibling of
`sample-enemy/` (contact damage), `sample-health/` (damage
component) and `sample-camera/` (trauma shake); this one is
the hit feedback. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `hit_effects.gd`/`hit_effects.tscn`: a `Node2D` owning a
  fixed pool of 8 `CPUParticles2D` emitters created in
  `_ready` (CPU particles, so bursts also advance under
  `--headless`; no GPU process material to author). Each is
  one-shot, explosiveness 1, lifetime 0.6 s, spread 180°,
  gravity 900, velocity 120–280, damping, scale 2–4, with a
  generated soft-dot `ImageTexture` — no binary assets.
- `spawn_burst(world_position, color, amount)` reuses a
  free emitter; when all 8 are busy it **steals the oldest**
  (its in-flight particles vanish) so a burst is never
  allocated mid-game and never silently dropped. Returns
  `OK`, or `ERR_INVALID_PARAMETER` — changing nothing —
  for a non-finite position or an amount outside 1..128.
  Signals `burst_spawned(pos, amount)` /
  `burst_finished(pos)`; `bursts_spawned`, `active_count()`
  and `pool_size()` expose pool state.
- `main.gd`/`main.tscn`: **H** (`hit`, physical 72) hits
  the dummy — 32-particle burst at its centre, white flash,
  25 HP loss from 100; a dead dummy refuses further hits
  (no burst) until **R** resets it. Clicking bursts 18
  particles at the mouse. Status label shows HP/hits and
  burst pool state. HP is a plain int here (the component
  version is `sample-health/`).
- Intended repo home if adopted:
  `cli/godot/sample-particles/` (proposal only; nothing
  copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, hit action |
| `main.gd` / `main.tscn` | Dummy, HP/flash, click bursts |
| `hit_effects.gd` / `hit_effects.tscn` | Pooled burst emitters |
| `tests/test_sample_particles.py` | Static shape + pool mirror tests |
| `tests/engine_test.gd` | Headless pool/burst test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # H to hit the dummy, click to burst
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-particles && godot --headless \
  --path /tmp/sample-particles --script res://tests/engine_test.gd
# expect SAMPLE_PARTICLES_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape +
  Python mirror only. Engine test needs a HAL run with
  verbatim stdout/stderr.
- Engine draft asserts pool size, spawn/refusal accounting,
  steal-oldest exhaustion and that emitters finish after
  their lifetime; whether `CPUParticles2D` advances and
  emits `finished` under the headless dummy renderer is
  exactly what that run must prove — visual look (size,
  spread, fade) is unproven either way.
- One burst shape only: no trails, sub-emitters, collision,
  screen-space bursts or per-hit direction. Out of scope.
- Hand-authored scenes/project, trap-free and UID-free;
  editor import may add `.godot/` and `*.uid`
  (gitignored / expected).
