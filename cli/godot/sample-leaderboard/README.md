# Busker sample-leaderboard — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 local leaderboard template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `leaderboard.gd` (`RefCounted`, no autoload): a
  **local-only** top-10 board. No network, no accounts,
  no anti-cheat — the save file is editable, so this is
  for same-machine high scores, not competition.
- Entries are `{name, score, seq}`; `seq` is submission
  order and breaks ties, so an earlier equal score always
  ranks above a later one. That includes the cutoff: on
  a full board a score that only ties the last entry does
  **not** qualify; one point more qualifies and displaces
  it. `qualifies(score)` and the hypothetical
  `rank_for(score)` expose the rule before submitting.
- `submit(name, score)` returns
  `{ok, qualified, rank, error}`. Names are trimmed, then
  must be 1–16 chars with no newline/tab; scores are
  integers 0–999,999,999. Invalid input returns
  `ok=false` / `ERR_INVALID_PARAMETER`; a valid score
  below the cutoff returns `ok=true, qualified=false`.
  Both change and emit nothing and consume no `seq`.
  A placed entry emits `entry_added(name, score, rank)`
  then `state_changed`. The same name may hold several
  entries; `best_for(name)` / `rank_of(name)` use its
  best (`-1` / `0` when absent). `top(n)` clamps.
- Save/load via `ConfigFile` (parallel name/score/seq
  arrays plus `next_seq`, so tie order survives a
  reload), whole-file validated: unknown sections/keys,
  wrong types, mismatched lengths, over-capacity,
  invalid names/scores, duplicate/negative seqs, entries
  out of score-desc/seq-asc order, or a `next_seq` that
  would reuse a seq refuse with live state untouched.
  A missing file returns `ERR_FILE_NOT_FOUND`; missing
  keys take defaults, so an empty file is a fresh board.
- `main.gd` demo: arrows walk, Space jumps (+5), `C`
  coin (+25), `W` win (+100). Enter submits the run
  score as `YOU` and starts a fresh run; `L` toggles the
  panel (`show_leaderboard` InputMap = physical L `76`,
  deadzone 0.5); `R` resets board and run. The board
  persists to `user://leaderboard.cfg`; a missing save
  is seeded with five sample scores (Ada 500 … Jo 100).
- Proposed repo home: `cli/godot/sample-leaderboard/`
  only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, show_leaderboard InputMap |
| `leaderboard.gd` | Entries, ties, cutoff, save/load |
| `main.gd` / `main.tscn` | Demo scoring, submit, panel |
| `tests/test_sample_leaderboard.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # Space/C/W score, Enter submit, L panel, R
cp -r . /tmp/sample-leaderboard && godot --headless --path /tmp/sample-leaderboard \
  --script res://tests/engine_test.gd   # expect SAMPLE_LEADERBOARD_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Local board only by design: no online leaderboard,
  platform scores (Steam etc.), friends/around-me views,
  seasons/resets, timestamps, name entry UI (the demo
  submits as `YOU`), profanity filtering, or score
  verification. Anyone with the save file can edit it.
