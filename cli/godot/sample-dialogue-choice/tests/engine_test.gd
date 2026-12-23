extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_DIALOGUE_CHOICE_PASS, exit 0.
## Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("restart_dialogue"),
		"restart_dialogue exists")
	var bound := false
	for event in InputMap.action_get_events(
			"restart_dialogue"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "restart_dialogue bound to Space")

	var dialogue = load(
		"res://dialogue_choice.gd").new()
	dialogue.choice_made.connect(
		func(choice_id: String, next_node: String) -> void:
			log.append("choice:%s:%s"
				% [choice_id, next_node]))
	dialogue.conversation_finished.connect(
		func(ending: String) -> void:
			log.append("finished:%s" % ending))
	check(dialogue.validate_graph(), "graph valid")
	check(dialogue.node_id() == "start"
		and dialogue.speaker() == "Gatekeeper"
		and dialogue.gold() == 30
		and dialogue.reputation() == 0
		and dialogue.choices().size() == 4
		and dialogue.available_choices().size() == 4
		and not dialogue.is_finished(),
		"starts at the gate")

	# Refusals change nothing.
	check(dialogue.choose("fly") \
		== ERR_INVALID_PARAMETER, "unknown choice")
	check(dialogue.choose("truth") \
		== ERR_INVALID_PARAMETER,
		"choice from another node")
	check(dialogue.choose_index(9) \
		== ERR_INVALID_PARAMETER, "bad index")
	check(dialogue.node_id() == "start"
		and dialogue.history().is_empty()
		and dialogue.total_choices() == 0,
		"refusals unchanged")

	# Honest path: greet, truth, negotiate, thank.
	check(dialogue.choose("greet") == OK
		and dialogue.reputation() == 2, "greet")
	check(dialogue.choose("truth") == OK
		and dialogue.has_flag("honest")
		and dialogue.reputation() == 7, "truth")
	check(dialogue.choose("negotiate") == OK
		and dialogue.gold() == 55
		and dialogue.reputation() == 12
		and dialogue.has_flag("helped"), "negotiate")
	check(dialogue.choose("thank") == OK
		and dialogue.is_finished()
		and dialogue.ending() == "welcomed"
		and dialogue.reputation() == 17
		and dialogue.completed() == 1
		and dialogue.endings_seen() == ["welcomed"],
		"welcomed ending")
	check(dialogue.choose("enter_open") \
		== ERR_UNAVAILABLE, "no choices after ending")
	check(dialogue.choices().is_empty(),
		"ending lists no choices")

	# Restart keeps records; bribe path spends gold.
	dialogue.restart()
	check(dialogue.node_id() == "start"
		and dialogue.gold() == 30
		and dialogue.completed() == 1
		and dialogue.total_choices() == 4,
		"restart keeps records")
	check(dialogue.choose("bribe_offer") == OK
		and dialogue.gold() == 10
		and dialogue.has_flag("bribed"), "bribe")
	check(dialogue.choose("enter_bribed") == OK
		and dialogue.ending() == "welcomed"
		and dialogue.completed() == 2
		and dialogue.endings_seen() == ["welcomed"],
		"bribed in, ending not duplicated")

	# Locked choices: sneak needs the lie, plead
	# needs reputation.
	dialogue.restart()
	dialogue.choose("greet")
	dialogue.choose("ask_work")
	dialogue.choose("refuse_errand")
	check(dialogue.node_id() == "gate_closed",
		"refused errand closes gate")
	var sneak_locked := false
	for choice in dialogue.choices():
		if choice["id"] == "sneak" \
				and not choice["available"] \
				and choice["lock_reason"] \
					== "needs flag lied":
			sneak_locked = true
	check(sneak_locked, "sneak locked with reason")
	check(dialogue.choose("sneak") == ERR_UNAVAILABLE
		and dialogue.node_id() == "gate_closed",
		"locked choice refused unchanged")
	# Reputation 2+2-5 = -1: plead locked too.
	check(dialogue.choose("plead") == ERR_UNAVAILABLE,
		"plead locked by reputation")
	check(dialogue.choose("leave_closed") == OK
		and dialogue.ending() == "left", "left ending")

	# Lie path sneaks; insult path can be arrested.
	dialogue.restart()
	dialogue.choose("greet")
	dialogue.choose("lie")
	dialogue.choose("refuse_errand")
	check(dialogue.choose("sneak") == OK
		and dialogue.ending() == "sneaked"
		and dialogue.has_flag("inside"), "sneaked")
	dialogue.restart()
	dialogue.choose("demand")
	check(dialogue.reputation() == -10, "demand")
	check(dialogue.choose("threaten") == OK
		and dialogue.ending() == "arrested"
		and dialogue.reputation() == -30, "arrested")
	check(dialogue.endings_seen().size() == 4,
		"all four endings seen")

	# Save / load round-trip, corrupt, missing.
	var path := "user://dialogue_choice_test.cfg"
	check(dialogue.save_dialogue(path) == OK, "save")
	var other = load("res://dialogue_choice.gd").new()
	check(other.load_dialogue(path) == OK
		and other.node_id() == "end_arrested"
		and other.is_finished()
		and other.completed() \
			== dialogue.completed()
		and other.endings_seen() \
			== dialogue.endings_seen()
		and other.history() == dialogue.history(),
		"load round-trip")
	var bad := ConfigFile.new()
	bad.set_value("dialogue_choice", "node", "nowhere")
	bad.save(path)
	check(other.load_dialogue(path) \
		== ERR_INVALID_DATA
		and other.node_id() == "end_arrested",
		"corrupt refused untouched")
	check(other.load_dialogue(
		"user://dialogue_choice_missing.cfg") \
		== ERR_FILE_NOT_FOUND, "missing save")
	check(log.has("choice:greet:ask_name")
		and log.has("finished:welcomed")
		and log.has("finished:arrested"),
		"signals logged")

	# Real Space press restarts through the demo.
	DirAccess.remove_absolute(
		"user://dialogue_choice.cfg")
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	scene._dialogue.choose("greet")
	check(scene._dialogue.node_id() == "ask_name",
		"demo advanced")
	var press := InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene._dialogue.node_id() == "start",
		"demo Space restarts")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_DIALOGUE_CHOICE_PASS")
		quit(0)
	else:
		print("SAMPLE_DIALOGUE_CHOICE_FAIL ",
			failures.size())
		quit(1)
