# Busker sample-questlog (PROTOTYPE — NOT SHIPPED)

Standalone minimal Godot 4 quest-log UI. Local draft only; no
publish/PR. Proposed repo home `cli/godot/sample-questlog/`
only; nothing copied anywhere.

`quest_log.gd` (`CanvasLayer`, no autoload) is display only:
the game owns quest state and pushes entries in; the panel
filters, selects, shows detail, and pins one active quest to
an on-screen tracker. Pair it with a state owner such as
sample-quest's `quests.gd`.

- `set_quests(entries)` — entries are data
  (`{id, title, state, description?, objectives:[{text,
  current, target}]}`), validated whole: duplicate/empty ids,
  empty titles, unknown states, empty objective lists, and
  out-of-range progress are `ERR_INVALID_DATA` and change
  nothing (entries, selection and tracking all stay).
- Filters `active` / `complete` / `all` (default `active`).
  Switching filter keeps the selection while it stays visible,
  otherwise selects the first visible quest (or none).
  Unknown filters are `ERR_INVALID_PARAMETER`.
- `select(id)` only accepts a quest visible under the current
  filter (`ERR_UNAVAILABLE` otherwise, selection unchanged);
  `move_selection(±1)` steps within the visible list and
  wraps. Up/Down do this while the panel is open; Escape
  (`ui_cancel`) closes it.
- `toggle_track(id)` pins one **active** quest to the tracker
  label (title + unfinished objectives); tracking a complete,
  failed or not-started quest is `ERR_UNAVAILABLE`. Toggling
  the tracked quest untracks it, and a tracked quest that
  leaves `active` on the next `set_quests` untracks itself.
- Signals: `opened`, `closed`, `filter_changed`,
  `selection_changed`, `tracked_changed` — only on real
  changes. `detail_text()` / `tracker_text()` expose exactly
  what is rendered, for tests and alternate renderers.

Demo: **L** opens/closes the log, **1/2/3** switch filter,
**Up/Down** select, **T** tracks the selected quest,
**Space** advances the selected active quest's first
unfinished objective. Completing "Errands" untracks it and
unlocks "Training". A completed and a failed quest are in
the list to exercise the filters.

## Tests

Python (static + panel-logic mirror):

    python3 -m unittest discover -s tests -p 'test_*.py'

Engine draft `tests/engine_test.gd` is not run locally (no
Godot on this VM; E1/E2 owed). HAL run against a copy, expect
`SAMPLE_QUESTLOG_PASS` exit 0 with verbatim stdout/stderr.
Flagged: panel rendering/focus is only loosely asserted
headless; no rewards, quest givers, map markers, or
persistence — state lives in the game, not the panel.
