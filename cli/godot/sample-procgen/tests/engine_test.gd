extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_PROCGEN_PASS, exit 0. Report verbatim.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("regenerate"),
        "regenerate exists")
    var bound = false
    for event in InputMap.action_get_events("regenerate"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_G:
            bound = true
    check(bound, "regenerate bound to physical G")

    var procgen = load("res://procgen.gd").new()
    procgen.generated.connect(
        func(seed_value: int) -> void:
            log.append("generated:%d" % seed_value))

    check(procgen.current_seed() == 12345
        and procgen.width() == 48
        and procgen.height() == 30
        and procgen.room_target() == 8, "defaults")
    check(procgen.rooms_placed() >= 2
        and procgen.rooms_placed() <= 8, "rooms placed")
    check(procgen.is_floor(procgen.spawn().x,
        procgen.spawn().y), "spawn on floor")
    check(procgen.is_floor(procgen.exit_tile().x,
        procgen.exit_tile().y), "exit on floor")
    check(procgen.spawn() != procgen.exit_tile(),
        "spawn is not exit")
    check(procgen.reachable(procgen.spawn(),
        procgen.exit_tile()), "exit reachable")
    check(procgen.all_floor_reachable(),
        "all floor reachable")

    # Determinism: same seed, identical map.
    var first: String = procgen.ascii_map()
    var other = load("res://procgen.gd").new()
    check(other.ascii_map() == first,
        "same seed same map")
    check(bool(procgen.generate(999, 48, 30, 8)["ok"]),
        "generate 999")
    var map999: String = procgen.ascii_map()
    check(map999 != first, "different seed differs")
    procgen.generate(999, 48, 30, 8)
    check(procgen.ascii_map() == map999,
        "regenerate identical")
    check(log == ["generated:999", "generated:999"],
        "generated signal per success")

    # Border, placements, ascii markers.
    var border_ok = true
    for x in procgen.width():
        border_ok = border_ok \
            and procgen.tile_at(x, 0) == "#" \
            and procgen.tile_at(x, 29) == "#"
    for y in procgen.height():
        border_ok = border_ok \
            and procgen.tile_at(0, y) == "#" \
            and procgen.tile_at(47, y) == "#"
    check(border_ok, "border is wall")
    check(procgen.tile_at(-1, 5) == "#"
        and procgen.tile_at(48, 5) == "#",
        "out of bounds is wall")
    check(procgen.pickups().size()
        == procgen.rooms_placed(), "pickup per room")
    check(procgen.enemies().size()
        == procgen.rooms_placed() / 2, "enemies half")
    var placements_ok = true
    for tile in procgen.pickups() + procgen.enemies():
        placements_ok = placements_ok \
            and procgen.is_floor(tile.x, tile.y) \
            and tile != procgen.spawn() \
            and tile != procgen.exit_tile()
    check(placements_ok, "placements on free floor")
    check(map999.count("S") == 1
        and map999.count("E") == 1, "ascii markers")

    # Refusals leave the level untouched, emit nothing.
    var before: String = procgen.ascii_map()
    var log_size = log.size()
    for bad in [[-1, 48, 30, 8], [4294967296, 48, 30, 8],
            [1, 23, 30, 8], [1, 81, 30, 8],
            [1, 48, 17, 8], [1, 48, 61, 8],
            [1, 48, 30, 2], [1, 48, 30, 21]]:
        var result: Dictionary = procgen.generate(
            bad[0], bad[1], bad[2], bad[3])
        check(not bool(result["ok"])
            and int(result["error"])
                == ERR_INVALID_PARAMETER,
            "refused %s" % str(bad))
    check(procgen.ascii_map() == before
        and procgen.current_seed() == 999
        and log.size() == log_size, "refusals unchanged")

    # Bounds and seed wrap.
    check(bool(procgen.generate(0, 24, 18, 3)["ok"])
        and procgen.all_floor_reachable(), "min bounds")
    check(bool(procgen.generate(
        4294967295, 80, 60, 20)["ok"])
        and procgen.all_floor_reachable(), "max bounds")
    check(bool(procgen.regenerate_next()["ok"])
        and procgen.current_seed() == 0, "seed wraps")

    # Connectivity across seeds.
    var connected = true
    for seed_value in 25:
        procgen.generate(seed_value, 48, 30, 8)
        connected = connected \
            and procgen.all_floor_reachable() \
            and procgen.reachable(procgen.spawn(),
                procgen.exit_tile())
    check(connected, "25 seeds connected")

    # Settings round-trip, corrupt, missing.
    procgen.generate(42, 40, 24, 6)
    check(procgen.save_settings("user://procgen_ok.cfg")
        == OK, "save settings")
    var loaded = load("res://procgen.gd").new()
    check(loaded.load_settings("user://procgen_ok.cfg")
        == OK and loaded.current_seed() == 42
        and loaded.width() == 40
        and loaded.ascii_map() == procgen.ascii_map(),
        "settings load re-derives level")
    check(loaded.load_settings(
        "user://procgen_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing settings")
    var cfg = ConfigFile.new()
    cfg.set_value("procgen", "seed", -5)
    cfg.save("user://procgen_bad.cfg")
    check(loaded.load_settings("user://procgen_bad.cfg")
        == ERR_INVALID_DATA, "corrupt settings refused")
    check(loaded.current_seed() == 42,
        "corrupt load leaves state untouched")
    var cfg2 = ConfigFile.new()
    cfg2.set_value("procgen", "seed", "42")
    cfg2.save("user://procgen_bad2.cfg")
    check(loaded.load_settings("user://procgen_bad2.cfg")
        == ERR_INVALID_DATA, "wrong type refused")

    # Real G press through the demo scene.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    check(scene.player == scene.procgen.spawn(),
        "scene player at spawn")
    var seed_before: int = scene.procgen.current_seed()
    var g_press = InputEventKey.new()
    g_press.physical_keycode = KEY_G
    g_press.pressed = true
    Input.parse_input_event(g_press)
    await process_frame
    check(scene.procgen.current_seed()
        == (seed_before + 1) & 4294967295,
        "scene G regenerates next seed")
    check(scene.player == scene.procgen.spawn(),
        "scene player reset to spawn")
    scene.queue_free()

    if failures.is_empty():
        print("SAMPLE_PROCGEN_PASS")
        quit(0)
    else:
        print("SAMPLE_PROCGEN_FAIL %d" % failures.size())
        quit(1)
