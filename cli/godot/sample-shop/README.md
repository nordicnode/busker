# Busker sample-shop — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a shop with a
catalogue, finite stock, a gold wallet, and owned counts,
separate from the package fixture traps (`secret.gd`, `.env`,
`ignored.gd`, `Player.cs`, hand-authored UIDs — none present).
Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this
decides none of them.

## How it works

- `shop.gd` (`RefCounted`, no autoload): catalogue as data —
  `potion` buy 30 / sell 12 / stock 5, `sword` 150 / 60 / 1,
  `shield` 90 / 36 / 2, `gem` 200 / 80 / 1; starting gold 200
  (negative starting gold clamps to 0). `buy`/`sell` are atomic:
  unknown id or non-positive quantity →
  `ERR_INVALID_PARAMETER`, insufficient stock/gold or selling
  more than owned → `ERR_UNAVAILABLE`, and a refused transaction
  changes no gold, stock, or owned count. Sell price is always
  below buy price, so there is no buy/sell arbitrage loop;
  selling returns the item to shop stock, so stock can grow
  past its starting level. Also `restock`, `grant_gold`,
  `can_afford` (gold only) vs `can_buy` (gold and stock), and
  `bought`/`sold`/`changed` signals that fire only on real
  mutation.
- Persistence: `save`/`load` via `ConfigFile`
  (`wallet/gold`, `stock/<id>`, `owned/<id>`). Load validates
  the whole file first — unknown sections/items, wrong types,
  or negative amounts → `ERR_INVALID_DATA` with live state
  untouched; missing file → `ERR_FILE_NOT_FOUND`; missing
  stock/owned entries default to 0, missing gold is invalid.
- `main.gd` demo: `1`/`2`/`3` buy potion/sword/shield,
  `4`/`5`/`6` sell them back, `G` earn 50 gold, `R` reset
  (fresh shop, save deleted), `B` toggles the panel (`shop`
  InputMap action = physical B `66`, deadzone 0.5). State
  saves to `user://shop.cfg` after each change and loads on
  start; refusal status distinguishes out-of-stock from
  not-enough-gold. Listing refreshes via the `changed` signal.
- Proposed repo home: `cli/godot/sample-shop/`. This directory
  is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, shop InputMap (no autoload) |
| `shop.gd` | Catalogue, atomic buy/sell, restock, save/load |
| `main.gd` | Demo keys, panel listing, persistence wiring |
| `main.tscn` | Main → Status, ShopPanel/Listing |
| `tests/test_sample_shop.py` | Static shape + shop simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # 1/2/3 buy, 4/5/6 sell, G earn, R reset, B panel
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-shop && godot --headless --path /tmp/sample-shop \
  --script res://tests/engine_test.gd   # expect SAMPLE_SHOP_PASS, exit 0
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
- Fixed prices only: no haggling, discounts, shopkeeper
  dialogue, item icons, or inventory-slot integration (owned
  counts are plain integers) — deliberately minimal template
  scope.
