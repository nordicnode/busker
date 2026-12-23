extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_CHAT_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("cycle_channel"),
        "cycle_channel exists")
    var bound := false
    for event in InputMap.action_get_events("cycle_channel"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_C:
            bound = true
    check(bound, "cycle_channel bound to physical C")

    var chat = load("res://chat.gd").new()
    chat.message_posted.connect(
        func(m: Dictionary) -> void:
            log.append("posted:%d" % int(m["seq"])))
    chat.muted_changed.connect(
        func(n: String, muted: bool) -> void:
            log.append("mute:%s:%s" % [n, muted]))

    check(chat.active_channel() == "global"
        and chat.filter_on() and chat.history_size() == 0,
        "defaults")
    check(int(chat.post("YOU", "global", "  hello  ")["seq"])
        == 1, "first post seq 1")
    check(chat.messages()[0]["text"] == "hello", "trimmed")
    # Slow mode + refusals unchanged.
    check(int(chat.post("YOU", "global", "two")["error"])
        == ERR_UNAVAILABLE, "slow mode refuses")
    check(int(chat.post("System", "global", "x")["error"])
        == ERR_INVALID_PARAMETER, "system sender refused")
    check(int(chat.post("YOU", "system", "x")["error"])
        == ERR_INVALID_PARAMETER, "system channel refused")
    check(int(chat.post("YOU", "global", "")["error"])
        == ERR_INVALID_PARAMETER, "empty refused")
    check(chat.history_size() == 1, "refusals unchanged")
    check(chat.advance_time(-1.0)
        == ERR_INVALID_PARAMETER, "negative time refused")
    chat.advance_time(1.0)
    check(bool(chat.post("YOU", "global",
        "that Badword, ok")["ok"]), "post after slow window")
    check(chat.messages()[-1]["text"] == "that ***, ok",
        "filter masks blocked word")

    # Unread + active switching.
    chat.post("Ada", "team", "push left")
    chat.post_system("round starts")
    chat.advance_time(1.0)
    chat.whisper("Ada", "YOU", "psst")
    check(chat.unread("team") == 1
        and chat.unread("system") == 1
        and chat.unread("whisper") == 1, "unread counts")
    check(chat.set_active_channel("system")
        == ERR_INVALID_PARAMETER, "system not activatable")
    check(chat.set_active_channel("team") == OK
        and chat.unread("team") == 0, "switch clears unread")
    check(chat.mark_read("system") == OK
        and chat.unread("system") == 0, "mark_read")

    # Mute gates posts; duplicate/unknown refused.
    check(chat.mute("Ada") == OK, "mute Ada")
    check(chat.mute("ada") == ERR_ALREADY_EXISTS,
        "duplicate mute refused")
    chat.advance_time(1.0)
    check(int(chat.post("Ada", "global", "hi")["error"])
        == ERR_UNAVAILABLE, "muted post refused")
    check(chat.unmute("Grace") == ERR_UNAVAILABLE,
        "unmute unknown refused")
    check(chat.unmute("ADA") == OK, "unmute case-insensitive")
    check(log.has("mute:Ada:true")
        and log.has("mute:Ada:false"), "muted_changed emitted")

    # Slash commands.
    chat.set_active_channel("global")
    chat.advance_time(1.0)
    var r: Dictionary = chat.submit("YOU", "/me waves")
    check(bool(r["ok"]) and r["action"] == "emote"
        and chat.messages()[-1]["kind"] == "emote",
        "/me emote")
    chat.advance_time(1.0)
    r = chat.submit("YOU", "/w Ada secret")
    check(bool(r["ok"])
        and chat.messages()[-1]["target"] == "Ada",
        "/w whisper")
    check(not bool(chat.submit("YOU", "/dance")["ok"]),
        "unknown command refused")
    check(not bool(chat.submit("YOU", "/w Ada")["ok"]),
        "targetless whisper refused")

    # History cap: seq never reused.
    chat.clear_history()
    for i in 55:
        chat.post_system("m%d" % i)
    check(chat.history_size() == 50
        and int(chat.messages()[0]["seq"]) > 5,
        "history capped, seq kept")

    # Settings round-trip / corrupt / missing.
    chat.set_filter(false)
    chat.mute("Grace")
    check(chat.save_settings("user://chat_test.cfg") == OK,
        "settings save")
    var chat2 = load("res://chat.gd").new()
    check(chat2.load_settings("user://chat_test.cfg") == OK
        and not chat2.filter_on()
        and chat2.is_muted("Grace"), "settings load")
    check(chat2.load_settings("user://chat_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing settings")
    var cfg := ConfigFile.new()
    cfg.set_value("chat", "active_channel", "system")
    cfg.save("user://chat_bad.cfg")
    check(chat2.load_settings("user://chat_bad.cfg")
        == ERR_INVALID_DATA, "corrupt settings refused")
    check(chat2.is_muted("Grace"),
        "corrupt load leaves state untouched")

    # Reset.
    chat.reset()
    check(chat.history_size() == 0 and chat.filter_on()
        and int(chat.post("YOU", "global", "hi")["seq"]) == 1,
        "reset restarts session")

    # Real C/1 presses through the demo scene.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    check(scene.chat.history_size() >= 1,
        "scene seeds history")
    var before: String = scene.chat.active_channel()
    var c_press := InputEventKey.new()
    c_press.physical_keycode = KEY_C
    c_press.pressed = true
    Input.parse_input_event(c_press)
    await process_frame
    check(scene.chat.active_channel() != before,
        "scene C cycles channel")
    scene.queue_free()

    if failures.is_empty():
        print("SAMPLE_CHAT_PASS")
        quit(0)
    else:
        print("SAMPLE_CHAT_FAIL %d" % failures.size())
        quit(1)
