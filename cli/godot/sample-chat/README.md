# Busker sample-chat — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 in-game chat template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `chat.gd` (`RefCounted`, no autoload): **pure chat
  logic** — no networking, no text-entry widget, no
  rendering. The game owns one `Chat` and feeds it
  messages from local input or whatever transport it
  wires up itself, so every rule is testable offline
  and headless.
- Channels `global` / `team` / `whisper` / `system`.
  `post()` writes global/team, `emote()` is a message
  kind on those channels, `whisper(sender, target, text)`
  is its own channel, and only `post_system()` writes
  to `system` (the name `System` is reserved). Names are
  trimmed, 1–16 chars; text trimmed, 1–200 chars, no
  newlines/tabs. Refusals change and emit nothing.
- History is capped at 50 (oldest dropped); `seq` is
  never reused in a session, including across
  `clear_history()`. `messages(channel)` / `last(n)`
  return copies.
- Posts to a non-active channel count **unread**;
  `set_active_channel()` (global/team/whisper only) and
  `mark_read()` clear counts, emitting `unread_changed`.
- **Slow mode**: one post per sender per 1.0 s, driven
  by `advance_time(delta)` from `_process`; faster posts
  refuse `ERR_UNAVAILABLE`. System messages are exempt.
- **Word filter**: blocked words (`badword`, `spamlink`
  placeholders) are masked to `***` whole-word,
  case-insensitively, at post time when on. Toggling
  never rewrites history. This is a demo list, not a
  moderation system.
- **Mute**: `mute()`/`unmute()` are case-insensitive;
  muted senders' posts/emotes/whispers refuse
  `ERR_UNAVAILABLE`. Duplicate mute is
  `ERR_ALREADY_EXISTS`; `System` can't be muted.
- `submit(sender, raw)` parses plain text (posts to the
  active channel; refused while whisper is active, as
  it has no target) and slash commands `/me`, `/w name`,
  `/mute name`, `/unmute name`, `/clear`. Unknown or
  malformed commands refuse unchanged.
- Settings only — filter, active channel, muted list —
  persist via `ConfigFile`, whole-file validated;
  corrupt refuses untouched, missing is
  `ERR_FILE_NOT_FOUND`. History/unread/clock are
  session state, never saved. `reset()` restarts the
  session (seq back to 1).
- `main.gd` demo (local simulation): `1` posts as YOU
  to the active channel, `2` Ada global, `3` Ada team,
  `W` Ada whispers you, `C` cycles the active channel
  (`cycle_channel` InputMap = physical C `67`,
  deadzone 0.5), `F` toggles the filter, `M` mutes/
  unmutes Ada, `R` resets. Settings persist to
  `user://chat.cfg`.
- Proposed repo home: `cli/godot/sample-chat/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, cycle_channel InputMap |
| `chat.gd` | Chat logic, settings save/load |
| `main.gd` / `main.tscn` | Local-simulation demo |
| `tests/test_sample_chat.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Tests

```sh
cd workspace/busker/sample-chat
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
```

Engine test (HAL, where Godot lives; run against a copy,
report verbatim stdout/stderr + exit code):

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
# expect SAMPLE_CHAT_PASS, exit 0
```

## Blockers / not done

- No Godot on the authoring VM: GDScript not executed
  locally (E1/E2 owed); Python mirror + static shape
  only. `Input.parse_input_event` timing vs
  `_unhandled_input` in the scene check is a known risk.
- No transport, accounts, anti-spam beyond slow mode,
  profanity/moderation beyond the placeholder word list,
  name-entry UI, chat bubbles, timestamps, or message
  persistence. Muted/filter state is local and editable.
