extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_WEATHER_EFFECTS_PASS, exit 0.
## Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func near(a: float, b: float) -> bool:
	return absf(a - b) < 0.001


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("toggle_shelter"),
		"toggle_shelter exists")
	var bound := false
	for event in InputMap.action_get_events(
			"toggle_shelter"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "toggle_shelter bound to Space")

	var fx = load("res://weather_effects.gd").new()
	fx.condition_changed.connect(
		func(a: String, b: String) -> void:
			log.append("cond:%s>%s" % [a, b]))
	fx.stage_changed.connect(
		func(meter: String, stage: String) -> void:
			log.append("stage:%s:%s" % [meter, stage]))
	check(fx.condition() == "clear"
		and fx.gold() == 120
		and near(fx.movement_factor(), 1.0)
		and near(fx.visibility_radius(200.0), 200.0)
		and fx.visibility_radius(0.0) == -1.0,
		"starts clear with no effects")

	# Refusals change nothing.
	check(fx.set_condition("hail")
		== ERR_INVALID_PARAMETER, "unknown condition")
	check(fx.set_condition("rain", 1.5)
		== ERR_INVALID_PARAMETER, "intensity range")
	check(fx.advance(0.0) == ERR_INVALID_PARAMETER,
		"zero advance")
	check(fx.advance(241.0) == ERR_INVALID_PARAMETER,
		"advance cap")
	check(fx.buy("parka") == ERR_INVALID_PARAMETER,
		"unknown gear")
	check(fx.equip("coat") == ERR_UNAVAILABLE,
		"equip unowned")
	check(fx.condition() == "clear"
		and fx.gold() == 120 and log.is_empty(),
		"refusals unchanged")

	# Rain soaks; modifiers apply.
	check(fx.set_condition("rain") == OK, "rain")
	check(log.has("cond:clear>rain"),
		"condition signal")
	fx.advance(10.0)
	check(near(fx.wetness(), 40.0)
		and fx.chill() > 8.0 and fx.chill() < 12.0
		and near(fx.visibility_factor(), 0.7)
		and near(fx.detection_factor(), 0.8)
		and near(fx.fire_factor(), 0.3)
		and near(fx.crop_factor(), 1.5)
		and near(fx.slip(), 0.2)
		and near(fx.movement_factor(), 0.95 * 0.9)
		and log.has("stage:wetness:damp"),
		"rain effects")

	# Shelter cuts exposure, doubles drying.
	fx.reset()
	fx.set_condition("storm")
	fx.set_sheltered(true)
	fx.advance(10.0)
	check(near(fx.wetness(), 8.0)
		and near(fx.minutes_in("storm"), 0.0),
		"shelter exposure")
	fx.set_condition("clear")
	fx.advance(2.0)
	check(near(fx.wetness(), 0.0), "sheltered drying")

	# Gear resistance stacks multiplicatively.
	fx.reset()
	check(fx.buy("umbrella") == OK
		and fx.buy("coat") == OK
		and fx.gold() == 0
		and fx.buy("boots") == ERR_UNAVAILABLE,
		"gear economy")
	fx.equip("umbrella")
	fx.equip("coat")
	fx.set_condition("rain")
	fx.advance(10.0)
	check(near(fx.wetness(), 5.6), "gear stacking")

	# Blizzard: hypothermia, health, visibility.
	fx.reset()
	fx.set_condition("blizzard")
	fx.advance(30.0)
	check(fx.chill_stage() == "hypothermic"
		and fx.hypothermia_count() == 1
		and fx.health() < 100.0
		and fx.is_dangerous()
		and near(fx.visibility_radius(400.0), 100.0)
		and near(fx.projectile_drift(), 45.0),
		"blizzard danger")
	fx.set_condition("clear")
	fx.set_sheltered(true)
	fx.advance(60.0)
	check(near(fx.chill(), 0.0)
		and fx.hypothermia_count() == 1,
		"sheltered recovery")

	# Heatwave: heatstroke, fire spreads faster.
	fx.reset()
	fx.set_condition("heatwave")
	fx.advance(30.0)
	check(fx.heat_stage() == "heatstroke"
		and fx.heatstroke_count() == 1
		and near(fx.fire_factor(), 1.8),
		"heatwave danger")

	# Save / load round-trip, corrupt, missing.
	var path := "user://weather_effects_test.cfg"
	check(fx.save_effects(path) == OK, "save")
	var other = load("res://weather_effects.gd").new()
	check(other.load_effects(path) == OK
		and other.condition() == "heatwave"
		and near(other.heat_stress(),
			fx.heat_stress())
		and other.heatstroke_count() == 1,
		"load round-trip")
	var cfg := ConfigFile.new()
	cfg.load(path)
	cfg.set_value("weather_effects", "wetness", 101.0)
	cfg.save(path)
	check(other.load_effects(path)
		== ERR_INVALID_DATA
		and other.condition() == "heatwave",
		"corrupt refused untouched")
	DirAccess.remove_absolute(
		ProjectSettings.globalize_path(path))
	check(other.load_effects(path)
		== ERR_FILE_NOT_FOUND, "missing save")

	# Demo scene: real Space press toggles shelter.
	var demo_path := "user://weather_effects.cfg"
	DirAccess.remove_absolute(
		ProjectSettings.globalize_path(demo_path))
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	var press := InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	var status: Label = scene.get_node("Status")
	check(status.text.contains("sheltered"),
		"Space shelters in demo")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_WEATHER_EFFECTS_PASS")
		quit(0)
	else:
		print("SAMPLE_WEATHER_EFFECTS_FAIL ",
			failures.size())
		quit(1)
