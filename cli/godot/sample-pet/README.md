# Busker sample-pet — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 virtual-pet care
template, trap-free and UID-free. Local draft only.
No publish, no PR. Licence/D1/provider/clearance/
owners gates unchanged; decides none.

## How it works

- `pet.gd` (`RefCounted`, no autoload): **pure
  care logic** — no rendering, no RNG. Adopt a
  cat, dog or rabbit (species as data: need-decay
  multipliers plus a favourite food and toy) with
  `adopt(species, name)` before any care happens;
  the default pet is Mochi the cat.
- Four needs (satiety, happiness, cleanliness,
  energy, each 0-100) decay over game hours via
  `advance(hours)` (at most 24 per call, stepped
  hourly). Sleeping restores energy and halves
  the other decays. Health falls while any need
  is under 20 and recovers while all are over 60;
  under 40 health the pet is sick, at 0 it faints
  and only the vet (`vet()`, 30 gold) revives it.
  Each new day pays a 20-gold allowance.
- Care actions: `feed(food)` (kibble/fish/carrot/
  cake, favourite food delights), `play(toy)`
  (ball/yarn/feather/tunnel, toys are kept, not
  consumed), `groom()`, `stroke()`, and tricks —
  `train()` learns sit, then spin (20 bond XP),
  then jump (50 bond XP) in order;
  `perform_trick()` repeats a known trick. Care
  earns bond XP; levels rise at 0/20/50/100/180
  XP. `buy(item, count)` stocks food and toys.
  Mood (delighted/content/grumpy/miserable, or
  sleepy/sick/fainted) is derived, never stored.
  Refusals (asleep, fainted, full, unowned,
  unknown, unaffordable, out of order) change
  and emit nothing.
- The whole pet persists via `ConfigFile`
  (species, name, needs, health, bond, gold, age,
  sleep/sick/fainted flags, inventory, tricks,
  totals), whole-file validated including flag
  consistency (fainted exactly at 0 health, sick
  under 40 and never at 60+, tricks a prefix of
  sit/spin/jump with bond to match); corrupt
  refuses untouched (`ERR_INVALID_DATA`), missing
  is `ERR_FILE_NOT_FOUND`. `reset()` restores
  Mochi.
- `main.gd` demo: `Space` (`pet_pet` InputMap =
  physical `Space` `32`, deadzone 0.5) strokes,
  `1`-`4` select food, `F` feeds, `P` plays,
  `G` grooms, `T` trains/performs, `B` buys the
  selected food, `S` toggles sleep, `V` vet,
  `R` resets. One real second is one game minute.
  The pet persists to `user://pet.cfg`.
- Proposed repo home: `cli/godot/sample-pet/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `pet_pet` = Space |
| `pet.gd` | Care logic (needs/bond/tricks/vet) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_pet.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-pet
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
```

Expect `SAMPLE_PET_PASS`, exit 0.

## Limits

- One pet, three species, fixed foods/toys/prices;
  no breeding, evolution, ageing stages, death,
  minigames, or visitors.
- Needs are simple linear decays; no weather,
  seasons, illness variety, or personality.
- Stroking has no cooldown, so bond can be
  farmed; the save file is editable. No
  anti-cheat.
- Engine behaviour unproven locally (no Godot on
  the authoring VM); rendered look unasserted
  headless.
