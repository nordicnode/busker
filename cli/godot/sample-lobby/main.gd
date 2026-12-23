extends Node2D
## Lobby demo — PROTOTYPE, NOT SHIPPED.
## Local simulation only: H hosts as YOU, J adds a guest,
## Y (ready_up) toggles your ready flag, G toggles all
## guests ready, M cycles map, K kicks the last guest,
## L makes the last guest leave, R resets. When everyone
## is ready the 3 s countdown runs and the game "starts"
## (roster shown; no scene change, no networking).
## Host prefs persist to user://lobby.cfg.

const Lobby := preload("res://lobby.gd")
const SAVE_PATH := "user://lobby.cfg"
const GUEST_NAMES := ["Ada", "Grace", "Lin", "Sam",
    "Jo", "Kim", "Rey"]

var lobby := Lobby.new()
var you_id := 0
var message := "Press H to host a lobby."
var _guest_seq := 0

@onready var message_label: Label = $Message
@onready var panel: Label = $Panel
@onready var status: Label = $Status


func _ready() -> void:
    lobby.load_prefs(SAVE_PATH)
    lobby.state_changed.connect(_refresh)
    lobby.game_started.connect(func(roster: Array) -> void:
        message = "Game started with %d players on %s (%s)." \
            % [roster.size(), lobby.map_name(),
                lobby.mode_name()]
        _refresh())
    lobby.host_changed.connect(
        func(_old: int, new_id: int) -> void:
            message = "Host migrated to id %d." % new_id)
    _refresh()


func _process(delta: float) -> void:
    if lobby.state() == "countdown":
        lobby.advance(delta)
        _refresh()


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("ready_up"):
        if you_id != 0:
            lobby.set_ready(you_id, not lobby.is_ready(you_id))
        return
    if not (event is InputEventKey) or not event.pressed \
            or event.echo:
        return
    match event.physical_keycode:
        KEY_H:
            if lobby.state() == "closed":
                var r: Dictionary = lobby.create(
                    "YOU", lobby.max_players())
                you_id = int(r["id"])
                message = "Hosting. J adds guests, Y ready."
        KEY_J:
            if _guest_seq < GUEST_NAMES.size():
                var r: Dictionary = lobby.join(
                    GUEST_NAMES[_guest_seq])
                if bool(r["ok"]):
                    _guest_seq += 1
                    message = "%s joined." \
                        % GUEST_NAMES[_guest_seq - 1]
                else:
                    message = "Join refused (full/closed)."
        KEY_G:
            for p in lobby.players():
                if int(p["id"]) != you_id:
                    lobby.set_ready(int(p["id"]),
                        not bool(p["ready"]))
        KEY_M:
            var maps: Array = Lobby.MAPS
            var next: String = maps[
                (maps.find(lobby.map_name()) + 1)
                % maps.size()]
            if lobby.set_map(you_id, next) == OK:
                lobby.save_prefs(SAVE_PATH)
        KEY_K:
            var rows := lobby.players()
            if rows.size() > 1:
                lobby.kick(you_id,
                    int(rows[rows.size() - 1]["id"]))
        KEY_L:
            var rows := lobby.players()
            if rows.size() > 1:
                lobby.leave(int(rows[rows.size() - 1]["id"]))
        KEY_R:
            lobby.reset()
            you_id = 0
            _guest_seq = 0
            message = "Reset. Press H to host a lobby."
            _refresh()


func _refresh() -> void:
    var lines: Array[String] = []
    if lobby.count() == 0:
        lines.append("(no lobby)")
    for p in lobby.players():
        var tags := ""
        if int(p["id"]) == lobby.host_id():
            tags += " [host]"
        if int(p["id"]) == you_id:
            tags += " [you]"
        lines.append("%s %-16s %s%s" % [
            "READY" if bool(p["ready"]) else "     ",
            String(p["name"]), tags, ""])
    panel.text = "\n".join(lines)
    message_label.text = message
    var extra := ""
    if lobby.state() == "countdown":
        extra = " starting in %.1f" % lobby.countdown_left()
    status.text = "lobby %s  %d/%d  ready %d  %s/%s%s" % [
        lobby.state(), lobby.count(), lobby.max_players(),
        lobby.ready_count(), lobby.map_name(),
        lobby.mode_name(), extra]
