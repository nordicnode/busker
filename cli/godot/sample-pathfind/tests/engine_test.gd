extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_PATHFIND_PASS, exit 0. Report verbatim output.
## No input injection: demo methods are called directly.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _path_of(result: Dictionary) -> Array:
	var cells: Array = result.get("path", [])
	return cells


func _run() -> void:
	check(InputMap.has_action("pathfind"), "pathfind action exists")
	var bound := false
	for event in InputMap.action_get_events("pathfind"):
		if event is InputEventKey and event.physical_keycode == KEY_P:
			bound = true
	check(bound, "pathfind bound to physical P")

	var g = load("res://pathfind.gd").new()
	check(g.setup(0, 5) == ERR_INVALID_PARAMETER, "zero width refused")
	check(g.setup(5, 65) == ERR_INVALID_PARAMETER, "oversize refused")
	check(g.setup(5, 5) == OK, "setup 5x5")
	check(g.set_cost(Vector2i(1, 1), 0) == ERR_INVALID_PARAMETER,
		"cost 0 refused")
	check(g.set_cost(Vector2i(9, 9), 2) == ERR_INVALID_PARAMETER,
		"out-of-bounds cost refused")
	check(g.cost_at(Vector2i(1, 1)) == 1, "refusals change nothing")
	check(g.cost_at(Vector2i(-1, 0)) == -1, "cost_at OOB is -1")
	check(g.is_blocked(Vector2i(-1, 0)), "is_blocked OOB is true")

	# Open grid: straight line, cost 4 steps x10.
	var r: Dictionary = g.find_path(Vector2i(0, 0), Vector2i(4, 0))
	check(bool(r["ok"]) and int(r["cost"]) == 40, "open cost 40")
	check(_path_of(r) == [Vector2i(0, 0), Vector2i(1, 0), Vector2i(2, 0),
		Vector2i(3, 0), Vector2i(4, 0)], "open path straight")
	# Deterministic tie-break + repeat-call determinism.
	var tie: Dictionary = g.find_path(Vector2i(0, 0), Vector2i(2, 2))
	check(_path_of(tie) == [Vector2i(0, 0), Vector2i(1, 0), Vector2i(2, 0),
		Vector2i(2, 1), Vector2i(2, 2)], "tie-break path exact")
	var again: Dictionary = g.find_path(Vector2i(0, 0), Vector2i(2, 2))
	check(_path_of(again) == _path_of(tie)
		and int(again["cost"]) == int(tie["cost"]), "repeat deterministic")
	# start == goal.
	var same: Dictionary = g.find_path(Vector2i(2, 2), Vector2i(2, 2))
	check(bool(same["ok"]) and int(same["cost"]) == 0
		and _path_of(same) == [Vector2i(2, 2)], "start equals goal")

	# Wall with a gap at the bottom: reroute through (2,4).
	for y in range(4):
		g.set_blocked(Vector2i(2, y), true)
	r = g.find_path(Vector2i(0, 2), Vector2i(4, 2))
	check(bool(r["ok"]) and int(r["cost"]) == 80, "wall reroute cost 80")
	check(_path_of(r).has(Vector2i(2, 4)), "reroute uses gap")
	# Seal the gap: unreachable, empty path, cost -1.
	g.set_blocked(Vector2i(2, 4), true)
	r = g.find_path(Vector2i(0, 2), Vector2i(4, 2))
	check(not bool(r["ok"]) and str(r["reason"]) == "unreachable"
		and _path_of(r).is_empty() and int(r["cost"]) == -1,
		"sealed is unreachable")
	# Dynamic unblock re-paths.
	g.set_blocked(Vector2i(2, 2), false)
	r = g.find_path(Vector2i(0, 2), Vector2i(4, 2))
	check(bool(r["ok"]) and int(r["cost"]) == 40, "unblock re-paths")
	# Refusal reasons.
	r = g.find_path(Vector2i(-1, 0), Vector2i(4, 2))
	check(str(r["reason"]) == "out_of_bounds", "OOB start refused")
	r = g.find_path(Vector2i(0, 2), Vector2i(2, 0))
	check(str(r["reason"]) == "blocked_endpoint", "blocked goal refused")

	# Weighted terrain: cost-9 row is avoided, detour cost 60.
	var w = load("res://pathfind.gd").new()
	w.setup(5, 3)
	for x in range(1, 4):
		w.set_cost(Vector2i(x, 1), 9)
	r = w.find_path(Vector2i(0, 1), Vector2i(4, 1))
	check(bool(r["ok"]) and int(r["cost"]) == 60, "weighted detour 60")
	check(not _path_of(r).has(Vector2i(2, 1)), "avoids cost-9 cells")

	# Diagonals + corner-cut rule.
	var d = load("res://pathfind.gd").new()
	d.setup(3, 3)
	d.set_diagonal(true)
	r = d.find_path(Vector2i(0, 0), Vector2i(2, 2))
	check(bool(r["ok"]) and int(r["cost"]) == 28, "diagonal cost 28")
	check(_path_of(r) == [Vector2i(0, 0), Vector2i(1, 1), Vector2i(2, 2)],
		"diagonal path exact")
	d.set_blocked(Vector2i(1, 0), true)
	r = d.find_path(Vector2i(0, 0), Vector2i(2, 2))
	check(bool(r["ok"]) and int(r["cost"]) == 34, "corner-cut reroute 34")
	check(not _path_of(r).has(Vector2i(1, 1)) or _path_of(r)[1] == Vector2i(0, 1),
		"no corner cut into centre")
	d.set_blocked(Vector2i(0, 1), true)
	r = d.find_path(Vector2i(0, 0), Vector2i(2, 2))
	check(not bool(r["ok"]) and str(r["reason"]) == "unreachable",
		"boxed start unreachable")

	# Demo scene: initial detour, gap toggle seals the wall.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	check(bool(scene.last_result["ok"])
		and int(scene.last_result["cost"]) == 130, "demo detour cost 130")
	scene.toggle_gap()
	check(not bool(scene.last_result["ok"])
		and str(scene.last_result["reason"]) == "unreachable",
		"demo gap blocked unreachable")
	scene.toggle_gap()
	check(bool(scene.last_result["ok"]), "demo gap reopened")

	if failures.is_empty():
		print("SAMPLE_PATHFIND_PASS")
		quit(0)
	else:
		print("SAMPLE_PATHFIND_FAIL ", failures)
		quit(1)
