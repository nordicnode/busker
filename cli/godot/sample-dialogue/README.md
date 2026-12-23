# Busker sample-dialogue — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 project demonstrating a dialogue box
with typewriter text and branching choices, separate from the
package fixture traps (`secret.gd`, `.env`, `ignored.gd`,
`Player.cs`, hand-authored UIDs — none present).
Local draft only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; this decides none of them.

## How it works

- `interact` InputMap action = physical E (`69`) and Space
  (`32`), deadzone 0.5. Press it near Ada to start; the same
  press cannot also advance (start-frame guard), and the press
  that finishes cannot immediately restart (finish-frame guard).
- Lines are Dictionaries: `{"speaker", "text"}`, optionally
  `"choices": [{"text", "next"}]` where `next` is a line index.
- Text reveals at 40 chars/second (`visible_characters`).
  Pressing interact while typing completes the line; pressing
  it on a completed line advances. A line with choices refuses
  advance until a choice button is picked. Demo: "Ready" jumps
  to the final line, "Not yet" branches, then converges.
- Finishing hides the box and emits `finished`.
- Proposed repo home: `cli/godot/sample-dialogue/`. This
  directory is the local draft; nothing copied into any repo.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4 project, interact InputMap (no autoload) |
| `main.gd` | Demo lines, start/restart guards |
| `dialogue.gd` | Typewriter, advance/skip, choices, `finished` |
| `main.tscn` | Main → Npc, Status, Dialogue panel |
| `tests/test_sample_dialogue.py` | Static shape + dialogue simulation |
| `tests/engine_test.gd` | Headless engine test, **not run locally** |

## Run (needs Godot 4)

```sh
godot --path .   # E/Space talks; E completes/advances; click a choice
```

Headless engine test, against a copy:

```sh
cp -r . /tmp/sample-dialogue && godot --headless --path /tmp/sample-dialogue \
  --script res://tests/engine_test.gd   # expect SAMPLE_DIALOGUE_PASS, exit 0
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
- `Input.parse_input_event` timing vs `_unhandled_input` and
  headless typewriter pacing are flagged risks in the engine
  test; if a press is missed, report that — do not silently
  switch to `Input.action_press`, which proves mechanics but
  not the InputMap binding.
- No portraits, backlog, localisation, or save-state; choices
  are mouse buttons (keyboard focus navigation untested).
