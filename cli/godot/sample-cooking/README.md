# Busker sample-cooking — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 cooking template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `cooking.gd` (`RefCounted`, no autoload): **pure
  cooking logic** — no rendering, no RNG. Six
  recipes as data (bread, salad, omelette, grilled
  fish, stew, pie), each with cook seconds, sell
  value, satiety and ingredients; ten pantry
  ingredients with buy prices; two burners.
- `start_cooking(recipe)` returns the burner index
  or -1 when refused (unknown recipe, missing
  ingredients, both burners busy). Ingredients are
  consumed atomically; refusals change and emit
  nothing.
- `advance(delta)` moves every burner through
  `cooking` → `ready` → `burnt`, firing
  `dish_ready` / `dish_burnt` once each in
  chronological order even for one large step.
  A dish is ready after its cook time; collecting
  within the 3 s perfect window makes a perfect
  dish (double sell value, 1.5x satiety),
  collecting before ready + 15 s makes a normal
  dish, and a dish left past that burns into
  `burnt_food` (worth 1). `cancel(burner)`
  discards a cooking dish and loses its
  ingredients; ready/burnt dishes must be
  collected.
- Economy: start with 100 gold, satiety 50/100 and
  a stocked pantry that can cook every recipe
  once. `buy_ingredient(name, count)` (1-99, gold
  permitting), `eat(key)` restores satiety
  (refused when full), `sell_dish(key)` /
  `sell_all()` sell dishes (perfect counts
  double). Every dish sells for more than its
  ingredients cost.
- The whole kitchen persists via `ConfigFile`
  (gold, satiety, pantry, dishes, both burners,
  totals), whole-file validated including burner
  consistency (cooking below its cook time, ready
  between cook and burn times, burnt exactly at
  the burn time, empty burners carry nothing);
  corrupt refuses untouched (`ERR_INVALID_DATA`),
  missing is `ERR_FILE_NOT_FOUND`. `reset()`
  restores the starting kitchen.
- `main.gd` demo: `1`-`6` cook bread/salad/
  omelette/grilled fish/stew/pie on a free burner,
  `Space` (`collect_dish` InputMap = physical
  `Space` `32`, deadzone 0.5) collects the first
  ready dish, `Q`/`W` collect burner 1/2, `E` eats
  the best dish, `S` sells all dishes, `B` buys
  flour, `R` resets. Burners show progress bars
  (green = ready, black = burnt). The kitchen
  persists to `user://cooking.cfg`.
- Proposed repo home: `cli/godot/sample-cooking/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `collect_dish` = Space |
| `cooking.gd` | Cooking logic (recipes/burners/economy) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_cooking.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-cooking
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
```

Expect `SAMPLE_COOKING_PASS`, exit 0.

## Limits

- Fixed recipes/prices and two burners; no recipe
  discovery, skill levels, dish spoilage in
  storage, hunger decay, or customer orders.
- Timing quality is collect-time only; no stirring
  or heat control while cooking.
- Save file is editable; no anti-cheat.
- Engine behaviour unproven locally (no Godot on
  the authoring VM); rendered look unasserted
  headless.
