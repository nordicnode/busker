extends RefCounted
## In-game chat logic — PROTOTYPE, NOT SHIPPED.
## Pure local logic: no networking, no autoload. The game
## owns one Chat and feeds it messages (from local input or
## from whatever transport it wires up itself); rendering,
## text entry, and transport are deliberately not done
## here, so every rule below is testable headless.
##
## Channels: "global", "team", "whisper", "system".
## Normal posts go to global/team; whispers and emotes are
## kinds of message; only post_system() writes to system.
## History is capped (oldest dropped, seq never reused in
## a session). Posts to a non-active channel count unread;
## switching to a channel clears its unread. A per-sender
## slow mode (drive advance_time() from _process) refuses
## posts faster than SLOW_SECONDS apart. Blocked words are
## masked at post time when the filter is on; toggling the
## filter never rewrites history. Muted senders are refused
## outright. Refusals change and emit nothing.

signal message_posted(message: Dictionary)
signal unread_changed(channel: String, count: int)
signal muted_changed(player_name: String, muted: bool)
signal settings_changed
signal history_cleared
signal state_changed

const CHANNELS := ["global", "team", "whisper", "system"]
const ACTIVE_CHANNELS := ["global", "team", "whisper"]
const MAX_NAME := 16
const MAX_TEXT := 200
const HISTORY_CAP := 50
const SLOW_SECONDS := 1.0
const SYSTEM_NAME := "System"
const BLOCKED_WORDS := ["badword", "spamlink"]

var _history: Array = []  # dicts, oldest first
var _next_seq := 1
var _active := "global"
var _unread := {"global": 0, "team": 0, "whisper": 0,
    "system": 0}
var _muted: Array = []  # canonical names, mute order
var _filter_on := true
var _clock := 0.0
var _last_post := {}  # lower-case sender -> clock time


static func _name_valid(player_name: String) -> bool:
    return (player_name == player_name.strip_edges()
        and player_name.length() >= 1
        and player_name.length() <= MAX_NAME
        and not player_name.contains("\n")
        and not player_name.contains("\r")
        and not player_name.contains("\t"))


static func _text_valid(text: String) -> bool:
    var trimmed := text.strip_edges()
    return (trimmed.length() >= 1
        and trimmed.length() <= MAX_TEXT
        and not text.contains("\n")
        and not text.contains("\r")
        and not text.contains("\t"))


func active_channel() -> String:
    return _active


func filter_on() -> bool:
    return _filter_on


func history_size() -> int:
    return _history.size()


func muted_names() -> Array:
    return _muted.duplicate()


func is_muted(player_name: String) -> bool:
    var key := player_name.strip_edges().to_lower()
    for muted in _muted:
        if String(muted).to_lower() == key:
            return true
    return false


func unread(channel: String) -> int:
    return int(_unread.get(channel, 0))


func total_unread() -> int:
    var total := 0
    for channel in CHANNELS:
        total += int(_unread[channel])
    return total


func messages(channel: String = "") -> Array:
    var out: Array = []
    for message in _history:
        if channel == "" or message["channel"] == channel:
            out.append(message.duplicate())
    return out


func last(count: int) -> Array:
    if count <= 0:
        return []
    var start := maxi(0, _history.size() - count)
    var out: Array = []
    for i in range(start, _history.size()):
        out.append(_history[i].duplicate())
    return out


func advance_time(delta: float) -> int:
    if not is_finite(delta) or delta < 0.0:
        return ERR_INVALID_PARAMETER
    _clock += delta
    return OK


func _filtered(text: String) -> String:
    if not _filter_on:
        return text
    var words := text.split(" ")
    for i in words.size():
        var core := words[i].lstrip(
            ".,!?;:\"'()[]{}").rstrip(".,!?;:\"'()[]{}")
        if BLOCKED_WORDS.has(core.to_lower()):
            words[i] = words[i].replace(core, "***")
    return " ".join(words)


func _append(sender: String, channel: String, kind: String,
        target: String, text: String) -> Dictionary:
    var message := {
        "seq": _next_seq,
        "sender": sender,
        "channel": channel,
        "kind": kind,
        "target": target,
        "text": _filtered(text.strip_edges()),
    }
    _next_seq += 1
    _history.append(message)
    while _history.size() > HISTORY_CAP:
        _history.pop_front()
    if channel != _active:
        _unread[channel] = int(_unread[channel]) + 1
        unread_changed.emit(channel, int(_unread[channel]))
    message_posted.emit(message.duplicate())
    state_changed.emit()
    return {"ok": true, "seq": message["seq"], "error": OK}


