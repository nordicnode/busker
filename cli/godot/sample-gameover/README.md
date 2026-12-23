# Busker sample-gameover — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 game-over template: death shows a paused overlay
with final score, persisted best score, and Retry/Quit, over a
game stub that can score and die. Sibling of `sample-health/`
(damage component), `sample-hud/` (health bar) and
`sample-mainmenu/` (title screen); this one is the
death → overlay → retry loop. Local draft only. No publish, no
PR. Licence/D1/provider/clearance/owners gates unchanged.

## Behaviour

- `game.gd`/`game.tscn`: Space (`ui_accept`) scores +10, **H**
  (`hurt`, physical 72) deals 34 damage from 100 HP. Lethal damage
  clamps at 0 and dies once — damage/score after death return 0,
  so the final score cannot be rewritten by late hits.
- `game_over.gd`/`game_over.tscn`: `CanvasLayer` overlay,
  `process_mode = 3` (ALWAYS) so its buttons work while
  `show_game_over(score)` pauses the tree behind the dim layer.
  Retry grabs focus on show.
- **Best score** persists in `user://best_score.cfg`
  (`scores/best`, ConfigFile). Missing file is a fresh best of 0;
  wrong type or negative is `ERR_INVALID_DATA`, best falls back
  to 0 and the file is left untouched. Beating (not tying) the
  best saves it and shows "New best!".
- Refusals change nothing: negative score
  `ERR_INVALID_PARAMETER`; showing twice `ERR_ALREADY_IN_USE`
  (first final score stands); retry before death
  `ERR_UNAVAILABLE`; retry with a missing scene
  `ERR_FILE_NOT_FOUND` and the overlay stays up, tree still
  paused. Successful retry unpauses *before* the scene change,
  or the fresh scene would start frozen. Signals
  `retry_requested`/`quit_requested`.
- Intended repo home if adopted: `cli/godot/sample-gameover/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = game, `hurt` = H |
| `game.gd` / `game.tscn` | Scoring/dying stub, instances overlay |
| `game_over.gd` / `game_over.tscn` | Overlay, best score, Retry/Quit |
| `tests/test_sample_gameover.py` | Static shape + death/best mirror tests |
| `tests/engine_test.gd` | Headless death/retry test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # Space scores, H hurts; die for the overlay
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-gameover && godot --headless \
  --path /tmp/sample-gameover --script res://tests/engine_test.gd
# expect SAMPLE_GAMEOVER_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft never presses Retry (valid path) or Quit for real
  (scene change / quit would end the test); retry is asserted by
  missing-scene refusal and scene existence only. Focus behaviour
  under the headless driver is unproven.
- No main-menu return button (that scene is `sample-mainmenu/`),
  no death animation/sound, no continue-from-save; best score is
  a single int, not a leaderboard. Deliberately out of scope.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
