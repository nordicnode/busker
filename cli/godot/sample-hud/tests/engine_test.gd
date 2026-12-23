extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_HUD_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []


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

	var hud = load("res://hud.gd").new()
	root.add_child(hud)
	await process_frame
	check(not hud.set_health(100, 100), "unchanged refused")
	check(hud.set_health(40, 100), "damage accepted")
	check(is_equal_approx(hud.fraction(), 0.4), "fraction 0.4")
	check(hud.bar_color(0.4) == Color(0.9, 0.7, 0.2), "amber at 40%")
	check(hud.bar_color(0.2) == Color(0.85, 0.2, 0.2), "red at 20%")
	hud._process(0.1)
	check(hud.displayed_fraction < 1.0, "fill animates down")
	check(hud.ghost_fraction > hud.displayed_fraction, "ghost lags")
	check(hud.set_health(90, 100), "heal accepted")
	check(is_equal_approx(hud.ghost_fraction, 0.9), "ghost snaps on heal")
	check(hud.set_health(999, 100) and hud.current == 100, "clamp over max")
	check(hud.set_health(-5, 100) and hud.current == 0, "clamp under zero")
	check(hud.pulse_alpha() == 1.0, "no pulse when dead")
	hud.queue_free()

	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var press := InputEventKey.new()
	press.physical_keycode = KEY_H
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.current == 85, "H hurts via InputMap")
	check(scene.hud.current == 85, "HUD follows scene health")

	if failures.is_empty():
		print("SAMPLE_HUD_PASS")
		quit(0)
	else:
		print("SAMPLE_HUD_FAIL ", failures)
		quit(1)
