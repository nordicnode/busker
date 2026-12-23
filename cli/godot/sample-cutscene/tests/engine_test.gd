extends SceneTree
## Headless cutscene test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_CUTSCENE_PASS, exit 0. Drives advance() with
## fixed deltas (cutscene _process disabled) for determinism;
## caption/fade visuals are not asserted.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	for pair in [["play_cutscene", KEY_C], ["skip_step", KEY_SPACE],
			["skip_all", KEY_ESCAPE]]:
		_check(InputMap.has_action(pair[0]), "action " + pair[0])
		var events := InputMap.action_get_events(pair[0])
		_check(events.size() == 1 and events[0] is InputEventKey
				and events[0].physical_keycode == pair[1],
				pair[0] + " binding")

	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	main.set_process(false)
	var hero: Node2D = main.get_node("Hero")
	var caption: Label = main.get_node("UI/Caption")
	var fade: ColorRect = main.get_node("UI/Fade")
	# main.gd created the sequencer as a child; find it by API.
	var cs: Node = null
	for child in main.get_children():
		if child.has_method("set_steps"):
			cs = child
	_check(cs != null, "cutscene node present")
	cs.set_process(false)
	var finished: Array = []
	cs.cutscene_finished.connect(
			func(skipped: bool) -> void: finished.append(skipped))

	# Demo steps were loaded by main: 9 steps, idle.
	_check(cs.step_count() == 9, "demo has 9 steps")
	_check(cs.state() == "idle", "starts idle")
	_check(cs.skip_step() == ERR_UNAVAILABLE, "skip idle refused")

	# Bad step lists change nothing.
	_check(cs.set_steps([]) == ERR_INVALID_DATA, "empty refused")
	_check(cs.set_steps([{"type": "dance", "seconds": 1.0}])
			== ERR_INVALID_DATA, "unknown type refused")
	_check(cs.set_steps([{"type": "fade", "to_alpha": 1.5,
			"seconds": 1.0}]) == ERR_INVALID_DATA,
			"alpha out of range refused")
	_check(cs.step_count() == 9, "steps unchanged after refusals")

	# Play: say step shows caption, reading-time duration.
	_check(cs.play() == OK, "play ok")
	_check(cs.play() == ERR_ALREADY_IN_USE, "replay refused")
	_check(cs.set_steps([{"type": "wait", "seconds": 1.0}])
			== ERR_BUSY, "set_steps while playing refused")
	_check(caption.text.begins_with("Ada:"), "caption shows Ada")
	cs.advance(1.19)
	_check(cs.current_index() == 0, "say still running at 1.19")
	cs.advance(0.01)
	_check(cs.current_index() == 1, "move step after say")

	# Move lerps; halfway x is midpoint 160 -> 520.
	cs.advance(0.8)
	_check(is_equal_approx(hero.position.x, 340.0), "hero halfway")
	# Pause freezes advance.
	_check(cs.pause() == OK, "pause ok")
	cs.advance(5.0)
	_check(is_equal_approx(hero.position.x, 340.0), "paused frozen")
	_check(cs.resume() == OK, "resume ok")

	# Skip step lands the move instantly.
	_check(cs.skip_step() == OK, "skip step ok")
	_check(is_equal_approx(hero.position.x, 520.0), "hero arrived")

	# Skip all: fade ends back at 0, finished(true) once.
	_check(cs.skip_all() == OK, "skip all ok")
	_check(cs.state() == "done", "done after skip all")
	_check(is_equal_approx(fade.color.a, 0.0), "fade back to 0")
	_check(caption.text == "", "caption cleared")
	_check(finished == [true], "finished skipped once")
	_check(cs.skip_all() == ERR_UNAVAILABLE, "skip done refused")

	# Replay runs to natural finish with big advance.
	hero.position = Vector2(160, 536)
	_check(cs.play() == OK, "replay after done ok")
	cs.advance(99.0)
	_check(cs.state() == "done", "natural finish")
	_check(finished == [true, false], "finished natural second")
	_check(is_equal_approx(hero.position.x, 520.0),
			"hero arrived naturally")

	if _failures.is_empty():
		print("SAMPLE_CUTSCENE_PASS")
		quit(0)
	else:
		printerr("SAMPLE_CUTSCENE_FAIL count=", _failures.size())
		quit(1)
