# Busker sample-dialogue-choice — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 branching-dialogue
template, trap-free and UID-free. Local draft
only. No publish, no PR. Licence/D1/provider/
clearance/owners gates unchanged; decides none.
Companion to `sample-dialogue` (typewriter box):
this one is the choice graph behind it.

## How it works

- `dialogue_choice.gd` (`RefCounted`, no
  autoload): **pure logic** — no rendering, no
  RNG. The conversation is a graph as data:
  nodes with speaker/text/choices, choices with
  `next` plus optional `requires`
  (`min_gold`, `min_reputation`, `flag`,
  `not_flag`) and `effects` (`gold`,
  `reputation`, `set_flag`, `clear_flag`).
  Ending nodes carry an `ending` id and no
  choices. `validate_graph()` checks unique
  choice ids, existing targets, known
  requirement/effect keys, endings choiceless,
  non-endings never dead ends, and every node
  reachable from the start (ignoring locks).
- One built-in story: a gatekeeper. Start with
  30 gold, reputation 0. Greet honestly and
  negotiate paid help, lie and later sneak,
  bribe for 20 gold, plead on reputation, or
  insult and risk arrest. Four endings:
  welcomed, left, arrested, sneaked.
- `choices()` lists every choice at the node
  with `available` and a `lock_reason`;
  `available_choices()` filters to pickable
  ones. `choose(id)` / `choose_index(i)` (over
  available choices) apply effects atomically:
  gold never below 0, reputation clamped
  -100..100, flags set once. Unknown, locked,
  or after-the-ending choices are refused and
  change and emit nothing.
- History and visited nodes are tracked;
  reaching an ending records it.
  `restart()` replays the conversation keeping
  records (completed count, endings seen, total
  choices); `reset()` clears records too.
- Whole state persists via `ConfigFile`,
  whole-file validated (known node/flags/
  choices/endings, no duplicate flags/endings,
  visited ends at the current node, finished
  exactly at an ending node, records
  consistent); corrupt refuses untouched
  (`ERR_INVALID_DATA`), missing is
  `ERR_FILE_NOT_FOUND`.
- `main.gd` demo: `1`-`4` pick an available
  choice (locked choices shown with reasons),
  `Space` (`restart_dialogue` InputMap =
  physical `Space` `32`, deadzone 0.5) restarts,
  `R` resets. Persists to
  `user://dialogue_choice.cfg`.
- Proposed repo home:
  `cli/godot/sample-dialogue-choice/` only.
  Nothing copied anywhere.

## Files

- `project.godot` — Godot 4 project, no
  autoload, `restart_dialogue` action.
- `dialogue_choice.gd` — graph logic.
- `main.gd` / `main.tscn` — demo scene.
- `tests/test_sample_dialogue_choice.py` —
  Python mirror tests (static; no Godot needed).
- `tests/engine_test.gd` — headless engine test
  draft, **not run locally** (no Godot on the
  authoring VM; E1/E2 owed). Expect
  `SAMPLE_DIALOGUE_CHOICE_PASS`, exit 0, run
  against a copy with verbatim stdout/stderr.

## Honest limits

One fixed story and graph; no editor/importer,
no variables beyond gold/reputation/flags, no
timed choices, no typewriter/presentation
(that is `sample-dialogue`), locks are
single-condition checks evaluated at pick
time, save is editable (no anti-cheat).
