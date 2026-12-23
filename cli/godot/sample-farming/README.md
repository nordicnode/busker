# Busker sample-farming — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 farming template,
trap-free and UID-free. Local draft only. No publish,
no PR. Licence/D1/provider/clearance/owners gates
unchanged; decides none.

## How it works

- `farming.gd` (`RefCounted`, no autoload): **pure
  farming logic** — no rendering, no RNG. A 4x3
  field of 12 plots, each `untilled`, `tilled`,
  `growing`, `mature` or `withered`.
- Four crops as data — wheat (2 days, spring/
  summer/autumn), carrot (3, spring/autumn),
  tomato (5, summer), pumpkin (8, autumn) — each
  with seed price, sell price and yield. Planting
  outside a crop's season is refused. Seasons run
  7 days each from day 1 (spring), cycling through
  summer, autumn and winter (nothing plants in
  winter; plan around it).
- `advance_day(rained)` resolves the day: a
  growing crop grows only if it was watered that
  day or it rained; three dry days wither it. A
  mature crop left more than three days overripens
  and withers. Watering is per plot per day;
  watering twice, or a plot with nothing growing,
  is refused.
- Economy: start with 100 gold and a few seeds.
  `buy_seed(crop, count)` (1-99, gold permitting),
  `harvest(index)` adds yield to produce and
  returns the plot to tilled, `sell_all()` sells
  every produce unit at the crop's sell price
  (returns gold gained, or -1 with nothing to
  sell). `clear(index)` turns a withered plot
  back to tilled.
- Refused actions (bad index/crop/count, wrong
  plot state, out of season, no seeds, cannot
  afford) change and emit nothing.
- The whole farm persists via `ConfigFile` (day,
  gold, seeds, produce, every plot), whole-file
  validated including per-plot consistency
  (a growing crop is never at full growth, a
  mature one always is, empty plots carry no
  crop); corrupt refuses untouched
  (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`. `reset()` restores day 1.
- `main.gd` demo: arrows move the cursor, `T`
  tills, `1`-`4` plant wheat/carrot/tomato/
  pumpkin, `Space` (`water_plot` InputMap =
  physical `Space` `32`, deadzone 0.5) waters,
  `H` harvests, `X` clears, `Enter` ends the day
  (`Shift+Enter` rains), `B` buys a wheat seed,
  `S` sells all produce, `R` resets. The farm
  persists to `user://farming.cfg`.
- Proposed repo home: `cli/godot/sample-farming/`
  only. Nothing copied anywhere.

## Files

| File | Role |
| --- | --- |
| `project.godot` | Godot 4 project, `water_plot` = Space |
| `farming.gd` | Farming logic (plots/crops/days/economy) |
| `main.gd` / `main.tscn` | Playable demo scene |
| `tests/test_sample_farming.py` | Static shape + mirror |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-farming
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a
copy, report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_FARMING_PASS, exit 0
```

## Known limits

- One field, one crop per plot, no regrowing
  crops, fertiliser, sprinklers, tools/energy,
  animals, weather beyond the `rained` flag the
  game feeds in, or market price movement.
- Seasons only gate planting; a crop planted in
  season keeps growing into the next. Winter is
  a dead season by design.
- Save is an editable `ConfigFile`: no anti-cheat.
