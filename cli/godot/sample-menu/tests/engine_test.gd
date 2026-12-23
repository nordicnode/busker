extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_MENU_PASS, exit 0. Report verbatim stdout/stderr.
## Fullscreen is never staged true: apply_settings() window-mode
## path stays windowed-only headless. Writes user://menu_settings.cfg
## in the copy's user dir; deletes it at start and end.
## Escape is pressed physical-only and keycode-only: built-in
## ui_cancel binds keycode, so the menu also accepts raw Escape.
## PROTOTYPE — NOT SHIPPED.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run.call_deferred()


func _press(physical: Key) -> void:
	var press := InputEventKey.new()
	press.physical_keycode = physical
	press.pressed = true
	Input.parse_input_event(press)
	var release := InputEventKey.new()
	release.physical_keycode = physical
	release.pressed = false
	Input.parse_input_event(release)


func _run() -> void:
	check(InputMap.has_action("open_settings"), "open_settings action exists")
	var bound := false
	for ev in InputMap.action_get_events("open_settings"):
		if ev is InputEventKey and ev.physical_keycode == KEY_O:
			bound = true
	check(bound, "open_settings bound to physical O")

	var cleaner = load("res://settings.gd").new()
	cleaner.delete_settings()
	cleaner.free()

	var main = load("res://main.tscn").instantiate()
	root.add_child(main)
	for i in 5:
		await process_frame
	var menu = main.get_node("SettingsMenu")
	var slider: HSlider = menu.get_node("Panel/VBox/VolumeSlider")
	var mute: CheckBox = menu.get_node("Panel/VBox/MuteCheck")
	check(not menu.visible, "menu starts hidden")
	check(main.settings.volume_db == 0.0 and not main.settings.muted, "defaults committed")

	# Open via real O press; staging must not touch committed state.
	_press(KEY_O)
	for i in 5:
		await process_frame
	check(menu.visible, "O opens menu")
	check(not menu.is_dirty(), "freshly opened menu not dirty")
	slider.value = -20.0
	mute.button_pressed = true
	check(menu.is_dirty(), "staged edits are dirty")
	check(main.settings.volume_db == 0.0 and not main.settings.muted,
		"staged edits do not commit")

	# Cancel discards; reopening resyncs controls from committed.
	menu.get_node("Panel/VBox/Buttons/Cancel").pressed.emit()
	for i in 3:
		await process_frame
	check(not menu.visible, "Cancel hides menu")
	check(main.settings.volume_db == 0.0, "Cancel leaves committed volume")
	check(menu.open_menu() == OK, "reopen OK")
	check(slider.value == 0.0 and not mute.button_pressed, "controls resynced after Cancel")

	# Apply commits + persists.
	slider.value = -12.0
	menu.get_node("Panel/VBox/Buttons/Apply").pressed.emit()
	for i in 3:
		await process_frame
	check(not menu.visible, "Apply hides menu")
	check(main.settings.volume_db == -12.0, "Apply commits volume")
	var fresh = load("res://settings.gd").new()
	check(fresh.load_settings() == OK and fresh.volume_db == -12.0, "cfg round-trip -12")
	fresh.free()

	# Reset only stages defaults; committed stays until Apply.
	check(menu.open_menu() == OK, "reopen for Reset")
	menu.get_node("Panel/VBox/Buttons/Reset").pressed.emit()
	check(slider.value == 0.0 and menu.is_dirty(), "Reset stages defaults, dirty")
	check(main.settings.volume_db == -12.0, "Reset alone does not commit")
	menu.get_node("Panel/VBox/Buttons/Apply").pressed.emit()
	for i in 3:
		await process_frame
	check(main.settings.volume_db == 0.0, "Apply after Reset commits defaults")

	# Escape cancels staged edits.
	check(menu.open_menu() == OK, "reopen for Escape")
	slider.value = -30.0
	_press(KEY_ESCAPE)
	for i in 5:
		await process_frame
	check(not menu.visible, "Escape hides menu")
	check(main.settings.volume_db == 0.0, "Escape discards staged volume")

	# Keycode-only Escape (built-in ui_cancel form) also cancels.
	check(menu.open_menu() == OK, "reopen for keycode Escape")
	slider.value = -30.0
	var esc := InputEventKey.new()
	esc.keycode = KEY_ESCAPE
	esc.pressed = true
	Input.parse_input_event(esc)
	var esc_up := InputEventKey.new()
	esc_up.keycode = KEY_ESCAPE
	esc_up.pressed = false
	Input.parse_input_event(esc_up)
	for i in 5:
		await process_frame
	check(not menu.visible, "keycode Escape hides menu")
	check(main.settings.volume_db == 0.0, "keycode Escape discards staged volume")

	main.settings.delete_settings()
	if failures.is_empty():
		print("SAMPLE_MENU_PASS")
		quit(0)
	else:
		print("SAMPLE_MENU_FAIL ", failures)
		quit(1)
