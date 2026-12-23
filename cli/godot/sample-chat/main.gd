extends Node2D
## Chat demo — PROTOTYPE, NOT SHIPPED.
## Local simulation only: 1 posts as YOU to the active
## channel, 2 posts as Ada (global), 3 posts as Ada (team),
## W whispers Ada -> YOU, C (cycle_channel) cycles the
## active channel, F toggles the word filter, M mutes or
## unmutes Ada, R resets. Slow mode is real: hammering 1
## inside a second is refused. Settings (filter, active
## channel, muted) persist to user://chat.cfg; history is
## session-only. No networking, no text entry widget.

const Chat := preload("res://chat.gd")
const SAVE_PATH := "user://chat.cfg"
const YOU_LINES := ["hello all", "nice one",
    "that badword slipped out", "gg"]
const ADA_LINES := ["hi!", "watch the bridge",
    "spamlink no thanks", "on my way"]

var chat := Chat.new()
var message := "1 post, 2 Ada, 3 Ada team, C channel."
var _you_seq := 0
var _ada_seq := 0

@onready var message_label: Label = $Message
@onready var panel: Label = $Panel
@onready var status: Label = $Status


func _ready() -> void:
    chat.load_settings(SAVE_PATH)
    chat.state_changed.connect(_refresh)
    chat.post_system("Welcome to the chat demo.")
    chat.post("Ada", "global", ADA_LINES[0])
    _ada_seq = 1
    _refresh()


func _process(delta: float) -> void:
    chat.advance_time(delta)


func _save() -> void:
    chat.save_settings(SAVE_PATH)


func _report(result: Dictionary, what: String) -> void:
    if bool(result["ok"]):
        message = what
    elif int(result["error"]) == ERR_UNAVAILABLE:
        message = "Refused (slow mode or muted)."
    else:
        message = "Refused (invalid)."
    _refresh()


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("cycle_channel"):
        var order := ["global", "team", "whisper"]
        var next: String = order[
            (order.find(chat.active_channel()) + 1)
            % order.size()]
        chat.set_active_channel(next)
        _save()
        message = "Active channel: %s." % next
        _refresh()
        return
    if not (event is InputEventKey) or not event.pressed \
            or event.echo:
        return
    match event.physical_keycode:
        KEY_1:
            if chat.active_channel() == "whisper":
                message = "Whisper needs a target; " \
                    + "switch channel with C."
                _refresh()
                return
            var line: String = YOU_LINES[
                _you_seq % YOU_LINES.size()]
            _you_seq += 1
            _report(chat.post("YOU",
                chat.active_channel(), line),
                "Posted to %s." % chat.active_channel())
        KEY_2:
            var line: String = ADA_LINES[
                _ada_seq % ADA_LINES.size()]
            _ada_seq += 1
            _report(chat.post("Ada", "global", line),
                "Ada posted (global).")
        KEY_3:
            _report(chat.post("Ada", "team",
                "team: push left"), "Ada posted (team).")
        KEY_W:
            _report(chat.whisper("Ada", "YOU",
                "psst, behind you"), "Ada whispered you.")
        KEY_F:
            chat.set_filter(not chat.filter_on())
            _save()
            message = "Word filter %s." % (
                "on" if chat.filter_on() else "off")
            _refresh()
        KEY_M:
            if chat.is_muted("Ada"):
                chat.unmute("Ada")
                message = "Ada unmuted."
            else:
                chat.mute("Ada")
                message = "Ada muted; her posts refuse."
            _save()
            _refresh()
        KEY_R:
            chat.reset()
            _save()
            chat.post_system("Chat reset.")
            message = "Reset."
            _refresh()


func _format(entry: Dictionary) -> String:
    match String(entry["kind"]):
        "system":
            return "* %s" % entry["text"]
        "emote":
            return "[%s] * %s %s" % [entry["channel"],
                entry["sender"], entry["text"]]
        "whisper":
            return "[whisper] %s -> %s: %s" % [
                entry["sender"], entry["target"],
                entry["text"]]
        _:
            return "[%s] %s: %s" % [entry["channel"],
                entry["sender"], entry["text"]]


func _refresh() -> void:
    if not is_node_ready():
        return
    message_label.text = message
    var lines: Array[String] = []
    for entry in chat.last(12):
        lines.append(_format(entry))
    panel.text = "\n".join(lines)
    status.text = "active=%s filter=%s muted=%s " \
        % [chat.active_channel(),
            "on" if chat.filter_on() else "off",
            ", ".join(chat.muted_names())] \
        + "unread g=%d t=%d w=%d s=%d history=%d" \
        % [chat.unread("global"), chat.unread("team"),
            chat.unread("whisper"), chat.unread("system"),
            chat.history_size()]
