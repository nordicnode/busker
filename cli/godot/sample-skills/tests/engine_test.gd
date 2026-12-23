extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_SKILLS_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var unlocks: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("grant_point"), "grant_point action exists")
	var bound := false
	for event in InputMap.action_get_events("grant_point"):
		if event is InputEventKey and event.physical_keycode == KEY_G:
			bound = true
	check(bound, "grant_point bound to physical G")

	var t = load("res://skills.gd").new()
	t.skill_unlocked.connect(func(id: String, rank: int) -> void:
		unlocks.append([id, rank]))
	check(t.available_points() == 6, "starts with 6 points")
	check(t.unlockable() == ["power", "spark", "dash"],
		"branch roots unlockable")
	check(t.unlock_blocker("fireball") == "prerequisite",
		"fireball gated by spark rank")
	check(t.unlock("fireball") == ERR_UNAVAILABLE, "gated unlock refused")
	check(t.unlock("luck") == ERR_INVALID_PARAMETER, "unknown refused")
	check(t.spent_points() == 0 and unlocks.is_empty(),
		"refusals change nothing")

	check(t.unlock("spark") == OK, "spark rank 1")
	check(t.unlock_blocker("fireball") == "prerequisite",
		"spark 1 not enough for fireball")
	check(t.unlock("spark") == OK, "spark rank 2")
	check(t.unlock("fireball") == OK, "fireball after spark 2")
	check(t.spent_points() == 4 and t.available_points() == 2,
		"costs deducted")
	check(unlocks == [["spark", 1], ["spark", 2], ["fireball", 1]],
		"unlock signals in order")

	# Refund guard: spark 2 is load-bearing for fireball.
	check(t.refund_skill("spark") == ERR_UNAVAILABLE,
		"refund breaking prerequisite refused")
	check(t.rank("spark") == 2, "refused refund unchanged")
	check(t.refund_skill("fireball") == OK, "refund dependent first")
	check(t.refund_skill("spark") == OK, "then refund prerequisite")
	check(t.available_points() == 5, "refund returns cost")

	# Points gate and grant.
	check(t.unlock("power") == OK, "power rank 1")
	check(t.unlock("cleave") == OK, "cleave after power")
	check(t.available_points() == 2, "2 points left")
	check(t.unlock_blocker("whirlwind") == "points",
		"whirlwind costs 3")
	check(t.grant_points(0) == 0 and t.grant_points(-1) == 0,
		"non-positive grant refused")
	check(t.grant_points(1) == 1, "grant 1")
	check(t.unlock("whirlwind") == OK, "whirlwind with 3 points")
	check(t.damage_bonus() == 13, "damage bonus 2+3+8")
	check(t.unlock_blocker("whirlwind") == "maxed", "whirlwind maxed")

	# Save/load round-trip, then corrupt loads leave state untouched.
	check(t.save("user://skills_test.cfg") == OK, "save ok")
	var q = load("res://skills.gd").new()
	check(q.load_from("user://skills_test.cfg") == OK, "load ok")
	check(q.rank("whirlwind") == 1 and q.total_points == 7,
		"round-trip state")
	check(q.load_from("user://skills_missing.cfg") == ERR_FILE_NOT_FOUND,
		"missing file")
	var bad := ConfigFile.new()
	bad.set_value("points", "total", 9)
	bad.set_value("ranks", "cleave", 1)  # power prerequisite unmet
	bad.save("user://skills_test.cfg")
	check(q.load_from("user://skills_test.cfg") == ERR_INVALID_DATA,
		"prerequisite-less load refused")
	check(q.rank("whirlwind") == 1, "refused load unchanged")
	DirAccess.remove_absolute("user://skills_test.cfg")

	# Respec refunds everything, keeps total.
	check(t.respec() == 7, "respec refunds spent")
	check(t.available_points() == 7 and t.spent_points() == 0,
		"all points back")
	check(t.respec() == 0, "second respec no-op")

	# Demo scene: G press grants a point via the InputMap action.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var before: int = scene.tree.total_points
	var press := InputEventKey.new()
	press.physical_keycode = KEY_G
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.tree.total_points == before + 1, "G grants a point")
	if FileAccess.file_exists("user://skills.cfg"):
		DirAccess.remove_absolute("user://skills.cfg")

	if failures.is_empty():
		print("SAMPLE_SKILLS_PASS")
		quit(0)
	else:
		print("SAMPLE_SKILLS_FAIL ", failures)
		quit(1)
