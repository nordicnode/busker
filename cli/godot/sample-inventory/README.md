# Busker sample-inventory — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a slot/stack
inventory, separate from the package fixture traps (`secret.gd`,
`.env`, `ignored.gd`, `Player.cs`, hand-authored UIDs — none
present). Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this
decides none of them.

## How it works

- `inventory.gd` (`RefCounted`, no autoload): 8 slots, per-item
  stack limits (`potion` 99, `key` 1, `coin` 999).
  `add_item(id, amount)` tops up existing stacks, then opens new
  slots, and returns how many were actually added — partial adds
  at capacity are reported, never silently dropped or overflowed.
  `remove_item` is atomic: insufficient stock changes nothing and
  returns `false`. Unknown ids and non-positive amounts are
  refused. `changed` signal fires only on real mutation.
- `main.gd` demo: `1` add potion, `2` add key, `3` add 10 coins,
  `U` use potion, `I` toggles the panel (`inventory` InputMap
  action = physical I `73`, deadzone 0.5). Listing refreshes via
  the `changed` signal.
- Proposed repo home: `cli/godot/sample-inventory/`. This
  directory is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, inventory InputMap (no autoload) |
| `inventory.gd` | Slots, stacking, atomic remove, changed signal |
| `main.gd` | Demo keys + panel listing |
| `main.tscn` | Main → Status, InventoryPanel/Listing |
| `tests/test_sample_inventory.py` | Static shape + inventory simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # 1/2/3 add, U use potion, I toggles panel
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-inventory && godot --headless --path /tmp/sample-inventory \
  --script res://tests/engine_test.gd   # expect SAMPLE_INVENTORY_PASS, exit 0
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
  flagged risk in the engine test; if the press is missed,
  report that — do not silently switch to `Input.action_press`,
  which proves mechanics but not the InputMap binding.
- No save/load, item definitions beyond the stack-limit table,
  drag/drop, or icons — deliberately minimal template scope.
