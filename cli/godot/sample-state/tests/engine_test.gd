extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on the authoring
## VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_STATE_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap binding: jump = physical Space.
	check(InputMap.has_action("jump"), "jump action exists")
	var bound := false
	for event in InputMap.action_get_events("jump"):
		if event is InputEventKey and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "jump bound to physical Space")

	# Core logic.
	var m = load("res://state_machine.gd").new()
	root.add_child(m)
	check(m.current_state == "idle", "starts idle")
	check(m.change_state("run") == ERR_UNAVAILABLE,
		"idle->run refused")
	check(m.current_state == "idle", "refusal changed nothing")
	check(m.change_state("fly") == ERR_INVALID_PARAMETER,
		"unknown state refused")
	check(m.change_state("idle") == OK, "same state no-op OK")
	check(m.history.size() == 1, "no-op adds no history")
	check(m.change_state("walk") == OK, "idle->walk")
	check(m.change_state("run") == OK, "walk->run")
	check(m.change_state("jump") == OK, "run->jump")
	check(m.change_state("walk") == OK, "jump lands to walk")
	check(m.previous_state == "jump", "previous tracked")
	check(m.history == ["idle", "walk", "run", "jump", "walk"],
		"history exact")

	# Scene + real InputMap jump.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var press := InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.get_node("StateMachine").current_state == "jump",
		"Space jumps via InputMap")

	if failures.is_empty():
		print("SAMPLE_STATE_PASS")
		quit(0)
	else:
		print("SAMPLE_STATE_FAIL ", failures)
		quit(1)
