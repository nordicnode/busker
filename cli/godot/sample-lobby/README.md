# Busker sample-lobby — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 multiplayer-lobby template,
trap-free and UID-free. Local draft only. No publish, no PR.
Licence/D1/provider/clearance/owners gates unchanged;
decides none.

## How it works

- `lobby.gd` (`RefCounted`, no autoload): a **local lobby
  state machine** — `closed → open → countdown → started`.
  No networking: a host peer (or a local simulation) owns
  one `Lobby` and feeds it join/leave/ready events. Wiring
  those to real transport (ENet/WebRTC, `peer_connected`,
  RPCs) is the game's job, so every rule is testable
  offline and headless.
- `create(host_name, max_players)` makes the caller host
  (2–8 players, default 4). `join(name)` assigns
  sequential peer ids that are **never reused** in a
  session, so a stale id can't address a new player.
  Names are trimmed, 1–16 chars, unique
  case-insensitively (`ERR_ALREADY_EXISTS`); full/closed/
  started joins refuse `ERR_UNAVAILABLE`. Refusals change
  and emit nothing.
- Countdown needs ≥2 players and **everyone ready**;
  `advance(delta)` (drive from `_process`) ticks 3.0 s to
  `game_started(roster)`, exactly once. Any leave,
  unready, join, or host settings change during countdown
  cancels it back to `open`. The host may `start_now()`
  only when `can_start()`.
- Host leaving **migrates** host to the lowest remaining
  id and clears all ready flags, so a migrated lobby
  never auto-starts; the last player leaving closes the
  lobby. `kick()` is host-only and can't target the host.
- Host-only settings while open/countdown: `set_map`
  (arena/harbor/spire), `set_mode` (ffa/teams/coop),
  `set_max_players` (never below current count).
  Same-value setters are silent no-ops.
- Host preferences (max/map/mode, not the session)
  persist via `ConfigFile`, whole-file validated; corrupt
  refuses untouched, missing is `ERR_FILE_NOT_FOUND`,
  and prefs only load while closed.
- `main.gd` demo (local simulation): `H` hosts as YOU,
  `J` adds a guest, `Y` toggles your ready flag
  (`ready_up` InputMap = physical Y `89`, deadzone 0.5),
  `G` toggles guests ready, `M` cycles map, `K` kicks the
  last guest, `L` makes them leave, `R` resets. Prefs
  persist to `user://lobby.cfg`.
- Proposed repo home: `cli/godot/sample-lobby/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, ready_up InputMap |
| `lobby.gd` | Lobby state machine, prefs save/load |
| `main.gd` / `main.tscn` | Local-simulation demo |
| `tests/test_sample_lobby.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # H host, J guest, Y/G ready, M/K/L/R
cp -r . /tmp/sample-lobby && godot --headless --path /tmp/sample-lobby \
  --script res://tests/engine_test.gd   # expect SAMPLE_LOBBY_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run
  with verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- No transport by design: no ENet/WebRTC, matchmaking,
  NAT traversal, passwords/private lobbies, chat, team
  assignment UI, spectating, reconnect, or anti-cheat.
  Host migration here is a local rule, not a network
  handover — real migration needs state transfer.
