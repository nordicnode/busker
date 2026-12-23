extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_GAMEPAD_PASS, exit 0. Report verbatim output.
## No real pad is assumed: the registry is fed synthetic ids.

var failures: Array[String] = []
var changes: Array = []
var active_log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("jump"), "jump exists")
	var space = false
	var button0 = false
	for event in InputMap.action_get_events("jump"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			space = true
		if event is InputEventJoypadButton \
				and event.button_index == JOY_BUTTON_A:
			button0 = true
	check(space, "jump bound to physical Space")
	check(button0, "jump bound to joypad button 0")
	check(InputMap.has_action("cycle_prompts"),
		"cycle_prompts exists")
	var bound_p = false
	for event in InputMap.action_get_events("cycle_prompts"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_P:
			bound_p = true
	check(bound_p, "cycle_prompts bound to physical P")

	var g = load("res://gamepad.gd").new()
	g.changed.connect(func(setting: String) -> void:
		changes.append(setting))
	g.active_device_changed.connect(
		func(id: int) -> void: active_log.append(id))
	check(is_equal_approx(g.deadzone(), 0.2), "default deadzone")
	check(is_equal_approx(g.sensitivity(), 1.0),
		"default sensitivity")
	check(g.active_device() == -1, "no pad by default")
	check(g.active_family() == "generic",
		"no pad means generic prompts")
	check(g.prompt_for("jump") == "Btn 0", "generic jump prompt")
	check(g.prompt_for("fly") == "?", "unknown action prompt")

	# Refusals change nothing and emit nothing.
	check(g.set_deadzone(0.51) == ERR_INVALID_PARAMETER,
		"deadzone too large refused")
	check(g.set_deadzone(-0.1) == ERR_INVALID_PARAMETER,
		"negative deadzone refused")
	check(g.set_deadzone(0.205) == ERR_INVALID_PARAMETER,
		"off-step deadzone refused")
	check(g.set_deadzone(NAN) == ERR_INVALID_PARAMETER,
		"NaN deadzone refused")
	check(g.set_sensitivity(0.4) == ERR_INVALID_PARAMETER,
		"sensitivity too small refused")
	check(g.set_sensitivity(3.1) == ERR_INVALID_PARAMETER,
		"sensitivity too large refused")
	check(g.set_rumble_percent(33) == ERR_INVALID_PARAMETER,
		"off-step rumble refused")
	check(g.set_prompt_override("sega")
		== ERR_INVALID_PARAMETER, "unknown family refused")
	check(g.register_device(-1, "Pad")
		== ERR_INVALID_PARAMETER, "negative id refused")
	check(g.register_device(0, "  ")
		== ERR_INVALID_PARAMETER, "empty name refused")
	check(g.set_active_device(9) == ERR_INVALID_PARAMETER,
		"unknown active refused")
	check(g.unregister_device(9) == ERR_INVALID_PARAMETER,
		"unknown unregister refused")
	check(is_equal_approx(g.deadzone(), 0.2)
		and g.device_count() == 0
		and changes.is_empty() and active_log.is_empty(),
		"refusals unchanged")

	# Same-value setters are silent no-ops.
	check(g.set_deadzone(0.2) == OK and changes.is_empty(),
		"same deadzone silent")
	check(g.set_invert_y(false) == OK and changes.is_empty(),
		"same invert silent")

	# Registry: first pad active, last-used wins, unplug falls
	# back to the lowest remaining id, then none.
	check(g.register_device(2, "Xbox 360 Controller") == OK,
		"register xbox")
	check(g.active_device() == 2, "first pad active")
	check(g.active_family() == "xbox", "xbox detected")
	check(g.prompt_for("jump") == "A", "xbox jump prompt")
	check(g.register_device(0, "DualSense Wireless") == OK,
		"register dualsense")
	check(g.active_device() == 2, "second pad not active")
	check(g.note_input_from(0) == OK, "note input")
	check(g.active_device() == 0, "last-used pad active")
	check(g.active_family() == "playstation",
		"playstation detected")
	check(g.prompt_for("cancel") == "Circle",
		"playstation cancel prompt")
	check(g.register_device(0, "DualSense Wireless") == OK,
		"re-register same silent")
	check(g.unregister_device(0) == OK, "unplug active")
	check(g.active_device() == 2, "fallback to remaining pad")
	check(g.unregister_device(2) == OK, "unplug last")
	check(g.active_device() == -1, "no pad after unplug all")
	check(active_log == [2, 0, 2, -1], "active change log")

	# Family detection and override.
	check(g.detect_family("XInput Controller") == "xbox",
		"xinput detected")
	check(g.detect_family("Sony DualShock 4")
		== "playstation", "dualshock detected")
	check(g.detect_family("Nintendo Switch Pro Controller")
		== "nintendo", "switch pro detected")
	check(g.detect_family("8BitDo SN30") == "generic",
		"unknown pad generic")
	g.register_device(1, "Xbox One Controller")
	g.set_prompt_override("nintendo")
	check(g.active_family() == "nintendo",
		"override beats detection")
	check(g.prompt_for("jump") == "B", "nintendo jump prompt")
	check(g.cycle_prompt_override() == "generic",
		"override cycles")
	check(g.cycle_prompt_override() == "auto",
		"override cycle wraps")
	check(g.active_family() == "xbox", "auto resumes detection")

	# Stick processing: radial deadzone with rescaling.
	check(g.process_stick(0.1, 0.0) == Vector2.ZERO,
		"inside deadzone zero")
	check(g.process_stick(0.2, 0.0) == Vector2.ZERO,
		"deadzone edge zero")
	check(g.process_stick(1.0, 0.0).is_equal_approx(
		Vector2(1, 0)), "full deflection magnitude 1")
	check(g.process_stick(0.6, 0.0).is_equal_approx(
		Vector2(0.5, 0)), "halfway rescales to 0.5")
	check(is_equal_approx(
		g.process_stick(1.0, 1.0).length(), 1.0),
		"diagonal clamped to magnitude 1")
	check(g.process_stick(NAN, 0.0) == Vector2.ZERO,
		"NaN stick zero")
	check(is_equal_approx(g.process_axis(-0.6), -0.5),
		"axis rescale keeps sign")
	check(g.process_axis(0.1) == 0.0, "axis inside zone zero")

	# Look: sensitivity and invert-Y.
	g.set_sensitivity(2.0)
	check(g.process_look(1.0, 0.0).is_equal_approx(
		Vector2(2, 0)), "sensitivity scales look")
	g.set_invert_y(true)
	check(g.process_look(0.0, 1.0).is_equal_approx(
		Vector2(0, -2)), "invert-Y flips look")
	g.set_invert_y(false)
	g.set_sensitivity(1.0)

	# Rumble scaling.
	check(is_equal_approx(g.rumble_strength(0.8), 0.8),
		"full rumble")
	check(is_equal_approx(g.rumble_strength(2.0), 1.0),
		"rumble clamped")
	g.set_rumble_percent(50)
	check(is_equal_approx(g.rumble_strength(0.8), 0.4),
		"rumble halved")
	g.set_rumble_percent(0)
	check(g.rumble_strength(0.8) == 0.0, "rumble off")
	check(g.rumble_strength(-1.0) == 0.0, "negative rumble zero")

	# Save/load round-trip, corrupt and missing refusal.
	g.set_deadzone(0.35)
	g.set_sensitivity(1.5)
	g.set_invert_y(true)
	g.set_rumble_percent(50)
	g.set_prompt_override("playstation")
	var path = "user://gamepad_engine_test.cfg"
	check(g.save_to(path) == OK, "save ok")
	var h = load("res://gamepad.gd").new()
	check(h.load_from(path) == OK, "load ok")
	check(is_equal_approx(h.deadzone(), 0.35)
		and is_equal_approx(h.sensitivity(), 1.5)
		and h.invert_y() and h.rumble_percent() == 50
		and h.prompt_override() == "playstation",
		"round-trip values")
	var cfg = ConfigFile.new()
	cfg.set_value("gamepad", "prompt_override", "sega")
	cfg.save(path)
	check(h.load_from(path) == ERR_INVALID_DATA,
		"corrupt family refused")
	check(h.prompt_override() == "playstation",
		"corrupt load unchanged")
	cfg = ConfigFile.new()
	cfg.set_value("gamepad", "deadzone_hundredths", 99)
	cfg.save(path)
	check(h.load_from(path) == ERR_INVALID_DATA,
		"out-of-range deadzone refused")
	check(h.load_from("user://gamepad_missing.cfg")
		== ERR_FILE_NOT_FOUND, "missing load refused")

	h.reset_defaults()
	check(is_equal_approx(h.deadzone(), 0.2)
		and not h.invert_y() and h.rumble_percent() == 100
		and h.prompt_override() == "auto", "reset defaults")

	# Demo scene: real P press cycles the prompt override.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var before: String = scene.pad.prompt_override()
	var press = InputEventKey.new()
	press.physical_keycode = KEY_P
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.pad.prompt_override() != before,
		"P press cycles prompt override")
	check(scene.get_node("Prompts").text.contains(
		"jump: " + scene.pad.prompt_for("jump")),
		"prompts label wired")

	if failures.is_empty():
		print("SAMPLE_GAMEPAD_PASS")
		quit(0)
	else:
		print("SAMPLE_GAMEPAD_FAIL ", failures.size())
		quit(1)
