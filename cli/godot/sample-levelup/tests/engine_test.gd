extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_LEVELUP_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var level_ups: Array[int] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("gain_xp"), "gain_xp action exists")
	var bound := false
	for event in InputMap.action_get_events("gain_xp"):
		if event is InputEventKey and event.physical_keycode == KEY_X:
			bound = true
	check(bound, "gain_xp bound to physical X")

	var p = load("res://levelup.gd").new()
	p.level_up.connect(func(new_level: int) -> void:
		level_ups.append(new_level))
	check(p.level() == 1 and p.total_xp == 0, "starts level 1")
	check(p.xp_to_next() == 100 and p.fraction() == 0.0, "100 to level 2")
	check(p.gain_xp(0) == 0 and p.gain_xp(-50) == 0, "non-positive refused")
	check(p.total_xp == 0 and level_ups.is_empty(), "refusals change nothing")
	check(p.spend_point("attack") == ERR_UNAVAILABLE, "no points yet")
	check(p.spend_point("luck") == ERR_INVALID_PARAMETER, "unknown stat")

	check(p.gain_xp(60) == 60 and p.level() == 1, "60 XP still level 1")
	check(is_equal_approx(p.fraction(), 0.6), "fraction 0.6")
	check(p.gain_xp(40) == 40 and p.level() == 2, "100 XP is level 2")
	check(level_ups == [2], "level_up once for 2")
	check(p.unspent_points() == 3, "3 points at level 2")
	check(p.max_health() == 110 and p.attack() == 12 and p.defense() == 6,
		"derived stats level 2")
	check(p.spend_point("attack") == OK and p.attack() == 13, "spend attack")
	check(p.unspent_points() == 2, "2 points left")

	# One big gain crosses levels 3, 4, 5 (300/600/1000 thresholds).
	level_ups.clear()
	check(p.gain_xp(900) == 900 and p.level() == 5, "1000 XP is level 5")
	check(level_ups == [3, 4, 5], "level_up per level in order")
	check(p.unspent_points() == 11, "12 earned, 1 spent")

	# Save/load round-trip, then corrupt loads leave state untouched.
	check(p.save("user://levelup_test.cfg") == OK, "save ok")
	var q = load("res://levelup.gd").new()
	check(q.load_from("user://levelup_test.cfg") == OK, "load ok")
	check(q.total_xp == 1000 and q.level() == 5 and q.attack() == 19,
		"round-trip state")
	check(q.load_from("user://levelup_missing.cfg") == ERR_FILE_NOT_FOUND,
		"missing file")
	var bad := ConfigFile.new()
	bad.set_value("progress", "total_xp", 100)  # level 2: 3 points earned
	bad.set_value("spent", "attack", 99)  # more spent than earned
	bad.save("user://levelup_test.cfg")
	check(q.load_from("user://levelup_test.cfg") == ERR_INVALID_DATA,
		"overspent load refused")
	check(q.total_xp == 1000 and q.level() == 5, "refused load unchanged")
	DirAccess.remove_absolute("user://levelup_test.cfg")

	# Cap: excess past the level-20 threshold is discarded.
	var cap_xp: int = p.xp_for_level(20)
	check(cap_xp == 19000, "level 20 threshold 19000")
	check(p.gain_xp(999999) == cap_xp - 1000, "gain clamps at cap")
	check(p.is_max_level() and p.xp_to_next() == 0, "max level")
	check(p.fraction() == 1.0, "fraction 1 at cap")
	check(p.gain_xp(100) == 0, "no XP past cap")

	# Demo scene: X press gains 40 via the InputMap action.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var before: int = scene.progress.total_xp
	var press := InputEventKey.new()
	press.physical_keycode = KEY_X
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.progress.total_xp == before + 40, "X gains 40 XP")
	if FileAccess.file_exists("user://levelup.cfg"):
		DirAccess.remove_absolute("user://levelup.cfg")

	if failures.is_empty():
		print("SAMPLE_LEVELUP_PASS")
		quit(0)
	else:
		print("SAMPLE_LEVELUP_FAIL ", failures)
		quit(1)
