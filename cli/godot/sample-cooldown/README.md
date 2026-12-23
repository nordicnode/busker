# Busker sample-cooldown — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 ability-cooldown
template, trap-free and UID-free. Local draft
only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; decides none.

## How it works

- `cooldown.gd` (`RefCounted`, no autoload):
  **pure logic** — no rendering, no RNG.
  Abilities are data (cooldown seconds, max
  charges): Dash 3 s ×2, Fireball 6 s ×1,
  Heal 12 s ×1, Blink 5 s ×3.
  `validate_abilities()` checks the table.
- `use(id)` spends one charge and starts the
  1.0 s global cooldown (GCD). The GCD blocks
  every **other** ability; the used ability
  itself is governed only by its own charges,
  so charge abilities can chain (Dash, Dash).
  Refusals (unknown id, no charges, GCD)
  return an `Error` and change/emit nothing.
- Charges refill **one at a time, in order**:
  spending a second charge does not restart
  the recharge already running, and overshoot
  from a large `advance(delta)` carries into
  the next charge. `advance` accepts
  0 < delta ≤ 5 s.
- `set_haste(0.0..2.0)` scales all recharge
  and the GCD by `1 + haste` (100% haste =
  half the wall time), including recharges
  already running. Out-of-range/NaN refused.
- Queries for UI: `charges()`, `max_charges()`,
  `remaining()` (seconds to next charge at
  current haste), `remaining_fraction()`
  (0 ready/full, 1 just spent), `is_ready()`,
  `gcd_remaining()`, `gcd_source()`.
- Signals: `ability_used`, `charge_restored`
  (every refill), `ability_ready` (only when
  refilling from empty), `gcd_finished`,
  `haste_changed`.
- **Persistence: none, by design.** Cooldowns
  are moment-to-moment session state; saving
  them across sessions would need a product
  decision (offline recharge policy), so this
  template records the choice instead of
  guessing. `reset()` restores full charges,
  clears the GCD, and zeroes haste.
- Boundary: `sample-skills` is permanent
  unlocks; this is moment-to-moment
  availability. `sample-buffs` (planned) is
  runtime effect state.

## Demo

Open the project and run it. Keys **1–4** use
Dash/Fireball/Heal/Blink, **H** toggles haste
0%/50%, **R** (`reset_cooldowns`, physical R)
resets. Bars show next-charge recharge, pips
show stored charges, the orange bar is the
GCD. No Escape handling.

## Tests

- Python mirror (no Godot needed):
  `python3 -m unittest discover -s tests`
  — exact file set, InputMap, source shape,
  GCD/self-chain, exact refill timing and
  order, fraction, haste (including
  mid-recharge), refusals unchanged,
  overshoot carry, ready-once, reset.
- Engine (needs Godot 4, run against a copy):
  `godot --headless --path <copy> --script res://tests/engine_test.gd`
  — expects `SAMPLE_COOLDOWN_PASS`, exit 0.
  Not run on the authoring VM (no Godot
  binary there); local result is SKIP, never
  fake-PASS. HAL's Godot run is the proof.
