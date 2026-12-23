extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_TOUCH_PASS, exit 0. Report verbatim output.
## No real touchscreen headless: core is fed synthetic touch
## data; the scene part injects one emulated touch event.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("toggle_controls"),
		"toggle_controls exists")
	var bound = false
	for event in InputMap.action_get_events("toggle_controls"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_T:
			bound = true
	check(bound, "toggle_controls bound to physical T")
	check(ProjectSettings.get_setting(
		"input_devices/pointing/emulate_touch_from_mouse"),
		"touch emulated from mouse")
	check(not ProjectSettings.get_setting(
		"input_devices/pointing/emulate_mouse_from_touch"),
		"mouse not emulated from touch")

	var t = load("res://touch.gd").new()
	t.button_pressed.connect(func(name: String) -> void:
		log.append("pressed:" + name))
	t.button_released.connect(func(name: String) -> void:
		log.append("released:" + name))
	t.gesture.connect(func(kind: String, direction: String,
			_pos: Vector2) -> void:
		log.append("gesture:" + kind + ":" + direction))
	check(t.mode() == "dynamic", "default mode")
	check(is_equal_approx(t.deadzone(), 0.15),
		"default deadzone")
	check(t.vector() == Vector2.ZERO, "idle vector zero")

	# Setting refusals change nothing.
	check(t.set_mode("floating") == ERR_INVALID_PARAMETER,
		"unknown mode refused")
	check(t.set_deadzone(0.155) == ERR_INVALID_PARAMETER,
		"off-step deadzone refused")
	check(t.set_deadzone(NAN) == ERR_INVALID_PARAMETER,
		"NaN deadzone refused")
	check(t.set_opacity_percent(65) == ERR_INVALID_PARAMETER,
		"off-step opacity refused")
	check(t.mode() == "dynamic" and t.opacity_percent() == 60,
		"refusals unchanged")

	# Dynamic joystick: claim, deadzone, full deflection.
	check(t.press(0, Vector2(200, 400), 0.0) == OK,
		"joystick press")
	check(t.joystick_active()
		and t.joystick_base() == Vector2(200, 400),
		"dynamic base at finger")
	check(t.press(0, Vector2(300, 400), 0.0)
		== ERR_INVALID_PARAMETER, "duplicate index refused")
	t.move(0, Vector2(210, 400))
	check(t.vector() == Vector2.ZERO, "inside deadzone zero")
	t.move(0, Vector2(290, 400))
	check(t.vector() == Vector2.RIGHT, "full right is 1,0")
	t.move(0, Vector2(200, -100))
	check(t.vector() == Vector2.UP, "clamped up is 0,-1")
	check(t.knob_position() == Vector2(200, 310),
		"knob clamped to radius")
	check(t.move(9, Vector2.ZERO) == ERR_UNAVAILABLE,
		"unknown move refused")

	# Buttons while joystick held; slide off and back.
	check(t.press(1, Vector2(972, 468), 0.0) == OK,
		"jump press")
	check(t.press(2, Vector2(842, 538), 0.0) == OK,
		"dash press")
	check(t.is_button_pressed("jump")
		and t.is_button_pressed("dash"), "both buttons held")
	t.move(1, Vector2(972, 300))
	check(not t.is_button_pressed("jump"), "slide off releases")
	t.move(1, Vector2(972, 468))
	check(t.is_button_pressed("jump"), "slide back re-presses")
	check(t.release(1, Vector2(972, 468), 0.2) == OK,
		"jump release")
	check(t.release(0, Vector2(200, 400), 0.5) == OK,
		"joystick release")
	check(not t.joystick_active()
		and t.vector() == Vector2.ZERO, "joystick idle again")
	t.cancel_all()
	check(t.active_touch_count() == 0
		and t.pressed_buttons().is_empty(),
		"cancel_all clears")
	check(log.has("pressed:jump") and log.has("pressed:dash")
		and log.has("released:dash"), "button signals fired")

	# Gestures: tap, swipe right, slow drag.
	log.clear()
	t.press(0, Vector2(700, 200), 10.0)
	t.release(0, Vector2(705, 205), 10.2)
	t.press(1, Vector2(700, 200), 10.0)
	t.release(1, Vector2(820, 210), 10.3)
	t.press(2, Vector2(700, 200), 10.0)
	t.release(2, Vector2(705, 205), 11.0)
	check(log == ["gesture:tap:", "gesture:swipe:right",
		"gesture:drag:"], "gesture classification")

	# Fixed mode claim radius.
	t.set_mode("fixed")
	t.press(0, Vector2(180, 100), 0.0)
	check(not t.joystick_active(),
		"fixed: far touch does not claim")
	t.release(0, Vector2(180, 100), 0.1)
	t.press(1, Vector2(200, 450), 0.0)
	check(t.joystick_base() == Vector2(180, 468),
		"fixed base stays home")
	t.release(1, Vector2(200, 450), 0.1)

	# Save/load round-trip, corrupt and missing refusal.
	t.set_deadzone(0.25)
	t.set_opacity_percent(80)
	var path = "user://touch_engine_test.cfg"
	check(t.save_to(path) == OK, "save ok")
	var u = load("res://touch.gd").new()
	check(u.load_from(path) == OK, "load ok")
	check(u.mode() == "fixed"
		and is_equal_approx(u.deadzone(), 0.25)
		and u.opacity_percent() == 80, "round-trip values")
	var cfg = ConfigFile.new()
	cfg.set_value("touch", "mode", "floating")
	cfg.save(path)
	check(u.load_from(path) == ERR_INVALID_DATA,
		"corrupt mode refused")
	check(u.mode() == "fixed", "corrupt load unchanged")
	check(u.load_from("user://touch_missing.cfg")
		== ERR_FILE_NOT_FOUND, "missing load refused")

	# Demo scene: injected touch press claims the joystick.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var press = InputEventScreenTouch.new()
	press.index = 0
	press.position = Vector2(200, 400)
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.touch.joystick_active(),
		"scene touch claims joystick")
	var release = InputEventScreenTouch.new()
	release.index = 0
	release.position = Vector2(200, 400)
	release.pressed = false
	Input.parse_input_event(release)
	await process_frame
	await process_frame
	check(not scene.touch.joystick_active(),
		"scene touch release frees joystick")

	if failures.is_empty():
		print("SAMPLE_TOUCH_PASS")
		quit(0)
	else:
		print("SAMPLE_TOUCH_FAIL ", failures.size())
		quit(1)
