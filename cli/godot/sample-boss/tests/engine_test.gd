extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_BOSS_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("attack_boss"),
        "attack_boss exists")
    var bound := false
    for event in InputMap.action_get_events("attack_boss"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_SPACE:
            bound = true
    check(bound, "attack_boss bound to physical Space")

    var boss = load("res://boss.gd").new()
    boss.attack_telegraphed.connect(
        func(n: String, s: float, d: int) -> void:
            log.append("tele:%s:%.2f:%d" % [n, s, d]))
    boss.attack_landed.connect(
        func(n: String, d: int) -> void:
            log.append("land:%s:%d" % [n, d]))
    boss.phase_changed.connect(
        func(p: int) -> void: log.append("phase:%d" % p))
    boss.staggered.connect(
        func() -> void: log.append("staggered"))
    boss.enraged.connect(
        func() -> void: log.append("enraged"))
    boss.defeated.connect(
        func(t: float) -> void:
            log.append("defeated:%.1f" % t))

    check(boss.state() == "idle" and boss.hp() == 1000,
        "starts idle full HP")
    check(int(boss.take_damage(50)["error"])
        == ERR_UNAVAILABLE, "idle damage refused")
    check(boss.start_fight() == OK
        and boss.state() == "intro"
        and boss.attempts() == 1, "fight starts, attempt 1")
    check(boss.start_fight() == ERR_UNAVAILABLE,
        "double start refused")
    check(int(boss.take_damage(50)["error"])
        == ERR_UNAVAILABLE, "intro invulnerable")
    check(boss.advance(-1.0) == ERR_INVALID_PARAMETER,
        "negative delta refused")
    boss.advance(2.0)
    check(boss.state() == "fighting"
        and boss.current_attack() == "slash"
        and log.has("tele:slash:0.75:12"),
        "intro ends, slash telegraphed")
    boss.advance(0.75)
    check(log.has("land:slash:12"), "slash lands for 12")
    boss.advance(1.25)
    check(log.count("tele:slash:0.75:12") == 2,
        "pattern rotates to second slash")

    # Stagger: 200 meter, double damage, attack skipped.
    check(int(boss.take_damage(0)["error"])
        == ERR_INVALID_PARAMETER, "zero damage refused")
    boss.take_damage(150)
    check(boss.state() == "fighting"
        and boss.stagger_meter() == 150, "meter builds")
    boss.take_damage(50)
    check(boss.state() == "staggered"
        and boss.hp() == 800 and log.has("staggered"),
        "staggers at 200")
    var r: Dictionary = boss.take_damage(40)
    check(int(r["applied"]) == 80 and boss.hp() == 720,
        "double damage while staggered")
    boss.advance(3.0)
    check(boss.state() == "fighting"
        and boss.current_attack() == "slam",
        "stagger ends, cancelled slash skipped to slam")

    # Phase 2 at <=660 with roar invulnerability.
    boss.take_damage(60)
    check(boss.phase() == 2 and boss.hp() == 660
        and log.has("phase:2"), "phase 2 at 660")
    check(boss.is_invulnerable()
        and int(boss.take_damage(10)["error"])
            == ERR_UNAVAILABLE, "roar invulnerable")
    boss.advance(1.0)
    check(boss.current_attack() == "slash",
        "phase 2 pattern starts with slash")

    # One huge hit crosses to phase 3, then defeat once.
    boss.take_damage(400)
    check(boss.phase() == 3 and boss.hp() == 260
        and log.has("phase:3"), "phase 3 crossing")
    boss.advance(1.0)
    check(boss.current_attack() == "slam",
        "phase 3 pattern starts with slam")
    boss.take_damage(9999)
    check(boss.state() == "defeated" and boss.hp() == 0
        and boss.victories() == 1, "defeated, victory 1")
    check(int(boss.take_damage(10)["error"])
        == ERR_UNAVAILABLE, "no damage after defeat")
    var defeats := 0
    for entry in log:
        if String(entry).begins_with("defeated:"):
            defeats += 1
    check(defeats == 1, "defeated exactly once")
    check(boss.best_time() >= 0.0, "best time recorded")

    # Enrage at 180 s of fight time.
    boss.reset()
    check(boss.state() == "idle" and boss.hp() == 1000
        and boss.victories() == 1, "reset keeps records")
    boss.start_fight()
    boss.advance(2.0)
    boss.advance(179.0)
    check(not boss.is_enraged(), "not enraged at 179 s")
    boss.advance(1.0)
    check(boss.is_enraged() and log.has("enraged"),
        "enrages at 180 s")
    log.clear()
    boss.advance(5.0)
    var saw_fast := false
    for entry in log:
        var text := String(entry)
        if text.begins_with("tele:slash:0.38:18") \
                or text.begins_with("tele:slam:0.75:45"):
            saw_fast = true
    check(saw_fast, "enraged telegraphs faster/harder")

    # Records round-trip / corrupt / missing.
    check(boss.save_records("user://boss_test.cfg") == OK,
        "records save")
    var boss2 = load("res://boss.gd").new()
    check(boss2.load_records("user://boss_test.cfg") == OK
        and boss2.attempts() == boss.attempts()
        and boss2.victories() == 1, "records load")
    check(boss2.load_records("user://boss_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing records")
    var cfg := ConfigFile.new()
    cfg.set_value("boss", "attempts", 1)
    cfg.set_value("boss", "victories", 2)
    cfg.save("user://boss_bad.cfg")
    check(boss2.load_records("user://boss_bad.cfg")
        == ERR_INVALID_DATA, "victories>attempts corrupt")
    check(boss2.victories() == 1,
        "corrupt load leaves records untouched")

    # Real Space press through the demo scene.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    scene.boss.advance(2.0)
    scene.player_pos = Vector2(760, 430)
    var hp_before: int = scene.boss.hp()
    var press := InputEventKey.new()
    press.physical_keycode = KEY_SPACE
    press.pressed = true
    Input.parse_input_event(press)
    await process_frame
    check(scene.boss.hp() == hp_before - 40,
        "scene Space hits boss for 40")
    scene.queue_free()

    if failures.is_empty():
        print("SAMPLE_BOSS_PASS")
        quit(0)
    else:
        print("SAMPLE_BOSS_FAIL %d" % failures.size())
        quit(1)
