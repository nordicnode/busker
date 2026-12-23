extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_LOBBY_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("ready_up"), "ready_up exists")
    var bound := false
    for event in InputMap.action_get_events("ready_up"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_Y:
            bound = true
    check(bound, "ready_up bound to physical Y")

    var lobby = load("res://lobby.gd").new()
    lobby.player_joined.connect(
        func(id: int, n: String) -> void:
            log.append("joined:%d:%s" % [id, n]))
    lobby.game_started.connect(
        func(roster: Array) -> void:
            log.append("started:%d" % roster.size()))
    lobby.host_changed.connect(
        func(old: int, new_id: int) -> void:
            log.append("host:%d->%d" % [old, new_id]))

    check(lobby.state() == "closed" and lobby.count() == 0,
        "starts closed")
    check(int(lobby.join("Ada")["error"]) == ERR_UNAVAILABLE,
        "join closed refused")
    check(int(lobby.create("")["error"])
        == ERR_INVALID_PARAMETER, "empty host refused")
    check(int(lobby.create("YOU", 9)["error"])
        == ERR_INVALID_PARAMETER, "oversize lobby refused")
    check(int(lobby.create("YOU", 4)["id"]) == 1
        and lobby.host_id() == 1
        and lobby.state() == "open", "host creates")
    check(int(lobby.join(" you ")["error"])
        == ERR_ALREADY_EXISTS, "duplicate name refused")
    check(int(lobby.join("Ada")["id"]) == 2, "guest joins")

    # Solo/all-ready gating and countdown.
    lobby.set_ready(1, true)
    check(lobby.state() == "open", "waits for guest")
    lobby.set_ready(2, true)
    check(lobby.state() == "countdown"
        and is_equal_approx(lobby.countdown_left(), 3.0),
        "countdown starts")
    lobby.set_ready(2, false)
    check(lobby.state() == "open", "unready cancels")
    lobby.set_ready(2, true)
    check(lobby.advance(1.5) == OK
        and lobby.state() == "countdown", "countdown ticks")
    check(lobby.advance(-1.0) == ERR_INVALID_PARAMETER,
        "negative delta refused")
    check(lobby.advance(1.5) == OK
        and lobby.state() == "started", "countdown starts game")
    check(lobby.leave(2) == ERR_UNAVAILABLE,
        "no leaving after start")
    check(log.count("started:2") == 1, "started exactly once")

    # Host migration clears ready.
    lobby.reset()
    log.clear()
    lobby.create("YOU", 4)
    lobby.join("Ada")
    lobby.join("Grace")
    lobby.set_ready(2, true)
    lobby.set_ready(3, true)
    check(lobby.kick(2, 1) == ERR_UNAVAILABLE,
        "guest cannot kick")
    check(lobby.leave(1) == OK and lobby.host_id() == 2
        and lobby.ready_count() == 0
        and lobby.state() == "open", "host migration")
    check(log.has("host:1->2"), "host_changed emitted")

    # Settings + prefs round-trip/corrupt/missing.
    check(lobby.set_map(3, "harbor") == ERR_UNAVAILABLE,
        "guest cannot set map")
    check(lobby.set_map(2, "harbor") == OK
        and lobby.map_name() == "harbor", "host sets map")
    lobby.reset()
    check(lobby.save_prefs("user://lobby_test.cfg") == OK,
        "prefs save")
    var lobby2 = load("res://lobby.gd").new()
    check(lobby2.load_prefs("user://lobby_test.cfg") == OK,
        "prefs load")
    check(lobby2.load_prefs("user://lobby_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing prefs")
    var cfg := ConfigFile.new()
    cfg.set_value("lobby", "map", "moon")
    cfg.save("user://lobby_bad.cfg")
    check(lobby2.load_prefs("user://lobby_bad.cfg")
        == ERR_INVALID_DATA, "corrupt prefs refused")

    # Real H/Y presses through the demo scene.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    for key in [KEY_H, KEY_J, KEY_G]:
        var press := InputEventKey.new()
        press.physical_keycode = key
        press.pressed = true
        Input.parse_input_event(press)
        await process_frame
    var ready_press := InputEventKey.new()
    ready_press.physical_keycode = KEY_Y
    ready_press.pressed = true
    Input.parse_input_event(ready_press)
    await process_frame
    check(scene.lobby.state() == "countdown",
        "scene H/J/G/Y reaches countdown")
    scene.queue_free()

    if failures.is_empty():
        print("SAMPLE_LOBBY_PASS")
        quit(0)
    else:
        print("SAMPLE_LOBBY_FAIL %d" % failures.size())
        quit(1)
