extends SceneTree
## Headless quest test. PROTOTYPE — NOT SHIPPED.
## Not run locally (no Godot on this VM); HAL run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_QUEST_PASS, exit 0. Writes/deletes
## user://quest_test.cfg and the demo's user://quests.cfg in
## the copy; tracker rendering is only loosely asserted.

var _failures: Array[String] = []


func _check(cond: bool, label: String) -> void:
	if not cond:
		_failures.append(label)
		printerr("FAIL: ", label)


func _init() -> void:
	_run()


func _define_demo(log: RefCounted) -> void:
	_check(log.define_quest("errands", "Errands", [
		{"id": "coins", "text": "Collect coins", "target": 3},
		{"id": "talk", "text": "Talk to Ada", "target": 1},
	]) == OK, "define errands")
	_check(log.define_quest("training", "Training", [
		{"id": "hits", "text": "Hit the dummy", "target": 2},
		{"id": "flag", "text": "Reach the flag", "target": 1},
	], ["errands"]) == OK, "define training")


func _run() -> void:
	for pair in [["jump", KEY_SPACE], ["interact", KEY_E],
			["hit", KEY_H], ["reset", KEY_R]]:
		_check(InputMap.has_action(pair[0]), "action " + pair[0])
		var events := InputMap.action_get_events(pair[0])
		_check(events.size() == 1 and events[0] is InputEventKey
				and events[0].physical_keycode == pair[1],
				pair[0] + " binding")

	var Quests: GDScript = load("res://quests.gd")
	var log: RefCounted = Quests.new()

	# Definition validation defines nothing on refusal.
	_check(log.define_quest("", "X", [
		{"id": "a", "text": "A", "target": 1}]) == ERR_INVALID_DATA,
		"empty id refused")
	_check(log.define_quest("x", "X", []) == ERR_INVALID_DATA,
		"empty objectives refused")
	_check(log.define_quest("x", "X", [
		{"id": "a", "text": "A", "target": 0}]) == ERR_INVALID_DATA,
		"zero target refused")
	_check(log.define_quest("x", "X", [
		{"id": "a", "text": "A", "target": 1},
		{"id": "a", "text": "B", "target": 1}]) == ERR_INVALID_DATA,
		"duplicate objective refused")
	_check(log.define_quest("x", "X", [
		{"id": "a", "text": "A", "target": 1}], ["nope"])
		== ERR_INVALID_DATA, "unknown prerequisite refused")
	_check(not log.has_quest("x"), "refusals defined nothing")

	_define_demo(log)
	_check(log.define_quest("errands", "Again", [
		{"id": "a", "text": "A", "target": 1}]) == ERR_ALREADY_EXISTS,
		"redefine refused")

	var completed: Array = []
	log.quest_completed.connect(
		func(quest_id: String) -> void: completed.append(quest_id))

	# Prerequisites gate starting; progress needs an active quest.
	_check(log.start_quest("nope") == ERR_INVALID_PARAMETER,
		"start unknown refused")
	_check(log.start_quest("training") == ERR_UNAVAILABLE,
		"locked quest refused")
	_check(log.progress("errands", "coins") == 0,
		"progress before start refused")
	_check(log.start_quest("errands") == OK, "start errands")
	_check(log.start_quest("errands") == ERR_ALREADY_IN_USE,
		"double start refused")

	# Progress clamps at target; excess is discarded.
	_check(log.progress("errands", "coins", 2) == 2, "coins 2 applied")
	_check(log.progress("errands", "coins", 5) == 1, "coins clamped")
	_check(log.progress("errands", "coins") == 0, "full objective no-op")
	_check(log.progress("errands", "nope") == 0, "unknown objective no-op")
	_check(log.progress("errands", "talk", 0) == 0, "zero amount no-op")
	_check(log.progress("errands", "talk", -1) == 0,
		"negative amount no-op")
	_check(log.state("errands") == "active", "still active before talk")
	_check(log.progress("errands", "talk") == 1, "talk applied")
	_check(log.state("errands") == "complete", "errands complete")
	_check(completed == ["errands"], "quest_completed once")
	_check(log.progress("errands", "coins") == 0,
		"progress after complete refused")
	_check(log.start_quest("errands") == ERR_UNAVAILABLE,
		"restart complete refused")

	# Fail, restart (progress resets), abandon.
	_check(log.start_quest("training") == OK, "training unlocked")
	_check(log.progress("training", "hits") == 1, "hit applied")
	_check(log.fail_quest("training") == OK, "fail training")
	_check(log.fail_quest("training") == ERR_UNAVAILABLE,
		"double fail refused")
	_check(log.start_quest("training") == OK, "restart failed quest")
	_check(log.objective_progress("training", "hits") == 0,
		"restart resets progress")
	_check(log.abandon_quest("training") == OK, "abandon training")
	_check(log.state("training") == "not_started", "abandoned state")

	# Save/load round-trip into a fresh log.
	_check(log.start_quest("training") == OK, "start training again")
	_check(log.progress("training", "hits", 2) == 2, "hits full")
	var path := "user://quest_test.cfg"
	_check(log.save(path) == OK, "save ok")
	var log2: RefCounted = Quests.new()
	_define_demo(log2)
	_check(log2.load(path) == OK, "load ok")
	_check(log2.state("errands") == "complete", "loaded errands complete")
	_check(log2.state("training") == "active", "loaded training active")
	_check(log2.objective_progress("training", "hits") == 2,
		"loaded hits progress")

	# Corrupt saves change nothing.
	var cfg := ConfigFile.new()
	cfg.set_value("errands", "state", "complete")
	cfg.set_value("errands", "progress", [3, 0])
	cfg.set_value("training", "state", "not_started")
	cfg.set_value("training", "progress", [0, 0])
	_check(cfg.save(path) == OK, "write corrupt save")
	_check(log2.load(path) == ERR_INVALID_DATA,
		"inconsistent complete refused")
	_check(log2.objective_progress("training", "hits") == 2,
		"state untouched after corrupt load")
	DirAccess.remove_absolute(path)
	_check(log2.load(path) == ERR_FILE_NOT_FOUND, "missing save reported")

	# Demo scene: errands auto-starts, tracker shows it.
	DirAccess.remove_absolute("user://quests.cfg")
	var scene: PackedScene = load("res://main.tscn")
	var main = scene.instantiate()
	root.add_child(main)
	await process_frame
	var tracker: Label = main.get_node("UI/Tracker")
	_check(tracker.text.contains("Errands [active]"),
		"tracker shows active errands")
	_check(tracker.text.contains("Collect coins 0/3"),
		"tracker shows coin objective")
	_check(tracker.text.contains("Training [not_started]"),
		"tracker shows locked training")
	main.queue_free()
	DirAccess.remove_absolute("user://quests.cfg")

	if _failures.is_empty():
		print("SAMPLE_QUEST_PASS")
		quit(0)
	else:
		printerr("SAMPLE_QUEST_FAIL: ", _failures.size(), " failures")
		quit(1)
