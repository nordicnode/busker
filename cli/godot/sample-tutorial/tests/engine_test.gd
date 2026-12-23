extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_TUTORIAL_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("show_hint"), "show_hint exists")
    var bound := false
    for event in InputMap.action_get_events("show_hint"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_H:
            bound = true
    check(bound, "show_hint bound to physical H")

    var t = load("res://tutorial.gd").new()
    t.step_started.connect(func(index: int, id: String) -> void:
        log.append("started:%d:%s" % [index, id]))
    t.step_completed.connect(func(index: int, id: String) -> void:
        log.append("completed:%d:%s" % [index, id]))
    t.step_skipped.connect(func(index: int, id: String) -> void:
        log.append("skipped:%d:%s" % [index, id]))
    t.hint_shown.connect(func(index: int, id: String) -> void:
        log.append("hint:%d:%s" % [index, id]))
    t.tutorial_completed.connect(func() -> void:
        log.append("tutorial_completed"))
    t.tutorial_skipped.connect(func() -> void:
        log.append("tutorial_skipped"))

    check(t.status() == "not_started" and t.should_show(),
        "starts unseen")
    check(t.current_step().is_empty(), "no step before start")
    check(t.notify("moved") == ERR_UNAVAILABLE,
        "event before start refused")
    check(t.skip_step() == ERR_UNAVAILABLE,
        "skip step before start refused")
    check(t.request_hint() == ERR_UNAVAILABLE,
        "hint before start refused")
    check(t.notify("") == ERR_INVALID_PARAMETER,
        "empty event refused")

    check(t.start() == OK and t.is_active()
        and t.current_index() == 0
        and t.current_title() == "Move", "start at move step")
    check(t.start() == OK and log.size() == 1,
        "second start silent no-op")

    # Wrong events are counted; the third surfaces the hint.
    check(t.notify("jumped") == ERR_UNAVAILABLE
        and t.current_index() == 0 and not t.hint_visible(),
        "wrong event refused, step unchanged")
    t.notify("dashed")
    check(not t.hint_visible(), "no hint after two wrong")
    t.notify("collected")
    check(t.hint_visible() and t.wrong_events() == 3
        and t.current_hint() != "", "hint after three wrong")

    check(t.notify("moved") == OK and t.current_index() == 1
        and not t.hint_visible() and t.wrong_events() == 0,
        "correct event advances, hint resets")

    # Timed hint on the jump step (hint_after 8s).
    check(t.advance_time(-1.0) == ERR_INVALID_PARAMETER
        and t.elapsed_on_step() == 0.0, "negative time refused")
    check(t.advance_time(NAN) == ERR_INVALID_PARAMETER,
        "NaN time refused")
    t.advance_time(7.0)
    check(not t.hint_visible(), "no timed hint early")
    t.advance_time(1.0)
    check(t.hint_visible(), "timed hint at budget")

    check(t.notify("jumped") == OK and t.current_index() == 2,
        "jump step completes")
    check(t.request_hint() == OK and t.hint_visible(),
        "hint on request")
    check(t.skip_step() == OK and t.current_index() == 3
        and t.skipped_steps() == 1, "collect step skipped")
    check(is_equal_approx(t.progress_fraction(), 0.6),
        "progress three of five")
    check(t.notify("dashed") == OK, "dash step completes")
    check(t.notify("reached_goal") == OK
        and t.status() == "completed" and t.has_finished()
        and not t.should_show()
        and is_equal_approx(t.progress_fraction(), 1.0),
        "tutorial completes")
    check(t.notify("moved") == ERR_UNAVAILABLE
        and t.skip_all() == ERR_UNAVAILABLE
        and t.start() == ERR_UNAVAILABLE,
        "finished tutorial refuses, unchanged")
    check(log == ["started:0:move", "hint:0:move",
        "completed:0:move", "started:1:jump", "hint:1:jump",
        "completed:1:jump", "started:2:collect",
        "hint:2:collect", "skipped:2:collect",
        "started:3:dash", "completed:3:dash",
        "started:4:finish", "completed:4:finish",
        "tutorial_completed"], "signal order exact")

    # Save/load round-trip, corrupt and missing refusal.
    var path := "user://tutorial_engine_test.cfg"
    check(t.save_to(path) == OK, "save ok")
    var b = load("res://tutorial.gd").new()
    check(b.load_from(path) == OK
        and b.status() == "completed"
        and b.completed_steps() == 4
        and b.skipped_steps() == 1, "round-trip values")
    var cfg := ConfigFile.new()
    cfg.set_value("tutorial", "status", "active")
    cfg.set_value("tutorial", "index", 9)
    cfg.save(path)
    check(b.load_from(path) == ERR_INVALID_DATA
        and b.status() == "completed",
        "inconsistent load refused unchanged")
    cfg = ConfigFile.new()
    cfg.set_value("tutorial", "status", "bogus")
    cfg.save(path)
    check(b.load_from(path) == ERR_INVALID_DATA,
        "unknown status refused")
    check(b.load_from("user://tutorial_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing load refused")

    # Skip-all from the first-run prompt, then restart/reset.
    var c = load("res://tutorial.gd").new()
    check(c.skip_all() == OK and c.status() == "skipped"
        and not c.should_show(), "skip all before start")
    check(c.restart() == OK and c.is_active()
        and c.current_index() == 0
        and c.completed_steps() == 0, "restart from skipped")
    c.notify("moved")
    check(c.skip_all() == OK and c.status() == "skipped"
        and c.completed_steps() == 1, "skip all mid-run")
    c.reset()
    check(c.status() == "not_started" and c.should_show()
        and c.current_index() == -1, "reset reopens first run")

    # Demo scene: R restarts, real H press shows the hint.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    var restart_press := InputEventKey.new()
    restart_press.physical_keycode = KEY_R
    restart_press.pressed = true
    Input.parse_input_event(restart_press)
    await process_frame
    await process_frame
    check(scene.tutorial.is_active()
        and scene.tutorial.current_index() == 0,
        "R press restarts demo tutorial")
    var hint_press := InputEventKey.new()
    hint_press.physical_keycode = KEY_H
    hint_press.pressed = true
    Input.parse_input_event(hint_press)
    await process_frame
    await process_frame
    check(scene.tutorial.hint_visible()
        and scene.get_node("PromptHint").text != "",
        "H press shows hint in scene")

    if failures.is_empty():
        print("SAMPLE_TUTORIAL_PASS")
        quit(0)
    else:
        print("SAMPLE_TUTORIAL_FAIL ", failures.size())
        quit(1)
