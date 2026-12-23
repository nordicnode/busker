# Busker sample-transition — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a fade scene
transition, separate from the package fixture traps
(`secret.gd`, `.env`, `ignored.gd`, `Player.cs`, hand-authored
UIDs, etc. — none present). Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged; this does
not decide any of them.

## Design

- `Transition` autoload (`transition.gd`, CanvasLayer 128):
  full-rect black `ColorRect`, manual `_process` alpha state
  machine `idle -> fading_out -> switching -> fading_in ->
  idle`, 0.25 s each way, alpha clamped 0..1. No Tween, so
  timing is deterministic and headless-testable.
- `change_scene(path)` returns `OK` when started,
  `ERR_BUSY` if a transition is already running (re-entry
  refused, never queued), `ERR_FILE_NOT_FOUND` for a missing
  scene (state stays idle). Input is blocked
  (`MOUSE_FILTER_STOP`) only while busy.
- The swap uses `change_scene_to_file` at full black, then
  waits two frames for the deferred scene change before
  fading in. On swap error it still fades back to the old
  scene and records `last_error`. `transition_finished`
  fires once, back at alpha 0.
- Two demo scenes share `scene.gd`: Enter (built-in
  `ui_accept`, no custom InputMap) fades A -> B -> A. Each
  `.tscn` sets its own exported `next_scene`.
- Proposed repo home: `cli/godot/sample-transition/`. This
  directory is the local draft of that; nothing has been
  copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, `Transition` autoload, main = Scene A |
| `transition.gd` | Fade state machine autoload |
| `scene.gd` | Shared scene script, Enter triggers transition |
| `main.tscn` / `second.tscn` | Scene A / Scene B, pointing at each other |
| `tests/test_sample_transition.py` | Static shape + state-machine simulation |
| `tests/engine_test.gd` | Headless engine test (A->B->A + guards), **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # Enter fades between Scene A and Scene B
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-transition && godot --headless --path /tmp/sample-transition \
  --script res://tests/engine_test.gd   # expect SAMPLE_TRANSITION_PASS, exit 0
```

## Local tests (no engine)

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- **GDScript not engine-executed on this VM** (no Godot
  binary; E1/E2 owed). Local proof is static shape + Python
  state-machine simulation only. This tree needs its own
  engine run, verbatim stdout/stderr, before any claim.
- Scene/project files are hand-authored (no editor), though
  trap-free and UID-free; editor import may add `.godot/` and
  `*.uid` files (gitignored / expected).
- Flagged engine risks: `--script` autoload handling (the
  test instantiates `transition.gd` itself if the autoload is
  absent and says so in stdout) and `change_scene_to_file`
  under a SceneTree script. Report which variant ran; do not
  silently patch around a failure.
- Fade only: no loading screen, no threaded/async scene
  loading, no transition styles. Deliberately minimal.
