extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_HEALTH_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var died_count := 0


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("hurt"), "hurt action exists")
	var bound := false
	for event in InputMap.action_get_events("hurt"):
		if event is InputEventKey and event.physical_keycode == KEY_H:
			bound = true
	check(bound, "hurt bound to physical H")

	var h = load("res://health.gd").new(100)
	h.died.connect(func() -> void: died_count += 1)
	check(h.take_damage(30) == 30 and h.current == 70, "damage 30")
	h.invulnerable = true
	check(h.take_damage(50) == 0 and h.current == 70, "invulnerable blocks")
	h.invulnerable = false
	check(h.heal(999) == 30 and h.current == 100, "heal clamps")
	check(h.take_damage(999) == 100 and h.is_dead(), "lethal clamps, dead")
	check(died_count == 1, "died once")
	check(h.take_damage(10) == 0 and died_count == 1, "no re-die")
	check(h.heal(50) == 0 and h.is_dead(), "heal does not revive")
	check(h.revive(50) and h.current == 50, "revive 50")
	check(not h.revive(50), "revive alive refused")

	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var press := InputEventKey.new()
	press.physical_keycode = KEY_H
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.health.current == 75, "H hurts via InputMap")

	if failures.is_empty():
		print("SAMPLE_HEALTH_PASS")
		quit(0)
	else:
		print("SAMPLE_HEALTH_FAIL ", failures)
		quit(1)
