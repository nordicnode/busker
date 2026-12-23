extends SceneTree
## Headless quest-log UI test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_QUESTLOG_PASS, exit 0. Panel rendering is
## only loosely asserted; logic is asserted directly.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _demo() -> Array:
	return [
		{"id": "errands", "title": "Errands", "state": "active",
			"description": "Help Ada.",
			"objectives": [
				{"text": "Collect coins", "current": 1, "target": 3},
				{"text": "Talk to Ada", "current": 0, "target": 1}]},
		{"id": "training", "title": "Training",
			"state": "not_started", "description": "",
			"objectives": [
				{"text": "Hit the dummy", "current": 0, "target": 2}]},
		{"id": "old_debt", "title": "An Old Debt",
			"state": "complete", "description": "",
			"objectives": [
				{"text": "Repay Bram", "current": 50, "target": 50}]},
	]


func _run() -> void:
	for pair in [["quest_log", KEY_L], ["track_quest", KEY_T],
			["advance_quest", KEY_SPACE]]:
		_check(InputMap.has_action(pair[0]), "action " + pair[0])
		var events := InputMap.action_get_events(pair[0])
		_check(events.size() == 1 and events[0] is InputEventKey
				and events[0].physical_keycode == pair[1],
				pair[0] + " binding")

	var Panel: GDScript = load("res://quest_log.gd")
	var panel: CanvasLayer = Panel.new()
	root.add_child(panel)

	_check(panel.set_quests(_demo()) == OK, "set demo quests")
	_check(panel.filter() == "active", "default filter active")
	_check(panel.visible_ids().size() == 1
			and panel.visible_ids()[0] == "errands", "active visible")
	_check(panel.selected_id() == "errands", "first active selected")

	# Selection refusals leave the selection unchanged.
	_check(panel.select("nope") == ERR_INVALID_PARAMETER,
			"unknown select refused")
	_check(panel.select("old_debt") == ERR_UNAVAILABLE,
			"filtered-out select refused")
	_check(panel.selected_id() == "errands", "selection unchanged")

	# Filters reselect only when the selection leaves view.
	_check(panel.set_filter("bogus") == ERR_INVALID_PARAMETER,
			"bogus filter refused")
	_check(panel.set_filter("complete") == OK, "complete filter")
	_check(panel.selected_id() == "old_debt", "reselected complete")
	_check(panel.set_filter("all") == OK, "all filter")
	_check(panel.selected_id() == "old_debt", "selection kept in all")

	# Navigation wraps within the visible list.
	_check(panel.move_selection(1) == "errands", "wrap forward")
	_check(panel.move_selection(-1) == "old_debt", "wrap backward")
	_check(panel.move_selection(0) == "old_debt", "zero move no-op")

	# Only active quests can be tracked; toggling untracks.
	_check(panel.toggle_track("nope") == ERR_INVALID_PARAMETER,
			"track unknown refused")
	_check(panel.toggle_track("old_debt") == ERR_UNAVAILABLE,
			"track complete refused")
	_check(panel.toggle_track("training") == ERR_UNAVAILABLE,
			"track not-started refused")
	_check(panel.toggle_track("errands") == OK, "track errands")
	_check(panel.tracked_id() == "errands", "errands tracked")
	_check(panel.tracker_text().contains("Collect coins  1/3"),
			"tracker shows objective")

	# Invalid entry lists change nothing.
	var bad := _demo()
	bad[0]["objectives"][0]["current"] = 99
	_check(panel.set_quests(bad) == ERR_INVALID_DATA,
			"over-target refused")
	_check(panel.tracked_id() == "errands", "tracking unchanged")
	_check(panel.selected_id() == "old_debt", "selection kept")

	# Completing the tracked quest untracks and reselects.
	var done := _demo()
	done[0]["state"] = "complete"
	done[0]["objectives"][0]["current"] = 3
	done[0]["objectives"][1]["current"] = 1
	done[1]["state"] = "active"
	_check(panel.set_filter("active") == OK, "back to active")
	_check(panel.set_quests(done) == OK, "complete errands")
	_check(panel.tracked_id() == "", "completion untracks")
	_check(panel.selected_id() == "training", "training selected")
	_check(panel.detail_text().contains("Training  [active]"),
			"detail shows training")

	# Open/close, including a real L press through the demo.
	_check(not panel.is_open(), "starts closed")
	panel.open()
	_check(panel.is_open(), "open")
	panel.close()
	_check(not panel.is_open(), "close")

	var main: Node = load("res://main.tscn").instantiate()
	root.add_child(main)
	await process_frame
	var press := InputEventKey.new()
	press.physical_keycode = KEY_L
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	var demo_panel: CanvasLayer = null
	for child in main.get_children():
		if child is CanvasLayer and child.has_method("is_open"):
			demo_panel = child
	_check(demo_panel != null, "demo panel exists")
	if demo_panel != null:
		_check(demo_panel.is_open(), "L opens demo log")
		_check(demo_panel.tracked_id() == "errands",
				"demo tracks errands")
		_check(main.advance_selected(), "space advance works")
		_check(main.advance_selected(), "advance again")
		_check(main.advance_selected(), "advance talk")
		_check(demo_panel.tracked_id() == "",
				"demo completion untracks")
		# Errands left the active filter; Training is selected
		# and unlocked, so advancing now progresses Training.
		_check(demo_panel.selected_id() == "training",
				"training selected after completion")
		_check(main.advance_selected(), "advance training")

	if _failures.is_empty():
		print("SAMPLE_QUESTLOG_PASS")
		quit(0)
	else:
		printerr("SAMPLE_QUESTLOG_FAIL ", _failures.size())
		quit(1)
