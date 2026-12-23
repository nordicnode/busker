extends SceneTree
## Headless camera-follow test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_CAMERA_PASS, exit 0. Steps update_camera with
## fixed deltas (rig/main processing disabled) so smoothing,
## deadzone, limits and shake assertions are deterministic.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap defaults.
	for action in ["jump", "shake", "toggle_smoothing",
			"zoom_out", "zoom_in"]:
		_check(InputMap.has_action(action), "action " + action)
	var shake_events := InputMap.action_get_events("shake")
	_check(shake_events.size() == 1
		and shake_events[0] is InputEventKey
		and shake_events[0].physical_keycode == KEY_S,
		"shake = physical S")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	var rig = main.get_node("CameraRig")
	var player: CharacterBody2D = main.get_node("Player")
	rig.set_process(false)
	main.set_physics_process(false)
	main.set_process(false)

	# Snap at spawn is clamped by the left world limit.
	_check(rig.enabled, "camera enabled")
	_check(rig.target == player, "rig targets player")
	_check(rig.position == Vector2(576, 324),
		"snap clamped to left limit")

	# Null target refused, old target kept.
	_check(rig.set_target(null) == ERR_INVALID_PARAMETER,
		"null target refused")
	_check(rig.target == player, "null target changed nothing")

	# Lookahead: velocity 300 -> desired x = pos + 105.
	player.global_position = Vector2(1500, 536)
	player.velocity = Vector2(300, 0)
	_check(is_equal_approx(rig.desired_position().x, 1605.0),
		"lookahead from velocity")
	player.velocity = Vector2.ZERO
	_check(is_equal_approx(rig.desired_position().x, 1500.0),
		"no lookahead at rest")

	# Deadzone: small move, smoothing off, camera stays put.
	rig.smoothing_enabled = false
	rig.position = Vector2(1000, 324)
	player.global_position = Vector2(1030, 536)
	rig.update_camera(0.016)
	_check(is_equal_approx(rig.position.x, 1000.0),
		"deadzone holds camera")

	# Beyond deadzone, smoothing off: lands on deadzone edge.
	player.global_position = Vector2(2000, 536)
	rig.update_camera(0.016)
	_check(is_equal_approx(rig.position.x, 1936.0),
		"instant follow to deadzone edge")

	# Smoothing on: converges monotonically, no overshoot.
	rig.smoothing_enabled = true
	rig.position = Vector2(1000, 324)
	var previous: float = rig.position.x
	var monotonic: bool = true
	for i in 240:
		rig.update_camera(1.0 / 60.0)
		if rig.position.x < previous or rig.position.x > 1936.0:
			monotonic = false
		previous = rig.position.x
	_check(monotonic, "smoothing monotonic, no overshoot")
	_check(absf(rig.position.x - 1936.0) < 1.0,
		"smoothing converges to goal")

	# Right limit: snap near the far wall clamps the centre.
	player.global_position = Vector2(3400, 536)
	_check(rig.snap_to_target() == OK, "snap ok")
	_check(rig.position == Vector2(2880, 324),
		"snap clamped to right limit")

	# Zoom clamps; invalid zoom refused, level unchanged.
	_check(rig.set_zoom_level(10.0) == OK, "zoom set ok")
	_check(is_equal_approx(rig.zoom_level, 2.0), "zoom clamped high")
	_check(rig.set_zoom_level(0.0) == ERR_INVALID_PARAMETER,
		"zero zoom refused")
	_check(rig.set_zoom_level(NAN) == ERR_INVALID_PARAMETER,
		"NaN zoom refused")
	_check(is_equal_approx(rig.zoom_level, 2.0),
		"refused zoom changed nothing")
	_check(rig.set_zoom_level(1.0) == OK, "zoom reset ok")

	# Shake: trauma clamps, refusals change nothing, decays
	# to zero offset with shake_finished exactly once.
	var finished := [0]
	rig.shake_finished.connect(func() -> void: finished[0] += 1)
	_check(rig.add_trauma(0.0) == ERR_INVALID_PARAMETER,
		"zero trauma refused")
	_check(rig.add_trauma(-1.0) == ERR_INVALID_PARAMETER,
		"negative trauma refused")
	_check(rig.trauma == 0.0, "refused trauma changed nothing")
	_check(rig.add_trauma(0.6) == OK, "trauma added")
	_check(rig.add_trauma(0.6) == OK, "trauma added again")
	_check(is_equal_approx(rig.trauma, 1.0), "trauma clamped to 1")
	rig.update_camera(0.016)
	_check(rig.offset != Vector2.ZERO, "shake offset applied")
	for i in 120:
		rig.update_camera(0.016)
	_check(rig.trauma == 0.0, "trauma decayed to zero")
	_check(rig.offset == Vector2.ZERO, "offset back to zero")
	_check(finished[0] == 1, "shake_finished emitted once")

	main.queue_free()
	if _failures.is_empty():
		print("SAMPLE_CAMERA_PASS")
		quit(0)
	else:
		printerr("SAMPLE_CAMERA_FAIL ", _failures.size())
		quit(1)
