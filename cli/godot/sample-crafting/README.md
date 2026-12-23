# Busker sample-crafting — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating crafting with
recipes as data, chained intermediate ingredients, and atomic
ingredient consumption, separate from the package fixture traps
(`secret.gd`, `.env`, `ignored.gd`, `Player.cs`, hand-authored
UIDs — none present). Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this
decides none of them.

## How it works

- `crafting.gd` (`RefCounted`, no autoload): items and recipes
  as data. Starting counts: wood 6, stone 4, iron_ore 4, herb 4,
  water 2. Recipes: `plank` (2 wood → 2 plank), `campfire`
  (3 wood + 2 stone), `iron_ingot` (2 iron_ore + 1 wood),
  `sword` (2 iron_ingot + 1 plank), `shield` (3 plank +
  1 iron_ingot), `potion` (2 herb + 1 water). Planks and ingots
  are intermediates, so sword/shield chain through earlier
  crafts. No recipe consumes its own output, so crafting cannot
  loop or duplicate items.
- `craft(recipe, quantity)` is atomic: unknown recipe or
  non-positive quantity → `ERR_INVALID_PARAMETER`, any
  ingredient short → `ERR_UNAVAILABLE`, and a refused craft
  consumes nothing. Quantity scales both ingredient cost and
  yield. `can_craft`, `max_craftable`, and
  `missing_ingredients` report feasibility and shortfalls
  without mutating. `add_item` (gathering/loot) and
  `consume_item` (using a potion) refuse unknown/non-positive
  input, and consume never takes a count negative.
  `crafted`/`changed` signals fire only on real mutation.
- Persistence: `save`/`load` via `ConfigFile` (`items/<id>`).
  Load validates the whole file first — unknown sections/items,
  wrong types, or negative counts → `ERR_INVALID_DATA` with
  live state untouched; missing file → `ERR_FILE_NOT_FOUND`;
  missing item entries default to 0.
- `main.gd` demo: `1`–`6` craft
  plank/campfire/iron_ingot/sword/shield/potion, `Q`/`W`/`E`/
  `T`/`Y` gather 2 wood/stone/iron_ore/herb/water, `U` uses a
  potion, `R` resets (starting counts, save deleted), `C`
  toggles the panel (`crafting` InputMap action = physical C
  `67`, deadzone 0.5). State saves to `user://crafting.cfg`
  after each change and loads on start; refusal status lists
  the exact ingredient shortfall. Listing refreshes via the
  `changed` signal.
- Proposed repo home: `cli/godot/sample-crafting/`. This
  directory is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, crafting InputMap (no autoload) |
| `crafting.gd` | Items, recipes, atomic craft, save/load |
| `main.gd` | Demo keys, panel listing, persistence wiring |
| `main.tscn` | Main → Status, CraftingPanel/Listing |
| `tests/test_sample_crafting.py` | Static shape + crafting simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # 1-6 craft, Q/W/E/T/Y gather, U use, R reset, C panel
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-crafting && godot --headless --path /tmp/sample-crafting \
  --script res://tests/engine_test.gd   # expect SAMPLE_CRAFTING_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python simulation
  only. Needs its own engine run, verbatim stdout/stderr,
  before any claim.
- Scene/project files hand-authored (no editor), trap-free and
  UID-free; editor import may add `.godot/` and `*.uid` files.
- `Input.parse_input_event` timing vs `_unhandled_input` is a
  flagged risk in the engine test; if a press is missed,
  report that — do not silently switch to `Input.action_press`,
  which proves mechanics but not the InputMap binding.
- All recipes known from the start: no unlocks, crafting
  timers, stations, quality rolls, or inventory-slot
  integration (counts are plain integers) — deliberately
  minimal template scope.
