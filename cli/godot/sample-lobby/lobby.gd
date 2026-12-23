extends RefCounted
## Multiplayer lobby state machine — PROTOTYPE, NOT SHIPPED.
## Pure local logic: no networking, no autoload. A host peer
## (or a local simulation) owns one Lobby and feeds it
## join/leave/ready events; wiring those events to real
## transport (ENet/WebRTC RPCs, peer_connected, etc.) is
## the game's job and deliberately not done here, so every
## rule below is testable headless and offline.
##
## States: "closed" -> "open" -> "countdown" -> "started".
## Countdown needs >= MIN_PLAYERS and everyone ready; any
## leave/unready/join during countdown cancels it back to
## "open". If the host leaves, the lowest remaining id
## becomes host (host migration) and everyone's ready flag
## clears, so a migrated lobby never auto-starts. Peer ids
## are assigned sequentially and never reused in a session,
## so a stale id can never address a different player.
## Refusals change and emit nothing.

signal player_joined(id: int, player_name: String)
signal player_left(id: int, player_name: String)
signal ready_changed(id: int, ready: bool)
signal host_changed(old_id: int, new_id: int)
signal settings_changed
signal countdown_started(seconds: float)
signal countdown_cancelled
signal game_started(roster: Array)
signal state_changed

const MIN_PLAYERS := 2
const MAX_PLAYERS_CAP := 8
const MAX_NAME := 16
const COUNTDOWN_SECONDS := 3.0
const MAPS := ["arena", "harbor", "spire"]
const MODES := ["ffa", "teams", "coop"]

var _state := "closed"
var _players: Array = []  # dicts {id, name, ready}, join order
var _host_id := 0
var _next_id := 1
var _max_players := 4
var _map := "arena"
var _mode := "ffa"
var _countdown_left := 0.0


static func _name_valid(player_name: String) -> bool:
    return (player_name == player_name.strip_edges()
        and player_name.length() >= 1
        and player_name.length() <= MAX_NAME
        and not player_name.contains("\n")
        and not player_name.contains("\r")
        and not player_name.contains("\t"))


func state() -> String:
    return _state


func host_id() -> int:
    return _host_id


func max_players() -> int:
    return _max_players


func map_name() -> String:
    return _map


func mode_name() -> String:
    return _mode


func countdown_left() -> float:
    return _countdown_left


func count() -> int:
    return _players.size()


func is_full() -> bool:
    return _players.size() >= _max_players


func players() -> Array:
    var out: Array = []
    for p in _players:
        out.append(p.duplicate())
    return out


func _find(id: int) -> int:
    for i in _players.size():
        if int(_players[i]["id"]) == id:
            return i
    return -1


func has_player(id: int) -> bool:
    return _find(id) >= 0


func is_ready(id: int) -> bool:
    var i := _find(id)
    return i >= 0 and bool(_players[i]["ready"])


func ready_count() -> int:
    var n := 0
    for p in _players:
        if bool(p["ready"]):
            n += 1
    return n


func all_ready() -> bool:
    return (_players.size() >= MIN_PLAYERS
        and ready_count() == _players.size())


func can_start() -> bool:
    return _state == "open" and all_ready()


## Open a fresh lobby with the caller as host. Only from
## "closed"; call reset() first to reuse after a game.
## Returns {ok, id, error}.
func create(host_name: String, max_players_value: int = 4) -> Dictionary:
    var clean := host_name.strip_edges()
    if _state != "closed":
        return {"ok": false, "id": 0, "error": ERR_UNAVAILABLE}
    if not _name_valid(clean) \
            or max_players_value < MIN_PLAYERS \
            or max_players_value > MAX_PLAYERS_CAP:
        return {"ok": false, "id": 0,
            "error": ERR_INVALID_PARAMETER}
    _max_players = max_players_value
    _state = "open"
    var id := _add(clean)
    _host_id = id
    state_changed.emit()
    return {"ok": true, "id": id, "error": OK}


func _add(clean_name: String) -> int:
    var id := _next_id
    _next_id += 1
    _players.append({"id": id, "name": clean_name,
        "ready": false})
    player_joined.emit(id, clean_name)
    return id


## Join an open lobby. Names are unique case-insensitively.
## Joining during countdown cancels the countdown (the new
## player is not ready). Returns {ok, id, error}.
func join(player_name: String) -> Dictionary:
    var clean := player_name.strip_edges()
    if _state != "open" and _state != "countdown":
        return {"ok": false, "id": 0, "error": ERR_UNAVAILABLE}
    if not _name_valid(clean):
        return {"ok": false, "id": 0,
            "error": ERR_INVALID_PARAMETER}
    for p in _players:
        if String(p["name"]).to_lower() == clean.to_lower():
            return {"ok": false, "id": 0,
                "error": ERR_ALREADY_EXISTS}
    if is_full():
        return {"ok": false, "id": 0, "error": ERR_UNAVAILABLE}
    var id := _add(clean)
    if _state == "countdown":
        _cancel_countdown()
    state_changed.emit()
    return {"ok": true, "id": id, "error": OK}


func _cancel_countdown() -> void:
    _state = "open"
    _countdown_left = 0.0
    countdown_cancelled.emit()


## Leave the lobby. Host leaving migrates host to the
## lowest remaining id and clears all ready flags; the
## last player leaving closes the lobby. Leaving during
## countdown cancels it. Unknown id refuses.
func leave(id: int) -> int:
    var i := _find(id)
    if i < 0 or _state == "started":
        return ERR_UNAVAILABLE
    var was_host := id == _host_id
    var left_name := String(_players[i]["name"])
    _players.remove_at(i)
    player_left.emit(id, left_name)
    if _players.is_empty():
        _state = "closed"
        _host_id = 0
        _countdown_left = 0.0
    else:
        if _state == "countdown":
            _cancel_countdown()
        if was_host:
            var old := _host_id
            _host_id = int(_players[0]["id"])
            for p in _players:
                p["ready"] = false
            host_changed.emit(old, _host_id)
    state_changed.emit()
    return OK