func _sender_gate(sender: String) -> int:
    if not _name_valid(sender) \
            or sender.to_lower() == SYSTEM_NAME.to_lower():
        return ERR_INVALID_PARAMETER
    if is_muted(sender):
        return ERR_UNAVAILABLE
    var key := sender.to_lower()
    if _last_post.has(key) \
            and _clock - float(_last_post[key]) \
                < SLOW_SECONDS:
        return ERR_UNAVAILABLE
    return OK


func _stamp(sender: String) -> void:
    _last_post[sender.to_lower()] = _clock


func post(sender: String, channel: String,
        text: String) -> Dictionary:
    if channel not in ["global", "team"] \
            or not _text_valid(text):
        return {"ok": false, "seq": 0,
            "error": ERR_INVALID_PARAMETER}
    var gate := _sender_gate(sender)
    if gate != OK:
        return {"ok": false, "seq": 0, "error": gate}
    _stamp(sender)
    return _append(sender, channel, "chat", "", text)


func emote(sender: String, channel: String,
        text: String) -> Dictionary:
    if channel not in ["global", "team"] \
            or not _text_valid(text):
        return {"ok": false, "seq": 0,
            "error": ERR_INVALID_PARAMETER}
    var gate := _sender_gate(sender)
    if gate != OK:
        return {"ok": false, "seq": 0, "error": gate}
    _stamp(sender)
    return _append(sender, channel, "emote", "", text)


func whisper(sender: String, target: String,
        text: String) -> Dictionary:
    if not _name_valid(target) \
            or target.to_lower() == sender.to_lower() \
            or target.to_lower() == SYSTEM_NAME.to_lower() \
            or not _text_valid(text):
        return {"ok": false, "seq": 0,
            "error": ERR_INVALID_PARAMETER}
    var gate := _sender_gate(sender)
    if gate != OK:
        return {"ok": false, "seq": 0, "error": gate}
    _stamp(sender)
    return _append(sender, "whisper", "whisper", target,
        text)


func post_system(text: String) -> Dictionary:
    if not _text_valid(text):
        return {"ok": false, "seq": 0,
            "error": ERR_INVALID_PARAMETER}
    return _append(SYSTEM_NAME, "system", "system", "",
        text)


## Slash commands + plain text (posts to the active
## channel; whisper-active plain text is refused, since it
## has no target). Returns the post/mute result shape plus
## an "action" describing what ran.
func submit(sender: String, raw: String) -> Dictionary:
    var text := raw.strip_edges()
    if text == "" or not _text_valid(raw):
        return {"ok": false, "seq": 0, "action": "",
            "error": ERR_INVALID_PARAMETER}
    if not text.begins_with("/"):
        if _active == "whisper":
            return {"ok": false, "seq": 0, "action": "",
                "error": ERR_UNAVAILABLE}
        var posted := post(sender, _active, text)
        posted["action"] = "post"
        return posted
    var space := text.find(" ")
    var command := text if space < 0 \
        else text.substr(0, space)
    var rest := "" if space < 0 \
        else text.substr(space + 1).strip_edges()
    match command.to_lower():
        "/me":
            if _active == "whisper" or rest == "":
                return {"ok": false, "seq": 0,
                    "action": "emote",
                    "error": ERR_INVALID_PARAMETER}
            var emoted := emote(sender, _active, rest)
            emoted["action"] = "emote"
            return emoted
        "/w":
            var split := rest.find(" ")
            if split < 0:
                return {"ok": false, "seq": 0,
                    "action": "whisper",
                    "error": ERR_INVALID_PARAMETER}
            var whispered := whisper(sender,
                rest.substr(0, split),
                rest.substr(split + 1).strip_edges())
            whispered["action"] = "whisper"
            return whispered
        "/mute", "/unmute":
            if rest == "" or rest.contains(" "):
                return {"ok": false, "seq": 0,
                    "action": command.substr(1),
                    "error": ERR_INVALID_PARAMETER}
            var err := mute(rest) if command == "/mute" \
                else unmute(rest)
            return {"ok": err == OK, "seq": 0,
                "action": command.substr(1), "error": err}
        "/clear":
            if rest != "":
                return {"ok": false, "seq": 0,
                    "action": "clear",
                    "error": ERR_INVALID_PARAMETER}
            clear_history()
            return {"ok": true, "seq": 0,
                "action": "clear", "error": OK}
        _:
            return {"ok": false, "seq": 0, "action": "",
                "error": ERR_INVALID_PARAMETER}


