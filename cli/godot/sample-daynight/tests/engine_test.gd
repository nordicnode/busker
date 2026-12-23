extends SceneTree
## Headless day/night test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_DAYNIGHT_PASS, exit 0. Main/rig processing
## disabled and advance() stepped with fixed deltas, so time
## assertions are deterministic; tint/sky colours, sun/moon
## positions and lamp energy are asserted as node state, not
## rendered pixels.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _color_near(a: Color, b: Color) -> bool:
	return absf(a.r - b.r) < 0.001 and absf(a.g - b.g) < 0.001 \
		and absf(a.b - b.b) < 0.001


func _init() -> void:
	_run()


func _run() -> void:
	# InputMap defaults.
	for action in ["jump", "advance_hour", "toggle_time",
			"cycle_speed"]:
		_check(InputMap.has_action(action), "action " + action)
	var hour_events := InputMap.action_get_events("advance_hour")
	_check(hour_events.size() == 1
		and hour_events[0] is InputEventKey
		and hour_events[0].physical_keycode == KEY_H,
		"advance_hour = physical H")
	var toggle_events := InputMap.action_get_events("toggle_time")
	_check(toggle_events.size() == 1
		and toggle_events[0] is InputEventKey
		and toggle_events[0].physical_keycode == KEY_T,
		"toggle_time = physical T")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	var rig = main.get_node("DayNight")
	main.set_physics_process(false)
	main.set_process(false)
	rig.set_process(false)
	var ambient: CanvasModulate = rig.get_node("Ambient")
	var sky: Polygon2D = rig.get_node("Sky")
	var sun: Polygon2D = rig.get_node("Sun")
	var moon: Polygon2D = rig.get_node("Moon")
	var stars: Node2D = rig.get_node("Stars")
	_check(stars.get_child_count() == 90, "90 stars generated")

	var phases: Array = []
	rig.phase_changed.connect(
		func(from_phase: String, to_phase: String) -> void:
			phases.append([from_phase, to_phase]))
	var day_events: Array = []
	rig.day_passed.connect(
		func(days: int) -> void: day_events.append(days))

	# Noon: full daylight, white tint, sun overhead, moon
	# hidden, stars invisible, lamp off.
	_check(rig.set_time(12.0) == OK, "set noon ok")
	_check(rig.phase() == "day", "noon phase day")
	_check(is_equal_approx(rig.daylight(), 1.0), "noon daylight 1")
	_check(_color_near(ambient.color, Color(1, 1, 1)),
		"noon ambient white")
	_check(_color_near(sky.color, Color(0.45, 0.75, 0.95)),
		"noon sky blue")
	_check(sun.visible and not moon.visible, "noon sun only")
	_check(sun.position.distance_to(Vector2(576, 120)) < 0.01,
		"noon sun overhead")
	_check(is_equal_approx(stars.modulate.a, 0.0),
		"noon stars invisible")
	main._update_hud()
	_check(is_equal_approx(main.get_node("LampLight").energy, 0.0),
		"noon lamp off")
	_check(rig.clock_text() == "12:00", "noon clock")

	# Midnight: night tint, moon overhead, sun hidden, stars
	# full, lamp full. Scrubbing there counts no day.
	_check(rig.set_time(0.0) == OK, "set midnight ok")
	_check(rig.phase() == "night", "midnight phase night")
	_check(is_equal_approx(rig.daylight(), 0.0),
		"midnight daylight 0")
	_check(_color_near(ambient.color, Color(0.16, 0.18, 0.32)),
		"midnight ambient night")
	_check(moon.visible and not sun.visible, "midnight moon only")
	_check(moon.position.distance_to(Vector2(576, 120)) < 0.01,
		"midnight moon overhead")
	_check(is_equal_approx(stars.modulate.a, 1.0),
		"midnight stars full")
	main._update_hud()
	_check(is_equal_approx(main.get_node("LampLight").energy, 1.4),
		"midnight lamp full")
	_check(rig.days_elapsed == 0, "scrub counts no day")

	# Dawn midpoint: half daylight, interpolated tint.
	_check(rig.set_time(6.0) == OK, "set 06:00 ok")
	_check(rig.phase() == "dawn", "06:00 phase dawn")
	_check(is_equal_approx(rig.daylight(), 0.5),
		"06:00 daylight half")
	_check(sun.visible, "06:00 sun risen")
	_check(sun.position.distance_to(Vector2(96, 560)) < 0.01,
		"06:00 sun at left horizon")
	_check(rig.set_time(5.75) == OK, "set 05:45 ok")
	_check(_color_near(ambient.color, Color(0.505, 0.40, 0.42)),
		"05:45 ambient halfway night to dawn")
	_check(rig.clock_text() == "05:45", "05:45 clock")

	# Phase signal fires once per change, in order.
	phases.clear()
	rig.set_time(12.0)
	rig.set_time(18.0)
	rig.set_time(18.5)
	rig.set_time(20.0)
	_check(phases == [["dawn", "day"], ["day", "dusk"],
		["dusk", "night"]], "phase_changed sequence")

	# Advance wraps over midnight and counts the day once.
	rig.set_time(23.0)
	_check(rig.advance(10.0) == OK, "advance ok")  # +2 h
	_check(is_equal_approx(rig.time_hours, 1.0),
		"advance wrapped to 01:00")
	_check(rig.days_elapsed == 1, "one day counted")
	_check(day_events == [1], "day_passed emitted once")

	# Pause freezes time; speed multiplies it.
	rig.set_paused(true)
	_check(rig.advance(60.0) == OK, "paused advance ok")
	_check(is_equal_approx(rig.time_hours, 1.0),
		"paused time frozen")
	rig.set_paused(false)
	_check(rig.set_speed(60.0) == OK, "set speed ok")
	_check(rig.advance(1.0) == OK, "fast advance ok")  # +12 h
	_check(is_equal_approx(rig.time_hours, 13.0),
		"60x advance moved 12 h")
	_check(rig.set_speed(1.0) == OK, "speed restored")

	# Refusals change nothing.
	rig.set_time(12.0)
	_check(rig.set_time(NAN) == ERR_INVALID_PARAMETER,
		"NaN set_time refused")
	_check(rig.advance(-1.0) == ERR_INVALID_PARAMETER,
		"negative advance refused")
	_check(rig.advance(INF) == ERR_INVALID_PARAMETER,
		"infinite advance refused")
	_check(rig.set_day_length(0.0) == ERR_INVALID_PARAMETER,
		"zero day length refused")
	_check(rig.set_speed(-1.0) == ERR_INVALID_PARAMETER,
		"negative speed refused")
	_check(rig.set_speed(101.0) == ERR_INVALID_PARAMETER,
		"speed over cap refused")
	_check(is_equal_approx(rig.time_hours, 12.0),
		"refusals left time unchanged")
	_check(is_equal_approx(rig.day_length_seconds, 120.0),
		"refusals left day length unchanged")
	_check(is_equal_approx(rig.speed, 1.0),
		"refusals left speed unchanged")

	main.queue_free()
	if _failures.is_empty():
		print("SAMPLE_DAYNIGHT_PASS")
		quit(0)
	else:
		printerr("SAMPLE_DAYNIGHT_FAIL ", _failures.size())
		quit(1)
