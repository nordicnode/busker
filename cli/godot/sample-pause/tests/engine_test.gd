extends SceneTree
## Headless engine test: pause toggle through real InputMap.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_PAUSE_PASS / SAMPLE_PAUSE_FAIL, quits 0/1.
## Flagged risks: Input.parse_input_event timing vs
## _unhandled_input/action matching; headless _process frame
## pacing. If the press is missed, that result is a finding —
## report which variant was run, do not silently switch to
## Input.action_press (proves mechanics, not the binding).


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	paused = false
	print("SAMPLE_PAUSE_FAIL ", msg)
	quit(1)


func _press_escape() -> void:
	var press := InputEventKey.new()
	press.physical_keycode = KEY_ESCAPE
	press.pressed = true
	Input.parse_input_event(press)
	var release := InputEventKey.new()
	release.physical_keycode = KEY_ESCAPE
	release.pressed = false
	Input.parse_input_event(release)


func _run() -> void:
	if not InputMap.has_action("pause"):
		_fail("no pause action")
		return
	var bound := false
	for ev in InputMap.action_get_events("pause"):
		if ev is InputEventKey and ev.physical_keycode == KEY_ESCAPE:
			bound = true
	if not bound:
		_fail("pause not bound to physical Escape")
		return

	var scene: PackedScene = load("res://main.tscn")
	if scene == null:
		_fail("main.tscn failed to load")
		return
	var main: Node = scene.instantiate()
	root.add_child(main)
	var mover: Polygon2D = main.get_node("Mover")
	var menu: CanvasLayer = main.get_node("PauseMenu")
	for i in 10:
		await process_frame
	if paused or menu.visible:
		_fail("starts paused or menu visible")
		return
	var x_running: float = mover.position.x

	# Pause via Escape: tree pauses, menu shows, mover freezes.
	_press_escape()
	for i in 5:
		await process_frame
	if not paused:
		_fail("Escape did not pause tree")
		return
	if not menu.visible:
		_fail("menu not visible while paused")
		return
	var x_frozen: float = mover.position.x
	for i in 20:
		await process_frame
	if mover.position.x != x_frozen:
		_fail("mover moved while paused x=%.2f->%.2f"
				% [x_frozen, mover.position.x])
		return

	# Resume via button signal (menu must work while paused).
	menu.get_node("Panel/VBox/Resume").pressed.emit()
	for i in 5:
		await process_frame
	if paused or menu.visible:
		_fail("Resume did not unpause/hide menu")
		return
	for i in 20:
		await process_frame
	if mover.position.x == x_frozen and x_running == x_frozen:
		_fail("mover never moved")
		return

	# Pause again, resume via Escape toggle.
	_press_escape()
	for i in 5:
		await process_frame
	if not paused:
		_fail("second Escape did not pause")
		return
	_press_escape()
	for i in 5:
		await process_frame
	if paused or menu.visible:
		_fail("Escape toggle did not resume")
		return
	print("SAMPLE_PAUSE_PASS")
	quit(0)
