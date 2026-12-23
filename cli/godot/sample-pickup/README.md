# Busker sample-pickup — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 pickup/collectible template: walk into coins
and a gem to score, a heart heals — but only once you are
hurt; at full health it stays in the world. Collected ids
persist across restarts. Sibling of `sample-inventory/`
(stacks/slots), `sample-health/` (damage component) and
`sample-checkpoint/` (touch → respawn); this one is the
touch → collect → persist loop. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `pickup.gd`/`pickup.tscn`: `Area2D` with exported
  `pickup_id`, `kind` (`coin`/`gem`/`heart`) and `amount`.
  A body in group `player` entering emits `touched`; the
  pickup bobs, colours itself by kind, and hides once
  collected. It decides nothing itself.
- `main.gd`/`main.tscn`: Main owns score, health and the
  collected set. Arrows move, **Space** (`jump`, physical 32)
  jumps, **H** (`hurt`, physical 72) deals 34 damage from
  100 HP, **R** (`reset`, physical 82) resets. Four pickups
  on a flat floor (top y=560): `coin1`/`coin2` +10 score,
  `gem1` +50 (raised — jump for it), `heart1` heals 25.
- **Heart rule**: collecting a heart at full health is
  refused (`ERR_UNAVAILABLE`) and it is *not* consumed. Main
  retries overlaps every physics frame, so standing on it
  and taking damage collects it as soon as there is room —
  no leave/re-enter needed. Heal clamps at max.
- **Persistence**: collected ids save to
  `user://pickups.cfg` (`pickups/collected`, ConfigFile).
  On restart they stay collected and score is re-derived
  from them; health is not persisted (a saved heart does
  not heal on restart). Missing file = fresh start; wrong
  type, unknown id or a duplicate falls back to nothing
  collected and the file is left untouched. **R** clears
  the set, zeroes score, restores health and deletes the
  save. Lethal damage respawns at the start, full health,
  score/pickups kept.
- Refusals change nothing: unknown id
  `ERR_INVALID_PARAMETER`; already collected
  `ERR_ALREADY_IN_USE`; heart at full health
  `ERR_UNAVAILABLE`; unknown kind or non-positive amount
  `ERR_INVALID_DATA`. Signals
  `pickup_collected(id, kind, amount)` / `all_collected`
  (once, when the last one goes).
- Intended repo home if adopted: `cli/godot/sample-pickup/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = main, jump/hurt/reset |
| `main.gd` / `main.tscn` | Player, floor, score/health/collected owner |
| `pickup.gd` / `pickup.tscn` | Collectible area, bob, touch signal |
| `tests/test_sample_pickup.py` | Static shape + collect mirror tests |
| `tests/engine_test.gd` | Headless touch/heart/persist test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # run right for the coins, jump for the gem
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-pickup && godot --headless \
  --path /tmp/sample-pickup --script res://tests/engine_test.gd
# expect SAMPLE_PICKUP_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft collects coin1/heart1 by teleporting the
  player into their areas and awaiting physics frames —
  `body_entered`/`overlaps_body` timing under headless
  physics is unproven; the gem's jump reach is asserted
  nowhere (collected via API in the draft).
- No magnet attraction, respawn timers, pickup sound/particles
  (see `sample-particles/`), or per-kind inventory — kinds
  are score/heal only. Out of scope.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
