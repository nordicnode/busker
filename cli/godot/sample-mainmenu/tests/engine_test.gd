extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_MAINMENU_PASS, exit 0. Report verbatim stdout/stderr.
## Creates then deletes user://save.json in the copy's user dir.
## Never presses Start/Yes for real: scene change and quit would end
## the test, so those paths are asserted by existence/signal only.
## Flagged risk: parse_input_event timing vs _unhandled_input, and
## focus assertions under the headless display driver.
## PROTOTYPE — NOT SHIPPED.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run.call_deferred()


func _press_escape() -> void:
	var press := InputEventKey.new()
	press.keycode = KEY_ESCAPE
	press.physical_keycode = KEY_ESCAPE
	press.pressed = true
	Input.parse_input_event(press)
	var release := InputEventKey.new()
	release.keycode = KEY_ESCAPE
	release.physical_keycode = KEY_ESCAPE
	release.pressed = false
	Input.parse_input_event(release)


func _run() -> void:
	if FileAccess.file_exists("user://save.json"):
		DirAccess.remove_absolute("user://save.json")
	check(ResourceLoader.exists("res://game.tscn"), "game scene exists")

	var menu = load("res://main_menu.tscn").instantiate()
	root.add_child(menu)
	for i in 5:
		await process_frame
	var start: Button = menu.get_node("VBox/Start")
	var cont: Button = menu.get_node("VBox/Continue")
	check(menu.panel == menu.MenuPanel.NONE, "no panel open at start")
	check(cont.disabled, "Continue disabled without save")
	check(menu.continue_game() == ERR_UNAVAILABLE,
			"continue without save refused")
	check(str(menu.get_node("Version").text).begins_with("v0.1.0"),
			"version label from project settings")

	# Save appears -> Continue enables; save removed -> disables.
	var f: FileAccess = FileAccess.open("user://save.json", FileAccess.WRITE)
	f.store_string("{}")
	f.close()
	check(menu.refresh_continue() and not cont.disabled,
			"Continue enabled with save")
	DirAccess.remove_absolute("user://save.json")
	check(not menu.refresh_continue() and cont.disabled,
			"Continue disabled again after save removed")

	# Missing game scene: Start refuses, menu stays.
	menu.game_scene_path = "res://no_such_scene.tscn"
	check(menu.start_game() == ERR_FILE_NOT_FOUND,
			"start with missing scene refused")
	menu.game_scene_path = menu.GAME_SCENE

	# Settings panel: opens, disables menu buttons, Escape closes
	# the panel instead of opening quit confirmation.
	menu.get_node("VBox/Settings").pressed.emit()
	for i in 3:
		await process_frame
	check(menu.panel == menu.MenuPanel.SETTINGS, "Settings opens panel")
	check(start.disabled, "menu buttons disabled while panel open")
	_press_escape()
	for i in 5:
		await process_frame
	check(menu.panel == menu.MenuPanel.NONE, "Escape closes settings panel")
	check(not start.disabled, "menu buttons re-enabled after close")

	# Escape with no panel opens quit confirmation; No cancels.
	_press_escape()
	for i in 5:
		await process_frame
	check(menu.panel == menu.MenuPanel.QUIT_CONFIRM,
			"Escape opens quit confirmation")
	menu.get_node("QuitPanel/VBox/Buttons/No").pressed.emit()
	for i in 3:
		await process_frame
	check(menu.panel == menu.MenuPanel.NONE, "No cancels quit")

	if failures.is_empty():
		print("SAMPLE_MAINMENU_PASS")
		quit(0)
	else:
		print("SAMPLE_MAINMENU_FAIL ", failures)
		quit(1)
