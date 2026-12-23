extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_STEALTH_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []
const FAR := Vector2(90, 600)


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func run(guard: RefCounted, seconds: float,
        p: Vector2 = FAR, los: bool = false) -> void:
    for i in int(round(seconds / 0.1)):
        guard.advance(0.1, p, los, false, 1.0)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("crouch"),
        "crouch exists")
    var bound := false
    for event in InputMap.action_get_events("crouch"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_C:
            bound = true
    check(bound, "crouch bound to physical C")

    var guard = load("res://stealth.gd").new()
    guard.spotted.connect(
        func() -> void: log.append("spotted"))
    guard.lost_player.connect(
        func() -> void: log.append("lost"))
    guard.caught.connect(
        func() -> void: log.append("caught"))
    check(guard.state() == "patrol"
        and guard.guard_position() == Vector2(200, 160)
        and guard.awareness() == 0.0,
        "starts patrolling east waypoint")
    check(guard.can_see(Vector2(400, 160), true,
        false, 1.0), "sees ahead in cone")
    check(not guard.can_see(Vector2(400, 160), false,
        false, 1.0), "wall blocks sight")
    check(not guard.can_see(Vector2(100, 160), true,
        false, 1.0), "behind guard unseen")
    check(not guard.can_see(Vector2(400, 160), true,
        true, 1.0), "crouched out of range")
    check(not guard.can_see(Vector2(400, 160), true,
        false, 0.2), "shadow out of range")
    check(guard.can_see(Vector2(170, 160), true,
        false, 1.0), "proximity sense behind")
    check(guard.advance(-0.1, FAR, false, false, 1.0)
        == ERR_INVALID_PARAMETER,
        "negative delta refused")
    check(guard.advance(0.1, FAR, false, false, 1.5)
        == ERR_INVALID_PARAMETER,
        "light out of range refused")
    check(guard.report_noise(Vector2(280, 160), 0.0)
        == ERR_INVALID_PARAMETER,
        "zero noise radius refused")
    check(guard.state() == "patrol"
        and guard.awareness() == 0.0,
        "refusals changed nothing")

    # Noise: investigate, never alert, then give up.
    check(guard.report_noise(Vector2(600, 160), 90.0)
        == OK and guard.state() == "patrol",
        "distant noise unheard")
    guard.report_noise(Vector2(280, 160), 90.0)
    check(guard.state() == "suspicious"
        and guard.awareness() == 60.0
        and guard.times_spotted() == 0,
        "noise draws investigation at 60")
    run(guard, 14.0)
    check(guard.state() == "patrol",
        "investigation gives up, patrol resumes")

    # Sight: awareness rises, suspicious, then alert.
    guard.reset()
    run(guard, 0.5, Vector2(330, 160), true)
    check(guard.awareness() > 0.0
        and guard.awareness() < 35.0,
        "awareness building")
    # Player flees east keeping 130 px ahead, lit, seen
    # (a static player would simply be caught).
    for i in 200:
        if guard.state() == "alert":
            break
        guard.advance(0.05,
            guard.guard_position() + Vector2(130, 0),
            true, false, 1.0)
    check(guard.state() == "alert"
        and guard.times_spotted() == 1
        and log.count("spotted") == 1
        and guard.alerted_this_run(),
        "spotted once, alert")
    check(not guard.finish_run()["ghost"],
        "no ghost after alert")

    # Lose sight: search, then return to patrol.
    run(guard, 2.0)
    check(guard.state() == "alert",
        "still alert before lose timer")
    run(guard, 1.5)
    check(guard.state() == "search"
        and log.has("lost"), "lost, searching")
    run(guard, 12.0)
    check(guard.state() == "patrol"
        and guard.awareness() < 35.0,
        "search ends, patrol resumes")

    # Touch is caught in any state; reset keeps records.
    guard.reset()
    guard.advance(0.1, Vector2(215, 160), false,
        false, 1.0)
    check(guard.state() == "caught"
        and guard.times_caught() == 1
        and log.has("caught"), "touch caught")
    guard.reset()
    check(guard.state() == "patrol"
        and guard.times_caught() == 1
        and guard.finish_run()["ghost"]
        and guard.ghost_clears() == 1,
        "reset keeps records, ghost clear counts")

    # Records save/load round-trip, corrupt, missing.
    var path := "user://stealth_engine_test.cfg"
    check(guard.save_records(path) == OK,
        "records save")
    var other = load("res://stealth.gd").new()
    check(other.load_records(path) == OK
        and other.times_spotted() == 1
        and other.times_caught() == 1
        and other.ghost_clears() == 1,
        "records load round-trip")
    var bad := ConfigFile.new()
    bad.set_value("records", "times_spotted", -1)
    bad.set_value("records", "times_caught", 0)
    bad.set_value("records", "ghost_clears", 0)
    bad.save(path)
    check(other.load_records(path) == ERR_INVALID_DATA
        and other.times_spotted() == 1,
        "corrupt records refused untouched")
    check(other.load_records(
        "user://stealth_missing_xyz.cfg")
        == ERR_FILE_NOT_FOUND, "missing records")

    # Demo scene: real C press toggles crouch.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    check(scene.crouched == false, "demo starts standing")
    var press := InputEventKey.new()
    press.physical_keycode = KEY_C
    press.pressed = true
    Input.parse_input_event(press)
    await process_frame
    await process_frame
    check(scene.crouched == true,
        "C press crouches in demo")

    if failures.is_empty():
        print("SAMPLE_STEALTH_PASS")
        quit(0)
    else:
        print("SAMPLE_STEALTH_FAIL: ",
            failures.size(), " failures")
        quit(1)