func set_active_channel(channel: String) -> int:
    if channel not in ACTIVE_CHANNELS:
        return ERR_INVALID_PARAMETER
    if channel == _active:
        return OK
    _active = channel
    if int(_unread[channel]) != 0:
        _unread[channel] = 0
        unread_changed.emit(channel, 0)
    settings_changed.emit()
    state_changed.emit()
    return OK


func mark_read(channel: String) -> int:
    if channel not in CHANNELS:
        return ERR_INVALID_PARAMETER
    if int(_unread[channel]) != 0:
        _unread[channel] = 0
        unread_changed.emit(channel, 0)
        state_changed.emit()
    return OK


func mute(player_name: String) -> int:
    if not _name_valid(player_name) \
            or player_name.to_lower() \
                == SYSTEM_NAME.to_lower():
        return ERR_INVALID_PARAMETER
    if is_muted(player_name):
        return ERR_ALREADY_EXISTS
    _muted.append(player_name)
    muted_changed.emit(player_name, true)
    settings_changed.emit()
    state_changed.emit()
    return OK


func unmute(player_name: String) -> int:
    var key := player_name.strip_edges().to_lower()
    for i in _muted.size():
        if String(_muted[i]).to_lower() == key:
            var removed := String(_muted[i])
            _muted.remove_at(i)
            muted_changed.emit(removed, false)
            settings_changed.emit()
            state_changed.emit()
            return OK
    return ERR_UNAVAILABLE


func set_filter(on: bool) -> int:
    if on == _filter_on:
        return OK
    _filter_on = on
    settings_changed.emit()
    state_changed.emit()
    return OK


func clear_history() -> void:
    _history.clear()
    for channel in CHANNELS:
        if int(_unread[channel]) != 0:
            _unread[channel] = 0
            unread_changed.emit(channel, 0)
    history_cleared.emit()
    state_changed.emit()


func reset() -> void:
    _history.clear()
    _next_seq = 1
    _active = "global"
    for channel in CHANNELS:
        _unread[channel] = 0
    _muted.clear()
    _filter_on = true
    _clock = 0.0
    _last_post.clear()
    state_changed.emit()


## Settings only (filter, active channel, muted list);
## history/unread/clock are session state, never saved.
func save_settings(path: String) -> int:
    var cfg := ConfigFile.new()
    cfg.set_value("chat", "filter_on", _filter_on)
    cfg.set_value("chat", "active_channel", _active)
    cfg.set_value("chat", "muted", _muted.duplicate())
    return cfg.save(path)


func load_settings(path: String) -> int:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return ERR_FILE_NOT_FOUND if err == ERR_FILE_NOT_FOUND \
            else ERR_INVALID_DATA
    for section in cfg.get_sections():
        if section != "chat":
            return ERR_INVALID_DATA
    for key in cfg.get_section_keys("chat"):
        if key not in ["filter_on", "active_channel",
                "muted"]:
            return ERR_INVALID_DATA
    var filter_on = cfg.get_value("chat", "filter_on", true)
    var active = cfg.get_value("chat", "active_channel",
        "global")
    var muted = cfg.get_value("chat", "muted", [])
    if typeof(filter_on) != TYPE_BOOL \
            or typeof(active) != TYPE_STRING \
            or active not in ACTIVE_CHANNELS \
            or typeof(muted) != TYPE_ARRAY:
        return ERR_INVALID_DATA
    var seen := {}
    for entry in muted:
        if typeof(entry) != TYPE_STRING \
                or not _name_valid(entry) \
                or entry.to_lower() \
                    == SYSTEM_NAME.to_lower() \
                or seen.has(entry.to_lower()):
            return ERR_INVALID_DATA
        seen[entry.to_lower()] = true
    _filter_on = filter_on
    _active = active
    _muted = muted.duplicate()
    if int(_unread[_active]) != 0:
        _unread[_active] = 0
        unread_changed.emit(_active, 0)
    settings_changed.emit()
    state_changed.emit()
    return OK
