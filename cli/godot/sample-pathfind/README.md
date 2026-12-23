# Busker sample-pathfind — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 grid A* pathfinding template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; decides
none.

## How it works

- `pathfind.gd` (`RefCounted`, no autoload, one per grid):
  `setup(w, h)` (1..64 each, refusals leave the grid
  untouched), per-cell terrain cost 1..99 via `set_cost`,
  `set_blocked` for walls. Step cost is the destination
  cell's cost ×10 orthogonal, ×14 diagonal — integer octile
  scaling, so path costs are exact ints.
- `find_path(start, goal)` returns
  `{ok, path, cost, reason}`. Refusals have empty path,
  cost -1, and reason `out_of_bounds`, `blocked_endpoint`,
  or `unreachable`; `start == goal` is ok, cost 0.
- Deterministic: neighbours expand E, S, W, N (then SE, SW,
  NW, NE); open-list tie-break is lowest f, then lowest h,
  then earliest insertion. Same grid and endpoints always
  give the same path.
- Diagonals are off unless `set_diagonal(true)`; a diagonal
  step is refused when either orthogonal neighbour is
  blocked (no corner cutting). Dynamic block/unblock just
  re-runs `find_path` — no cached state to invalidate.
- No persistence: the grid is caller-owned data.
- `main.gd` demo: 12×8 ASCII map, wall with one gap,
  cost-5 mud on the direct route (detour costs 130 vs 230
  straight). `P` repath (`pathfind` InputMap = physical P
  `80`, deadzone 0.5), `B` toggle gap blocked (sealed wall
  → unreachable), `D` toggle diagonals, `R` reset.
- Proposed repo home: `cli/godot/sample-pathfind/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, pathfind InputMap |
| `pathfind.gd` | Weighted grid, A*, refusals |
| `main.gd` / `main.tscn` | Demo keys, ASCII map |
| `tests/test_sample_pathfind.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # P repath, B gap, D diagonals, R reset
cp -r . /tmp/sample-pathfind && godot --headless --path /tmp/sample-pathfind \
  --script res://tests/engine_test.gd   # expect SAMPLE_PATHFIND_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Linear open-list scan: fine at ≤64×64, not a heap. No
  path smoothing, flow fields, navmeshes, or multi-agent
  avoidance — deliberately minimal. Costs are
  destination-cell only; one-way edges are not modelled.
