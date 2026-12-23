# Busker sample-quest (PROTOTYPE — NOT SHIPPED)

Standalone minimal Godot 4 quest/objective tracker. Local draft
only; no publish/PR. Proposed repo home `cli/godot/sample-quest/`
only; nothing copied anywhere.

`quests.gd` (`RefCounted`, no autoload) owns quest state; the
game reports events and renders the tracker:

- `define_quest(id, title, objectives, prerequisites)` —
  objectives are data (`{id, text, target}`), validated whole:
  empty/duplicate ids, empty text, non-positive or non-integer
  targets, and unknown/duplicate prerequisites are
  `ERR_INVALID_DATA` and define nothing. Prerequisites must
  already be defined, so cycles cannot be constructed.
  Redefining an id is `ERR_ALREADY_EXISTS`.
- States: `not_started` → `active` → `complete` / `failed`.
  `start_quest` refuses unknown ids, double-starts, completed
  quests, and unmet prerequisites; a failed quest can be
  restarted (progress resets). `abandon_quest` (active only)
  and `reset_quest` (any state) return to `not_started` with
  zero progress.
- `progress(quest, objective, amount)` returns the amount
  actually applied, clamped at the target (excess discarded);
  0 means refused/no-op (not active, unknown, amount ≤ 0,
  already full). Objectives progress in parallel; the quest
  completes — once, with `quest_completed` — when all are full.
- `save(path)` / `load(path)` persist state + progress via
  `ConfigFile`. Load validates the whole file first (unknown
  sections, wrong types, out-of-range progress, state/progress
  or prerequisite inconsistency → `ERR_INVALID_DATA`, live
  state untouched); a missing file is `ERR_FILE_NOT_FOUND`.
  Definitions are code, not saved — define quests before load.

Demo: two chained quests. **Arrows/Space** move/jump, collect
3 coins and press **E** by Ada to finish "Errands", which
unlocks "Training": press **H** by the dummy twice and reach
the flag. **R** resets both quests and deletes the save.
Progress persists in `user://quests.cfg` across restarts.

## Tests

Python (static + quest-logic mirror):

    python3 -m unittest discover -s tests -p 'test_*.py'

Engine draft `tests/engine_test.gd` is not run locally (no Godot
on this VM; E1/E2 owed). HAL run against a copy, expect
`SAMPLE_QUEST_PASS` exit 0 with verbatim stdout/stderr.
Flagged: tracker rendering and coin-touch distance checks are
visual/demo only; no rewards, branching, timers, or quest
givers beyond the demo wiring.
