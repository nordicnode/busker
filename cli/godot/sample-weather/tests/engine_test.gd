extends SceneTree
## Headless weather test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_WEATHER_PASS, exit 0. Main/rig processing
## disabled and advance() stepped with fixed deltas, so
## blending, auto-cycle and lightning assertions are
## deterministic; particle emitting/amount and overlay
## alphas are asserted as node state, not rendered pixels.
## Whether CPUParticles2D advances under the headless dummy
## renderer is not asserted here.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _near(a: float, b: float) -> bool:
	return absf(a - b) < 0.001


func _init() -> void:
	_run()


func _run() -> void:
	for action in ["jump", "cycle_weather", "toggle_auto"]:
		_check(InputMap.has_action(action), "action " + action)
	var cycle_events := InputMap.action_get_events(
		"cycle_weather")
	_check(cycle_events.size() == 1
		and cycle_events[0] is InputEventKey
		and cycle_events[0].physical_keycode == KEY_W,
		"cycle_weather = physical W")
	var auto_events := InputMap.action_get_events("toggle_auto")
	_check(auto_events.size() == 1
		and auto_events[0] is InputEventKey
		and auto_events[0].physical_keycode == KEY_T,
		"toggle_auto = physical T")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	var rig = main.get_node("Weather")
	main.set_physics_process(false)
	main.set_process(false)
	rig.set_process(false)
	var rain: CPUParticles2D = rig.get_node("Rain")
	var snow: CPUParticles2D = rig.get_node("Snow")
	_check(rig.get_child_count() == 11,
		"rain + snow + 6 clouds + 3 overlays built")

	var changes: Array = []
	var finished: Array = []
	var strikes: Array = []
	rig.weather_changed.connect(
		func(from_state, to_state):
			changes.append([from_state, to_state]))
	rig.transition_finished.connect(
		func(state): finished.append(state))
	rig.lightning_struck.connect(
		func(count): strikes.append(count))

	# Starts clear, nothing falling.
	_check(rig.state == "clear", "starts clear")
	_check(_near(rig.param("cloud_cover"), 0.05),
		"clear cloud cover")
	_check(_near(rig.param("precipitation"), 0.0),
		"clear precipitation")
	_check(rig.precipitation_kind() == "none", "clear kind")
	_check(not rig.is_precipitating(), "clear not falling")
	_check(not rain.emitting and not snow.emitting,
		"emitters idle when clear")
	_check(is_nan(rig.param("humidity")),
		"unknown param is NAN")

	# Blend to rain over 2 s: halfway values exact.
	_check(rig.set_weather("rain", 2.0) == OK, "set rain")
	_check(changes == [["clear", "rain"]],
		"weather_changed once")
	_check(rig.is_transitioning(), "transitioning to rain")
	_check(rig.precipitation_kind() == "rain",
		"kind follows target at switch")
	rig.advance(1.0)
	# Speed is range/transition (0.5/s): a 0.6 swing is
	# most of the way there at half time.
	_check(_near(rig.param("precipitation"), 0.5),
		"precip at half time 0.5")
	_check(_near(rig.param("cloud_cover"), 0.55),
		"cloud at half time 0.55")
	_check(_near(rig.param("wind"), 0.45),
		"wind (range 2) arrives early")
	_check(rain.emitting and rain.amount == 200,
		"rain emitter follows blended precip")
	_check(finished.is_empty(), "not finished halfway")
	rig.advance(1.0)
	_check(not rig.is_transitioning(), "rain transition done")
	_check(finished == ["rain"], "transition_finished once")
	_check(_near(rig.param("precipitation"), 0.6),
		"rain precip target")
	_check(_near(rig.param("darkness"), 0.45),
		"rain darkness target")
	_check(rig.is_precipitating(), "raining")

	# Same state is a silent no-op.
	_check(rig.set_weather("rain", 2.0) == OK, "re-set rain")
	_check(changes.size() == 1 and finished.size() == 1,
		"same-state emits nothing")

	# Snap to storm; deterministic lightning.
	_check(rig.set_weather("storm", 0.0) == OK, "snap storm")
	_check(finished == ["rain", "storm"],
		"snap finishes immediately")
	_check(_near(rig.param("precipitation"), 1.0),
		"storm precip target")
	rig.advance(1.9)
	_check(strikes.is_empty(), "no strike before 2 s")
	rig.advance(0.2)
	_check(strikes == [1], "first strike at 2 s")
	_check(_near(rig.flash_alpha, 1.0), "flash full")
	rig.advance(0.1)
	_check(_near(rig.flash_alpha, 0.6), "flash decays 4/s")
	rig.advance(3.3)
	_check(strikes == [1, 2],
		"second strike after 3.37 s interval")

	# Snow uses the other emitter; clear stops both.
	_check(rig.set_weather("snow", 0.0) == OK, "snap snow")
	_check(rig.precipitation_kind() == "snow", "snow kind")
	_check(snow.emitting and not rain.emitting,
		"snow emitter only")
	_check(snow.amount == 150, "snow amount")
	_check(rig.set_weather("clear", 0.0) == OK, "snap clear")
	_check(not rain.emitting and not snow.emitting,
		"emitters stop when clear")
	_check(_near(rig.param("wind"), 0.1), "clear wind")

	# Cycle walks the state list in order, wrapping.
	_check(rig.cycle_weather(0.0) == OK
		and rig.state == "cloudy", "cycle to cloudy")

	# Auto-cycle advances one state per interval.
	_check(rig.set_auto_cycle(true, 5.0) == OK, "auto on")
	rig.advance(5.0)
	_check(rig.state == "rain", "auto advanced to rain")
	rig.advance(5.0)
	_check(rig.state == "storm", "auto advanced to storm")
	_check(rig.set_auto_cycle(false) == OK, "auto off")
	rig.advance(30.0)
	_check(rig.state == "storm", "auto off holds state")

	# Refusals change nothing.
	var before: float = rig.param("precipitation")
	_check(rig.set_weather("hail") == ERR_INVALID_PARAMETER,
		"unknown state refused")
	_check(rig.set_weather("rain", -1.0)
		== ERR_INVALID_PARAMETER, "negative transition refused")
	_check(rig.set_weather("rain", 61.0)
		== ERR_INVALID_PARAMETER, "long transition refused")
	_check(rig.set_weather("rain", NAN)
		== ERR_INVALID_PARAMETER, "NaN transition refused")
	_check(rig.set_auto_cycle(true, 0.0)
		== ERR_INVALID_PARAMETER, "zero auto interval refused")
	_check(rig.advance(-1.0) == ERR_INVALID_PARAMETER,
		"negative advance refused")
	_check(rig.advance(NAN) == ERR_INVALID_PARAMETER,
		"NaN advance refused")
	_check(rig.state == "storm", "refusals left state")
	_check(_near(rig.param("precipitation"), before),
		"refusals left params")
	_check(not rig.auto_cycle, "refusals left auto off")

	main.queue_free()
	if _failures.is_empty():
		print("SAMPLE_WEATHER_PASS")
		quit(0)
	else:
		printerr("SAMPLE_WEATHER_FAIL ", _failures.size())
		quit(1)
