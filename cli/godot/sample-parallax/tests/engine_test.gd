extends SceneTree
## Headless parallax test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_PARALLAX_PASS, exit 0. Calls update_layers
## with fixed camera positions (main processing disabled) so
## offset assertions are deterministic; no rendering asserted.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap defaults.
	for action in ["jump", "toggle_parallax"]:
		_check(InputMap.has_action(action), "action " + action)
	var toggle_events := InputMap.action_get_events(
		"toggle_parallax")
	_check(toggle_events.size() == 1
		and toggle_events[0] is InputEventKey
		and toggle_events[0].physical_keycode == KEY_P,
		"toggle_parallax = physical P")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	var rig: Node2D = main.get_node("ParallaxRig")
	main.set_physics_process(false)
	main.set_process(false)
	var sky: Node2D = rig.get_node("Sky")
	var mountains: Node2D = rig.get_node("Mountains")
	var hills: Node2D = rig.get_node("Hills")
	var foreground: Node2D = rig.get_node("Foreground")

	# Four demo layers registered far to near.
	_check(rig.layer_count() == 4, "four layers registered")
	_check(is_equal_approx(rig.factor_of(sky), 0.1),
		"sky factor 0.1")
	_check(is_equal_approx(rig.factor_of(mountains), 0.3),
		"mountains factor 0.3")
	_check(is_equal_approx(rig.factor_of(hills), 0.6),
		"hills factor 0.6")
	_check(is_equal_approx(rig.factor_of(foreground), 1.2),
		"foreground factor 1.2")
	_check(sky.z_index < mountains.z_index
		and mountains.z_index < hills.z_index
		and hills.z_index < 0 and foreground.z_index > 0,
		"z order far to near")

	# At the reference camera every offset is zero.
	_check(rig.update_layers(Vector2(576, 324)) == OK,
		"update at reference ok")
	for layer in [sky, mountains, hills, foreground]:
		_check(layer.position == Vector2.ZERO,
			"zero offset at reference: " + layer.name)

	# Camera +1000: offset = 1000 * (1 - factor).
	_check(rig.update_layers(Vector2(1576, 324)) == OK,
		"update +1000 ok")
	_check(is_equal_approx(sky.position.x, 900.0),
		"sky offset 900")
	_check(is_equal_approx(mountains.position.x, 700.0),
		"mountains offset 700")
	_check(is_equal_approx(hills.position.x, 400.0),
		"hills offset 400")
	_check(is_equal_approx(foreground.position.x, -200.0),
		"foreground offset -200 (faster than world)")

	# Toggle off zeroes offsets; back on reapplies at the
	# last camera position.
	rig.set_parallax_enabled(false)
	for layer in [sky, mountains, hills, foreground]:
		_check(layer.position == Vector2.ZERO,
			"toggle off zeroes: " + layer.name)
	rig.set_parallax_enabled(true)
	_check(is_equal_approx(sky.position.x, 900.0),
		"toggle on restores sky offset")

	# Refusals change nothing.
	_check(rig.register_layer(null, 0.5)
		== ERR_INVALID_PARAMETER, "null layer refused")
	_check(rig.register_layer(sky, 0.5) == ERR_ALREADY_IN_USE,
		"duplicate layer refused")
	_check(is_equal_approx(rig.factor_of(sky), 0.1),
		"duplicate changed nothing")
	var extra := Node2D.new()
	_check(rig.register_layer(extra, -0.1)
		== ERR_INVALID_PARAMETER, "negative factor refused")
	_check(rig.register_layer(extra, NAN)
		== ERR_INVALID_PARAMETER, "NaN factor refused")
	_check(not rig.has_layer(extra), "refused layer not added")
	_check(rig.set_factor(extra, 0.5) == ERR_INVALID_PARAMETER,
		"unknown layer set_factor refused")
	_check(rig.update_layers(Vector2(NAN, 324))
		== ERR_INVALID_PARAMETER, "NaN camera refused")
	_check(is_equal_approx(sky.position.x, 900.0),
		"refusals left offsets unchanged")
	extra.free()

	# set_factor retunes live and signals once per change.
	var changed := [0]
	rig.factor_changed.connect(
		func(_layer: Node2D, _factor: float) -> void:
			changed[0] += 1)
	_check(rig.set_factor(hills, 0.5) == OK, "set_factor ok")
	_check(is_equal_approx(hills.position.x, 500.0),
		"hills offset after retune")
	_check(rig.set_factor(hills, 0.5) == OK,
		"same factor no-op ok")
	_check(changed[0] == 1, "factor_changed emitted once")
	_check(rig.set_factor(hills, 0.6) == OK, "factor restored")

	main.queue_free()
	if _failures.is_empty():
		print("SAMPLE_PARALLAX_PASS")
		quit(0)
	else:
		printerr("SAMPLE_PARALLAX_FAIL ", _failures.size())
		quit(1)
