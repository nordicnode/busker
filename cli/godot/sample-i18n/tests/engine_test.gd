extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_I18N_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var changes: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("cycle_locale"), "cycle_locale exists")
	var bound := false
	for event in InputMap.action_get_events("cycle_locale"):
		if event is InputEventKey and event.physical_keycode == KEY_L:
			bound = true
	check(bound, "cycle_locale bound to physical L")

	var t = load("res://i18n.gd").new()
	t.locale_changed.connect(func(code: String) -> void:
		changes.append(code))
	check(t.current_locale() == "en", "starts at source locale")
	check(t.locales() == ["en", "es", "fr", "de", "ja"], "locale order")
	check(t.translate("menu_start") == "Start", "en start")
	check(t.translate("dialog_greeting", {"name": "Ada"})
		== "Hello, Ada!", "placeholder filled")
	check(t.translate("dialog_greeting") == "Hello, {name}!",
		"missing arg stays visible")
	check(t.set_locale("xx") == ERR_INVALID_PARAMETER,
		"unknown locale refused")
	check(t.current_locale() == "en" and changes.is_empty(),
		"refusal changes nothing")
	check(t.set_locale("en") == OK and changes.is_empty(),
		"same locale silent no-op")

	check(t.set_locale("es") == OK, "switch to es")
	check(t.translate("menu_start") == "Empezar", "es start")
	check(t.translate_plural("items_collected", 1)
		== "1 objeto recogido", "es plural one")
	check(t.translate_plural("items_collected", 3)
		== "3 objetos recogidos", "es plural other")
	check(t.translate_plural("items_collected", -1)
		== "items_collected", "negative count refused as key")

	# Deliberate gaps fall back and are recorded once.
	t.set_locale("fr")
	check(t.translate("quest_complete") == "Quest complete!",
		"fr gap falls back to en")
	t.translate("quest_complete")
	check(t.fallback_keys() == ["quest_complete"],
		"fallback recorded once")
	check(t.translate_plural("items_collected", 0)
		== "0 objet ramassé", "fr zero is one")
	check(t.translate_plural("items_collected", 2)
		== "2 objets ramassés", "fr two is other")
	t.set_locale("de")
	check(t.translate("settings_volume") == "Volume",
		"de gap falls back to en")
	t.set_locale("ja")
	check(t.translate_plural("items_collected", 1)
		== "1 個のアイテムを集めた", "ja single plural form")
	check(t.translate("no_such_key") == "no_such_key",
		"missing key returns itself")
	check(t.missing_keys() == ["no_such_key"], "missing recorded")

	check(is_equal_approx(t.completeness("en"), 1.0), "en complete")
	check(is_equal_approx(t.completeness("fr"), 11.0 / 12.0),
		"fr 11/12")
	check(t.missing_in("de") == ["settings_volume"], "de gap list")
	check(t.completeness("xx") == -1.0, "unknown completeness -1")
	check(t.validate_tables(t.TABLES).is_empty(),
		"shipped tables structurally clean")
	var bad: Dictionary = t.TABLES.duplicate(true)
	bad["es"]["orphan_key"] = "x"
	bad["fr"]["hud_score"] = "Score"
	bad["ja"]["items_collected"] = {"one": "{count}"}
	var problems: Array = t.validate_tables(bad)
	check(problems.size() == 3, "orphan/placeholder/other caught: %s"
		% [problems])

	# Locale preference save/load + corrupt refusal.
	t.set_locale("es")
	check(t.save_locale("user://i18n_test.cfg") == OK, "save locale")
	var u = load("res://i18n.gd").new()
	check(u.load_locale("user://i18n_test.cfg") == OK
		and u.current_locale() == "es", "load round-trip")
	var cfg := ConfigFile.new()
	cfg.set_value("locale", "code", "xx")
	cfg.save("user://i18n_test.cfg")
	check(u.load_locale("user://i18n_test.cfg") == ERR_INVALID_DATA
		and u.current_locale() == "es", "unknown code refused unchanged")
	DirAccess.remove_absolute("user://i18n_test.cfg")
	check(u.load_locale("user://i18n_test.cfg")
		== ERR_FILE_NOT_FOUND, "missing file reported")

	# Demo scene: L press cycles en -> es via the InputMap action.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	scene.i18n.set_locale("en")
	var press := InputEventKey.new()
	press.physical_keycode = KEY_L
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.i18n.current_locale() == "es", "L cycles locale")
	if FileAccess.file_exists("user://i18n.cfg"):
		DirAccess.remove_absolute("user://i18n.cfg")

	if failures.is_empty():
		print("SAMPLE_I18N_PASS")
		quit(0)
	else:
		print("SAMPLE_I18N_FAIL ", failures)
		quit(1)
