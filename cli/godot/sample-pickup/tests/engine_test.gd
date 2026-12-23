extends SceneTree
## Headless pickup/collectible test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_PICKUP_PASS, exit 0. Writes/deletes
## user://pickups.cfg in the copy's user dir.

const SAVE_PATH := "user://pickups.cfg"

var _failures: Array[String] = []
var _all_collected_count: int = 0


func _check(cond: bool, label: String) -> void:
    if not cond:
        _failures.append(label)
        printerr("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    # InputMap defaults.
    for action in ["jump", "hurt", "reset"]:
        _check(InputMap.has_action(action), "action " + action)
    var reset_events := InputMap.action_get_events("reset")
    _check(reset_events.size() == 1
        and reset_events[0] is InputEventKey
        and reset_events[0].physical_keycode == KEY_R,
        "reset = physical R")

    DirAccess.remove_absolute(
        ProjectSettings.globalize_path(SAVE_PATH))
    var scene: PackedScene = load("res://main.tscn")
    var main = scene.instantiate()
    root.add_child(main)
    await physics_frame
    await physics_frame

    # Fresh start: nothing collected, full health, no score.
    _check(main.score == 0 and main.health == 100, "fresh vitals")
    _check(main.total_count() == 4 and main.remaining_count() == 4,
        "fresh remaining")

    # Unknown id refused, nothing changes.
    _check(main.collect_pickup("nope") == ERR_INVALID_PARAMETER,
        "unknown id refused")
    _check(main.collected_count() == 0, "unknown id changed nothing")

    # Touch coin1 for real: teleport the player onto it.
    var player: CharacterBody2D = main.get_node("Player")
    player.global_position = Vector2(300, 520)
    await physics_frame
    await physics_frame
    _check(main.is_collected("coin1"), "touch collects coin1")
    _check(main.score == 10, "coin adds 10")
    _check(not main.get_node("Pickups/Coin1").visible,
        "collected coin hidden")

    # Re-collecting is refused; score stands.
    _check(main.collect_pickup("coin1") == ERR_ALREADY_IN_USE,
        "re-collect refused")
    _check(main.score == 10, "re-collect changed nothing")

    # Heart at full health is refused and stays in the world...
    player.global_position = Vector2(900, 520)
    await physics_frame
    await physics_frame
    _check(not main.is_collected("heart1"),
        "heart refused at full health")
    _check(main.health == 100, "refused heart did not overheal")

    # ...then damage makes room and the overlap retry collects
    # it without leaving the area: 100 - 34 + 25 = 91.
    main.take_damage(34)
    _check(main.health == 66, "hurt deals 34")
    await physics_frame
    await physics_frame
    _check(main.is_collected("heart1"),
        "heart collected once hurt")
    _check(main.health == 91, "heart heals 25")

    # Finish the set via the API; all_collected fires once.
    main.all_collected.connect(
        func() -> void: _all_collected_count += 1)
    _check(main.collect_pickup("gem1") == OK, "gem collects")
    _check(main.score == 60, "gem adds 50")
    _check(main.collect_pickup("coin2") == OK, "coin2 collects")
    _check(main.score == 70, "final score 70")
    _check(main.remaining_count() == 0, "none remaining")
    _check(_all_collected_count == 1, "all_collected once")

    # Persisted set: a fresh instance re-derives score 70,
    # health back to full (health is not persisted).
    _check(main.load_collected().size() == 4, "cfg holds 4 ids")
    main.queue_free()
    await process_frame
    var main2 = scene.instantiate()
    root.add_child(main2)
    await physics_frame
    _check(main2.remaining_count() == 0, "restart keeps collected")
    _check(main2.score == 70, "restart re-derives score")
    _check(main2.health == 100, "restart health full")

    # Reset restores everything and deletes the save.
    main2.reset_pickups()
    _check(main2.remaining_count() == 4 and main2.score == 0,
        "reset restores pickups")
    _check(main2.load_collected().is_empty(), "reset deletes save")
    _check(main2.get_node("Pickups/Coin1").visible,
        "reset shows coin again")
    main2.queue_free()
    await process_frame

    # Corrupt cfg (unknown id) falls back to nothing collected.
    var cfg := ConfigFile.new()
    cfg.set_value("pickups", "collected", ["ghost"])
    cfg.save(SAVE_PATH)
    var main3 = scene.instantiate()
    root.add_child(main3)
    await physics_frame
    _check(main3.remaining_count() == 4,
        "unknown saved id falls back")
    _check(main3.load_collected().is_empty(),
        "load rejects ghost id")
    main3.queue_free()

    DirAccess.remove_absolute(
        ProjectSettings.globalize_path(SAVE_PATH))
    if _failures.is_empty():
        print("SAMPLE_PICKUP_PASS")
        quit(0)
    else:
        printerr("SAMPLE_PICKUP_FAIL ", _failures.size())
        quit(1)
