extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_ACCESS_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var changes: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("cycle_colorblind"),
		"cycle_colorblind exists")
	var bound := false
	for event in InputMap.action_get_events("cycle_colorblind"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_B:
			bound = true
	check(bound, "cycle_colorblind bound to physical B")

	var a = load("res://access.gd").new()
	a.changed.connect(func(setting: String) -> void:
		changes.append(setting))
	check(is_equal_approx(a.text_scale(), 1.0), "default scale")
	check(a.colorblind_mode() == "none", "default mode")
	check(a.scaled_font_size(20) == 20, "default font size")
	check(is_equal_approx(a.shake_amplitude(10.0), 10.0),
		"default shake")
	check(a.flash_allowed(), "flash allowed by default")

	# Refusals change nothing and emit nothing.
	check(a.set_text_scale(0.5) == ERR_INVALID_PARAMETER,
		"scale too small refused")
	check(a.set_text_scale(2.5) == ERR_INVALID_PARAMETER,
		"scale too large refused")
	check(a.set_text_scale(1.25) == ERR_INVALID_PARAMETER,
		"off-step scale refused")
	check(a.set_text_scale(NAN) == ERR_INVALID_PARAMETER,
		"NaN scale refused")
	check(a.set_colorblind_mode("achroma")
		== ERR_INVALID_PARAMETER, "unknown mode refused")
	check(a.set_shake_percent(33) == ERR_INVALID_PARAMETER,
		"off-step shake refused")
	check(a.set_shake_percent(110) == ERR_INVALID_PARAMETER,
		"shake over 100 refused")
	check(is_equal_approx(a.text_scale(), 1.0)
		and a.colorblind_mode() == "none"
		and a.shake_percent() == 100
		and changes.is_empty(), "refusals unchanged")

	# Same-value setters are silent no-ops.
	check(a.set_text_scale(1.0) == OK and changes.is_empty(),
		"same scale silent")
	check(a.set_high_contrast(false) == OK
		and changes.is_empty(), "same contrast silent")

	check(a.set_text_scale(1.5) == OK, "scale 1.5")
	check(a.scaled_font_size(20) == 30, "font scales")
	check(a.scaled_font_size(0) == 8, "font floor")
	a.adjust_text_scale(99)
	check(is_equal_approx(a.text_scale(), 2.0), "scale clamps top")
	a.adjust_text_scale(-99)
	check(is_equal_approx(a.text_scale(), 0.8),
		"scale clamps bottom")

	# Palettes: danger != success in every mode; high
	# contrast overrides the mode palette.
	for mode in ["none", "protan", "deutan", "tritan"]:
		a.set_colorblind_mode(mode)
		check(a.color("danger") != a.color("success"),
			"danger distinct in " + mode)
	check(a.cycle_colorblind() == "none", "cycle wraps")
	a.set_high_contrast(true)
	check(a.color("background") == Color.html("000000"),
		"high contrast background")
	check(a.color("text") == Color.html("ffffff"),
		"high contrast text")
	a.set_high_contrast(false)
	check(a.color("no_such_role") == Color.MAGENTA,
		"unknown role magenta")

	# Reduced motion zeroes shake and flash.
	a.set_shake_percent(50)
	check(is_equal_approx(a.shake_amplitude(10.0), 5.0),
		"shake halved")
	a.set_reduce_motion(true)
	check(a.shake_amplitude(10.0) == 0.0,
		"reduced motion zeroes shake")
	check(not a.flash_allowed(), "reduced motion blocks flash")
	a.set_reduce_motion(false)
	check(a.shake_amplitude(-1.0) == 0.0, "negative base zero")

	# Save/load round-trip, corrupt and missing refusal.
	a.set_text_scale(1.3)
	a.set_colorblind_mode("deutan")
	a.set_subtitles(false)
	var path := "user://access_engine_test.cfg"
	check(a.save_to(path) == OK, "save ok")
	var b = load("res://access.gd").new()
	check(b.load_from(path) == OK, "load ok")
	check(is_equal_approx(b.text_scale(), 1.3)
		and b.colorblind_mode() == "deutan"
		and not b.subtitles()
		and b.shake_percent() == 50, "round-trip values")
	var cfg := ConfigFile.new()
	cfg.set_value("access", "colorblind", "achroma")
	cfg.save(path)
	check(b.load_from(path) == ERR_INVALID_DATA,
		"corrupt mode refused")
	check(b.colorblind_mode() == "deutan",
		"corrupt load unchanged")
	cfg = ConfigFile.new()
	cfg.set_value("access", "scale_tenths", 99)
	cfg.save(path)
	check(b.load_from(path) == ERR_INVALID_DATA,
		"out-of-range scale refused")
	check(b.load_from("user://access_missing.cfg")
		== ERR_FILE_NOT_FOUND, "missing load refused")

	b.reset_defaults()
	check(is_equal_approx(b.text_scale(), 1.0)
		and b.colorblind_mode() == "none"
		and b.subtitles()
		and b.shake_percent() == 100, "reset defaults")

	# Demo scene: real B press cycles the mode.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var before: String = scene.access.colorblind_mode()
	var press := InputEventKey.new()
	press.physical_keycode = KEY_B
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.access.colorblind_mode() != before,
		"B press cycles colour mode")
	check(scene.get_node("Subtitle").visible
		== scene.access.subtitles(), "subtitle visibility wired")

	if failures.is_empty():
		print("SAMPLE_ACCESS_PASS")
		quit(0)
	else:
		print("SAMPLE_ACCESS_FAIL ", failures.size())
		quit(1)
