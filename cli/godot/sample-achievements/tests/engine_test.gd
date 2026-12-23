extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_ACHIEVEMENTS_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("show_achievements"),
        "show_achievements exists")
    var bound := false
    for event in InputMap.action_get_events(
            "show_achievements"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_A:
            bound = true
    check(bound, "show_achievements bound to physical A")

    var a = load("res://achievements.gd").new()
    a.progress_changed.connect(
        func(stat: String, value: int) -> void:
            log.append("progress:%s:%d" % [stat, value]))
    a.achievement_unlocked.connect(func(id: String) -> void:
        log.append("unlocked:" + id))
    a.all_unlocked.connect(func() -> void:
        log.append("all_unlocked"))

    check(a.unlocked_count() == 0 and a.total_count() == 8
        and a.points_earned() == 0
        and a.points_total() == 215, "starts locked, 215 pts")
    check(a.stat_value("bogus") == -1
        and a.progress("bogus").is_empty()
        and a.display_title("bogus") == "",
        "unknown id/stat sentinels")
    check(a.display_title("veteran") == "???"
        and a.display_description("veteran")
            == "Hidden achievement."
        and a.display_title("first_win") == "First Win",
        "hidden masked, visible shown")
    check(a.record("bogus") == ERR_INVALID_PARAMETER
        and a.record("coins", 0) == ERR_INVALID_PARAMETER
        and a.record("coins", -5) == ERR_INVALID_PARAMETER
        and a.stat_value("coins") == 0 and log.is_empty(),
        "refusals unchanged, nothing emitted")

    # One record crossing two targets: definition order.
    check(a.record("coins", 10) == OK
        and a.is_unlocked("first_coin")
        and a.is_unlocked("coin_collector")
        and not a.is_unlocked("coin_hoard"),
        "multi-unlock at 10 coins")
    check(log == ["progress:coins:10",
        "unlocked:first_coin", "unlocked:coin_collector"],
        "signal order exact")
    check(int(a.progress("coin_hoard")["current"]) == 10
        and is_equal_approx(
            float(a.progress("coin_hoard")["fraction"]), 0.2),
        "partial progress")
    check(a.pop_toast() == "first_coin"
        and a.pop_toast() == "coin_collector"
        and a.pop_toast() == "", "toast queue FIFO")

    # Overshoot clamps progress and never re-fires.
    a.record("coins", 99)
    check(int(a.progress("coin_hoard")["current"]) == 50
        and a.unlocked_count() == 3
        and a.points_earned() == 85, "overshoot clamped")
    check(a.pop_toast() == "coin_hoard", "hoard toast queued")

    a.record("jumps", 25)
    a.record("wins", 5)
    check(a.display_title("veteran") == "Veteran"
        and a.display_title("explorer") == "???",
        "hidden revealed on unlock only")
    check(not a.all_are_unlocked()
        and not log.has("all_unlocked"), "not all yet")
    a.record("steps", 100)
    check(a.all_are_unlocked() and a.locked_ids().is_empty()
        and a.points_earned() == a.points_total()
        and is_equal_approx(a.completion_fraction(), 1.0),
        "all unlocked, full points")
    check(log.count("all_unlocked") == 1, "all_unlocked once")
    a.record("coins")
    check(log.count("all_unlocked") == 1
        and a.unlocked_count() == 8, "no re-fire after all")

    # Save/load round-trip, corrupt and missing refusal.
    var path := "user://achievements_engine_test.cfg"
    check(a.save_to(path) == OK, "save ok")
    var b = load("res://achievements.gd").new()
    check(b.load_from(path) == OK and b.all_are_unlocked()
        and b.stat_value("coins") == 110
        and b.pop_toast() == "",
        "round-trip, no re-toast on load")
    var cfg := ConfigFile.new()
    cfg.set_value("achievements", "stat_coins", 0)
    cfg.set_value("achievements", "unlocked",
        PackedStringArray(["first_coin"]))
    cfg.save(path)
    check(b.load_from(path) == ERR_INVALID_DATA
        and b.all_are_unlocked(),
        "unjustified unlock refused unchanged")
    cfg = ConfigFile.new()
    cfg.set_value("achievements", "stat_coins", 10)
    cfg.set_value("achievements", "unlocked",
        PackedStringArray(["first_coin"]))
    cfg.save(path)
    check(b.load_from(path) == ERR_INVALID_DATA,
        "met-but-locked refused")
    cfg = ConfigFile.new()
    cfg.set_value("achievements", "stat_coins", -1)
    cfg.save(path)
    check(b.load_from(path) == ERR_INVALID_DATA,
        "negative stat refused")
    check(b.load_from("user://achievements_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing load refused")

    # Reset clears everything and unlocks can fire again.
    b.reset()
    check(b.unlocked_count() == 0
        and b.stat_value("coins") == 0
        and b.display_title("veteran") == "???", "reset")
    check(b.record("coins") == OK
        and b.is_unlocked("first_coin")
        and b.pop_toast() == "first_coin",
        "re-unlock after reset")

    # Demo scene: R resets, real A press toggles the panel,
    # real C press records a coin.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    var reset_press := InputEventKey.new()
    reset_press.physical_keycode = KEY_R
    reset_press.pressed = true
    Input.parse_input_event(reset_press)
    await process_frame
    await process_frame
    check(scene.achievements.unlocked_count() == 0
        and scene.panel_open, "R press resets demo")
    var coin_press := InputEventKey.new()
    coin_press.physical_keycode = KEY_C
    coin_press.pressed = true
    Input.parse_input_event(coin_press)
    await process_frame
    await process_frame
    check(scene.achievements.is_unlocked("first_coin"),
        "C press unlocks first coin in scene")
    var panel_press := InputEventKey.new()
    panel_press.physical_keycode = KEY_A
    panel_press.pressed = true
    Input.parse_input_event(panel_press)
    await process_frame
    await process_frame
    check(not scene.panel_open
        and not scene.get_node("Panel").visible,
        "A press hides panel in scene")

    if failures.is_empty():
        print("SAMPLE_ACHIEVEMENTS_PASS")
        quit(0)
    else:
        print("SAMPLE_ACHIEVEMENTS_FAIL ", failures.size())
        quit(1)
