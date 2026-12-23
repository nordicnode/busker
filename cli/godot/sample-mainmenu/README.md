# Busker sample-mainmenu — PROTOTYPE, NOT SHIPPED

Minimal Godot 4 main-menu template: Start / Continue / Settings /
Quit with quit confirmation, over a game-stub scene. Sibling of
`sample-menu/` (staged settings form) and `sample-pause/` (in-game
menu layer); this one is the title-screen pattern. Local draft
only. No publish, no PR. Licence/D1/provider/clearance/owners
gates unchanged.

## Behaviour

- `main_menu.gd` (no autoload, no custom InputMap — built-in
  `ui_accept`/`ui_cancel` and Control focus only): Start grabs
  focus on load; arrow keys + Enter or click. Version label reads
  `application/config/version` from `project.godot`.
- **Start** checks `ResourceLoader.exists(game_scene_path)` first:
  a missing scene returns `ERR_FILE_NOT_FOUND`, shows the path in
  the status line, and stays in the menu instead of crashing on
  scene change. Otherwise emits `start_requested` and changes to
  `game.tscn`.
- **Continue** is enabled only while `user://save.json` exists
  (the file `sample-save/` writes; this template checks existence
  only, never reads/writes the save). `refresh_continue()` re-syncs
  after save create/delete; `continue_game()` with no save returns
  `ERR_UNAVAILABLE` and emits nothing.
- **Settings** opens a small immediate-apply panel (Master volume
  −60..0 dB + mute, seeded from current AudioServer state). The
  staged Apply/Cancel pattern is `sample-menu/`; persistence is
  `sample-settings/`. Nothing here is saved.
- **Quit** opens a confirmation panel with focus on **No**, so
  Enter on a fresh confirm cannot quit. **Escape** closes the open
  panel first and only opens quit confirmation when no panel is
  open. Exactly one panel at a time; menu buttons disable while a
  panel is open.
- `game.gd`/`game.tscn`: stub the menu starts into; Escape returns
  to the menu.
- Intended repo home if adopted: `cli/godot/sample-mainmenu/`
  (proposal only; nothing copied into any repo).

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, main scene = menu, version string |
| `main_menu.gd` / `main_menu.tscn` | Menu logic, panels, focus, signals |
| `game.gd` / `game.tscn` | Game stub, Escape returns to menu |
| `tests/test_sample_mainmenu.py` | Static shape + panel-mirror tests |
| `tests/engine_test.gd` | Headless menu test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # Start/Continue/Settings/Quit; Escape = quit confirm
python3 -m unittest discover -s tests -p 'test_*.py'   # no engine
cp -r . /tmp/sample-mainmenu && godot --headless \
  --path /tmp/sample-mainmenu --script res://tests/engine_test.gd
# expect SAMPLE_MAINMENU_PASS, exit 0
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot binary;
  E1/E2 owed). Local proof is static shape + Python mirror only.
  Engine test needs a HAL run with verbatim stdout/stderr.
- Engine draft never presses Start/Yes for real (scene change /
  quit would end the test); those paths are asserted by scene
  existence and refusal cases only. Focus behaviour under the
  headless driver is unproven.
- Continue loads the same stub as Start; passing "resume" state
  into the game (autoload or scene metadata) is deliberately out
  of scope here.
- Hand-authored scenes/project, trap-free and UID-free; editor
  import may add `.godot/` and `*.uid` (gitignored / expected).
