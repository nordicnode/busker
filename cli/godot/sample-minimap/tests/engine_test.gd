extends SceneTree
## Headless minimap test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_MINIMAP_PASS, exit 0. Main processing is
## disabled and positions are set directly, so mapping
## assertions are deterministic; _draw output (colours,
## pinning look) is not asserted headless.

const Minimap := preload("res://minimap.gd")

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap defaults.
	for action in ["jump", "toggle_minimap_mode",
			"toggle_minimap"]:
		_check(InputMap.has_action(action), "action " + action)
	var mode_events := InputMap.action_get_events(
		"toggle_minimap_mode")
	_check(mode_events.size() == 1
		and mode_events[0] is InputEventKey
		and mode_events[0].physical_keycode == KEY_M,
		"toggle_minimap_mode = physical M")
	var hide_events := InputMap.action_get_events(
		"toggle_minimap")
	_check(hide_events.size() == 1
		and hide_events[0] is InputEventKey
		and hide_events[0].physical_keycode == KEY_N,
		"toggle_minimap = physical N")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	main.set_physics_process(false)
	main.set_process(false)
	var minimap = main.get_node("HUD/Minimap")

	# Demo markers registered; map is 288x54.
	_check(minimap.marker_count() == 4, "four demo markers")
	for id in ["coin1", "coin2", "enemy", "goal"]:
		_check(minimap.has_marker(id), "marker " + id)
	_check(minimap.size == Vector2(288, 54),
		"minimap size 288x54")
	_check(minimap.mode == Minimap.Mode.FULL, "starts FULL")

	# Static mapping: corners, centre, edge pinning, inverse.
	var world: Rect2 = Rect2(0, 0, 3456, 648)
	var map_size: Vector2 = Vector2(288, 54)
	_check(Minimap.world_to_map(Vector2.ZERO, world, map_size)
		== Vector2.ZERO, "origin maps to origin")
	_check(Minimap.world_to_map(Vector2(3456, 648), world,
		map_size) == map_size, "far corner maps to far corner")
	_check(Minimap.world_to_map(Vector2(1728, 324), world,
		map_size) == Vector2(144, 27), "centre maps to centre")
	_check(Minimap.world_to_map(Vector2(9999, -50), world,
		map_size) == Vector2(288, 0), "outside pins to edge")
	_check(Minimap.map_to_world(Vector2(144, 27), world,
		map_size) == Vector2(1728, 324), "inverse of centre")

	# FULL mode: player and goal positions on the map.
	_check(minimap.set_player_position(Vector2(1728, 324)) == OK,
		"set player centre ok")
	_check(minimap.to_map(minimap.player_position())
		== Vector2(144, 27), "player dot at map centre")
	_check(is_equal_approx(
		minimap.to_map(minimap.marker_position("goal")).x,
		275.0), "goal near right edge in FULL")
	_check(minimap.effective_bounds() == world,
		"FULL bounds are the world")

	# FOLLOW mode: window centres/clamps, goal pins to edge.
	var changed := [0]
	minimap.mode_changed.connect(
		func(_mode: int) -> void: changed[0] += 1)
	_check(minimap.set_mode(Minimap.Mode.FOLLOW) == OK,
		"set FOLLOW ok")
	_check(changed[0] == 1, "mode_changed emitted once")
	_check(minimap.set_mode(Minimap.Mode.FOLLOW) == OK,
		"same mode no-op ok")
	_check(changed[0] == 1, "no-op emitted nothing")
	_check(minimap.set_player_position(Vector2(100, 536)) == OK,
		"set player left ok")
	_check(minimap.effective_bounds()
		== Rect2(0, 428, 1152, 216),
		"FOLLOW window clamped at left edge")
	_check(is_equal_approx(
		minimap.to_map(minimap.marker_position("goal")).x,
		288.0), "off-window goal pins to right edge")
	_check(minimap.set_player_position(Vector2(1728, 536)) == OK,
		"set player mid ok")
	_check(minimap.effective_bounds().position.x == 1152.0,
		"FOLLOW window slides with player")
	_check(is_equal_approx(
		minimap.to_map(minimap.player_position()).x, 144.0),
		"player centred in FOLLOW window")

	# Refusals change nothing.
	_check(minimap.set_mode(7) == ERR_INVALID_PARAMETER,
		"invalid mode refused")
	_check(minimap.mode == Minimap.Mode.FOLLOW,
		"mode unchanged after refusal")
	_check(minimap.add_marker("", Vector2.ZERO)
		== ERR_INVALID_PARAMETER, "empty id refused")
	_check(minimap.add_marker("goal", Vector2.ZERO)
		== ERR_ALREADY_IN_USE, "duplicate id refused")
	_check(minimap.add_marker("new", Vector2(NAN, 0))
		== ERR_INVALID_PARAMETER, "NaN marker refused")
	_check(minimap.move_marker("nope", Vector2.ZERO)
		== ERR_DOES_NOT_EXIST, "move unknown refused")
	_check(minimap.remove_marker("nope")
		== ERR_DOES_NOT_EXIST, "remove unknown refused")
	_check(minimap.set_player_position(Vector2(NAN, 0))
		== ERR_INVALID_PARAMETER, "NaN player refused")
	_check(minimap.player_position() == Vector2(1728, 536),
		"player unchanged after refusals")
	_check(minimap.set_follow_range(0)
		== ERR_INVALID_PARAMETER, "zero range refused")
	_check(minimap.set_viewport_rect(Rect2(0, 0, 0, 648))
		== ERR_INVALID_PARAMETER, "empty viewport refused")
	_check(minimap.marker_count() == 4,
		"marker count unchanged after refusals")

	# Marker lifecycle + viewport + range clamp.
	_check(minimap.add_marker("extra", Vector2(576, 536),
		Color.WHITE) == OK, "add extra ok")
	_check(minimap.move_marker("extra", Vector2(600, 536)) == OK,
		"move extra ok")
	_check(minimap.remove_marker("extra") == OK,
		"remove extra ok")
	_check(minimap.set_viewport_rect(Rect2(1152, 0, 1152, 648))
		== OK, "set viewport ok")
	_check(minimap.set_follow_range(10) == OK,
		"tiny range accepted")
	_check(is_equal_approx(minimap.follow_range, 144.0),
		"tiny range clamped to minimum")
	_check(minimap.set_mode(Minimap.Mode.FULL) == OK,
		"back to FULL ok")

	main.queue_free()
	if _failures.is_empty():
		print("SAMPLE_MINIMAP_PASS")
		quit(0)
	else:
		printerr("SAMPLE_MINIMAP_FAIL ", _failures.size())
		quit(1)