## Host-only kick; the host cannot kick themselves (they
## leave, which migrates). Same effects as leave().
func kick(by_id: int, target_id: int) -> int:
    if by_id != _host_id or target_id == _host_id:
        return ERR_UNAVAILABLE
    return leave(target_id)


## Toggle/set a ready flag. Same value is a silent no-op.
## Unreadying during countdown cancels it; readying the
## last player starts it.
func set_ready(id: int, ready: bool) -> int:
    var i := _find(id)
    if i < 0 or (_state != "open" and _state != "countdown"):
        return ERR_UNAVAILABLE
    if bool(_players[i]["ready"]) == ready:
        return OK
    _players[i]["ready"] = ready
    ready_changed.emit(id, ready)
    if not ready and _state == "countdown":
        _cancel_countdown()
    elif ready:
        _maybe_start_countdown()
    state_changed.emit()
    return OK


func _maybe_start_countdown() -> void:
    if _state == "open" and all_ready():
        _state = "countdown"
        _countdown_left = COUNTDOWN_SECONDS
        countdown_started.emit(COUNTDOWN_SECONDS)


## Host may start early only when can_start(); normally
## the countdown does it. Returns ERR_UNAVAILABLE if the
## lobby is not ready to start.
func start_now(by_id: int) -> int:
    if by_id != _host_id or not can_start():
        return ERR_UNAVAILABLE
    _start()
    return OK


func _start() -> void:
    _state = "started"
    _countdown_left = 0.0
    game_started.emit(players())
    state_changed.emit()


## Deterministic clock: drive from _process(delta) in a
## real game. Only counts during countdown; reaching zero
## starts the game exactly once.
func advance(delta: float) -> int:
    if not is_finite(delta) or delta < 0.0:
        return ERR_INVALID_PARAMETER
    if _state != "countdown" or delta == 0.0:
        return OK
    _countdown_left -= delta
    if _countdown_left <= 0.0:
        _start()
    return OK


## Host-only settings, only while open/countdown. Changing
## map/mode/max during countdown cancels it (players readied
## for the old setup). Same value is a silent no-op.
func set_map(by_id: int, value: String) -> int:
    if by_id != _host_id or not MAPS.has(value) \
            or (_state != "open" and _state != "countdown"):
        return ERR_UNAVAILABLE
    if value == _map:
        return OK
    _map = value
    if _state == "countdown":
        _cancel_countdown()
    settings_changed.emit()
    state_changed.emit()
    return OK


func set_mode(by_id: int, value: String) -> int:
    if by_id != _host_id or not MODES.has(value) \
            or (_state != "open" and _state != "countdown"):
        return ERR_UNAVAILABLE
    if value == _mode:
        return OK
    _mode = value
    if _state == "countdown":
        _cancel_countdown()
    settings_changed.emit()
    state_changed.emit()
    return OK


func set_max_players(by_id: int, value: int) -> int:
    if by_id != _host_id \
            or (_state != "open" and _state != "countdown") \
            or value < MIN_PLAYERS \
            or value > MAX_PLAYERS_CAP \
            or value < _players.size():
        return ERR_UNAVAILABLE
    if value == _max_players:
        return OK
    _max_players = value
    if _state == "countdown":
        _cancel_countdown()
    settings_changed.emit()
    state_changed.emit()
    return OK


## Back to a fresh closed lobby (ids restart at 1). Silent
## no-op when already closed and empty.
func reset() -> void:
    if _state == "closed" and _players.is_empty():
        return
    _state = "closed"
    _players.clear()
    _host_id = 0
    _next_id = 1
    _max_players = 4
    _map = "arena"
    _mode = "ffa"
    _countdown_left = 0.0
    state_changed.emit()


## Host preferences (not the session) persist: preferred
## max players / map / mode for the next create().
func save_prefs(path: String) -> int:
    var cfg := ConfigFile.new()
    cfg.set_value("lobby", "max_players", _max_players)
    cfg.set_value("lobby", "map", _map)
    cfg.set_value("lobby", "mode", _mode)
    return cfg.save(path)


## Whole-file validated; corrupt refuses untouched,
## missing file is ERR_FILE_NOT_FOUND, missing keys take
## defaults. Only applies while closed (next create()).
func load_prefs(path: String) -> int:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    if _state != "closed":
        return ERR_UNAVAILABLE
    for section in cfg.get_sections():
        if section != "lobby":
            return ERR_INVALID_DATA
        for key in cfg.get_section_keys(section):
            if key not in ["max_players", "map", "mode"]:
                return ERR_INVALID_DATA
    var max_p: Variant = cfg.get_value(
        "lobby", "max_players", 4)
    var map_v: Variant = cfg.get_value("lobby", "map", "arena")
    var mode_v: Variant = cfg.get_value("lobby", "mode", "ffa")
    if typeof(max_p) != TYPE_INT \
            or int(max_p) < MIN_PLAYERS \
            or int(max_p) > MAX_PLAYERS_CAP \
            or typeof(map_v) != TYPE_STRING \
            or not MAPS.has(String(map_v)) \
            or typeof(mode_v) != TYPE_STRING \
            or not MODES.has(String(mode_v)):
        return ERR_INVALID_DATA
    _max_players = int(max_p)
    _map = String(map_v)
    _mode = String(mode_v)
    settings_changed.emit()
    return OK
