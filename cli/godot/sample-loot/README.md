# Busker sample-loot — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 weighted-loot
template, trap-free and UID-free. Local draft
only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; decides none.

## How it works

- `loot.gd` (`RefCounted`, no autoload):
  **pure logic** — no rendering. Rarity tiers
  common/uncommon/rare/epic/legendary;
  12 entries as data (id, title, tier, weight,
  count range, unique flag), total weight
  190. `validate_entries()` checks a table
  whole: unique ids, known tiers, weights
  > 0, sane count ranges, at least one
  legendary. `set_table()` refuses an invalid
  table whole, leaving the current one live.
- Randomness is an own 32-bit LCG
  (`state = state * 1664525 + 1013904223`,
  masked to 32 bits — same family as
  `sample-procgen`/`sample-fishing`; never
  engine RNG). A seed reproduces an exact
  sequence. Every roll draws **twice** (item
  by weight, then count in range), even for
  fixed counts, so sequences stay stable if
  ranges change. Potions drop 1–3, gear ×1.
- **Pity**: a legendary is guaranteed by
  roll 50 since the last legendary
  (`PITY_LIMIT`); the counter resets on any
  legendary, forced or natural. If pity is
  due but every legendary is owned under
  duplicate protection, the roll is normal
  and pity stays due for the next roll.
- **Duplicate protection** (on by default):
  owned unique items leave the pool;
  consumables always drop. Rolling a unique
  marks it owned; `mark_owned()` registers
  uniques obtained elsewhere. Toggle with
  `set_duplicate_protection()`.
- `roll()` returns a Dictionary (`ok`,
  `error`, `item_id`, `title`, `tier`,
  `count`, `pity_triggered`, `roll_number`,
  `pity_counter`). An empty pool (every
  unique owned, protection on) is refused
  with `ERR_UNAVAILABLE` and advances
  nothing — not even the RNG.
  `roll_many(1..20)` stops early on refusal.
- Persistence: pity counter, total rolls,
  RNG state, owned uniques, and the
  protection toggle via ConfigFile
  `user://loot.cfg`, whole-file validated —
  wrong keys/types/ranges/unknown owned ids
  refused with state unchanged; a missing
  file is `ERR_FILE_NOT_FOUND`. The table
  itself is code, not save data.
- Boundary: `sample-pickup` is world
  collection, `sample-shop` is commerce,
  `sample-inventory` is storage; this is
  drop generation.

## Demo

Open the project and run it (seed 42).
**Space** (`roll_loot`, physical Space)
rolls, **D** toggles duplicate protection,
**R** resets with seed 42. Recent drops are
listed with tier colours; the gold bar is
pity progress. Auto-saves after each roll.
No Escape handling.

## Tests

- Python mirror (no Godot needed):
  `python3 -m unittest discover -s tests`
  — exact file set, InputMap, source shape +
  LCG constants, seeded sequence exact
  (seed 42, protection off), reproducibility,
  1000-roll distribution exact counts
  (536/308/98/31/27, 16 pity triggers),
  pity trigger/reset/blocked, duplicate
  protection, invalid tables refused whole,
  empty-pool refusal, `roll_many`,
  persistence validation, reset.
- Engine (needs Godot 4, run against a copy):
  `godot --headless --path <copy> --script res://tests/engine_test.gd`
  — expects `SAMPLE_LOOT_PASS`, exit 0.
  Not run on the authoring VM (no Godot
  binary there); local result is SKIP, never
  fake-PASS. HAL's Godot run is the proof.
