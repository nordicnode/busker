extends SceneTree
## Headless engine test: dialogue via real InputMap + choice button.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_DIALOGUE_PASS / SAMPLE_DIALOGUE_FAIL, quits 0/1.
## Flagged risks: Input.parse_input_event timing vs
## _unhandled_input/action matching; typewriter _process pacing
## headless. If a press is missed, that is a finding — report
## which variant was run, do not silently switch to
## Input.action_press (proves mechanics, not the binding).


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	print("SAMPLE_DIALOGUE_FAIL ", msg)
	quit(1)


func _press_e() -> void:
	var press := InputEventKey.new()
	press.physical_keycode = KEY_E
	press.pressed = true
	Input.parse_input_event(press)
	var release := InputEventKey.new()
	release.physical_keycode = KEY_E
	release.pressed = false
	Input.parse_input_event(release)


func _frames(n: int) -> void:
	for i in n:
		await process_frame


func _run() -> void:
	if not InputMap.has_action("interact"):
		_fail("no interact action")
		return
	var bound := false
	for ev in InputMap.action_get_events("interact"):
		if ev is InputEventKey and ev.physical_keycode == KEY_E:
			bound = true
	if not bound:
		_fail("interact not bound to physical E")
		return

	var scene: PackedScene = load("res://main.tscn")
	if scene == null:
		_fail("main.tscn failed to load")
		return
	var main: Node = scene.instantiate()
	root.add_child(main)
	var dialogue: CanvasLayer = main.get_node("Dialogue")
	var text: Label = dialogue.get_node("Panel/VBox/Text")
	var choices: HBoxContainer = dialogue.get_node("Panel/VBox/Choices")
	await _frames(10)
	if dialogue.active or dialogue.visible:
		_fail("dialogue starts active/visible")
		return

	# Start via E; same press must not complete/advance line 0.
	_press_e()
	await _frames(5)
	if not dialogue.active or not dialogue.visible:
		_fail("E did not start dialogue")
		return
	if dialogue.index != 0:
		_fail("start press advanced dialogue index=%d" % dialogue.index)
		return

	# Press completes typing, next press advances to choice line.
	_press_e()
	await _frames(5)
	if text.visible_characters != -1 and \
			text.visible_characters < text.text.length():
		_fail("press did not complete line")
		return
	_press_e()
	await _frames(5)
	if dialogue.index != 1:
		_fail("did not advance to choice line index=%d" % dialogue.index)
		return
	_press_e()  # complete choice line -> buttons appear
	await _frames(5)
	if not choices.visible or choices.get_child_count() != 2:
		_fail("choice buttons not shown count=%d"
				% choices.get_child_count())
		return
	_press_e()  # advance must be refused while choices pending
	await _frames(5)
	if dialogue.index != 1:
		_fail("advance bypassed choices index=%d" % dialogue.index)
		return

	# Pick "Not yet" (second button) -> branch line 2, then end line 3.
	choices.get_child(1).pressed.emit()
	await _frames(5)
	if dialogue.index != 2 or not text.text.begins_with("No rush"):
		_fail("choice did not branch index=%d text=%s"
				% [dialogue.index, text.text])
		return
	_press_e()
	await _frames(5)
	_press_e()
	await _frames(5)
	if dialogue.index != 3:
		_fail("did not reach final line index=%d" % dialogue.index)
		return
	_press_e()
	await _frames(5)
	_press_e()  # finish; same press must not restart via main
	await _frames(5)
	if dialogue.active or dialogue.visible:
		_fail("dialogue did not finish/hide (or restarted)")
		return
	print("SAMPLE_DIALOGUE_PASS")
	quit(0)
