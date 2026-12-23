extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_COOKING_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("collect_dish"),
		"collect_dish exists")
	var bound := false
	for event in InputMap.action_get_events(
			"collect_dish"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "collect_dish bound to physical Space")

	var kitchen = load("res://cooking.gd").new()
	kitchen.dish_ready.connect(
		func(burner: int, recipe: String) -> void:
			log.append("ready:%d:%s" % [burner, recipe]))
	kitchen.dish_burnt.connect(
		func(burner: int, recipe: String) -> void:
			log.append("burnt:%d:%s" % [burner, recipe]))
	kitchen.dish_collected.connect(
		func(burner: int, key: String,
				quality: String) -> void:
			log.append("collected:%d:%s:%s"
				% [burner, key, quality]))
	check(kitchen.gold() == 100
		and kitchen.satiety() == 50
		and kitchen.pantry("flour") == 6
		and kitchen.free_burner() == 0,
		"starts with 100 gold, stocked pantry")
	check(kitchen.start_cooking("soup") == -1,
		"unknown recipe refused")
	check(kitchen.collect(0) == "",
		"collect empty burner refused")
	check(kitchen.advance(-1.0) \
		== ERR_INVALID_PARAMETER,
		"negative delta refused")

	# Salad: ready at 5 s, perfect until 8 s.
	check(kitchen.start_cooking("salad") == 0,
		"salad starts on burner 0")
	check(kitchen.pantry("tomato") == 1
		and kitchen.pantry("carrot") == 3,
		"ingredients consumed atomically")
	kitchen.advance(8.0)
	check(kitchen.burner_state(0) == "ready",
		"salad ready")
	check(kitchen.collect(0) == "salad:perfect",
		"perfect-window collect")
	check(kitchen.dish_value("salad:perfect") == 30,
		"perfect dish worth double")
	check(kitchen.eat("salad:perfect") == OK
		and kitchen.satiety() == 72,
		"eating restores satiety")

	# Bread left alone burns at ready + 15 s.
	kitchen.start_cooking("bread")
	kitchen.advance(25.0)
	check(kitchen.burner_state(0) == "burnt"
		and kitchen.burnt_total() == 1,
		"bread burns")
	kitchen.advance(100.0)
	check(kitchen.burner_elapsed(0) == 25.0,
		"burnt dish stops ageing")
	check(kitchen.collect(0) == "burnt_food",
		"burnt food collectable")
	check(kitchen.sell_all() == 1
		and kitchen.gold() == 101,
		"sell burnt food")

	# Both burners busy refuses; events in order.
	check(kitchen.start_cooking("pie") == 0
		and kitchen.start_cooking("salad") == 1,
		"both burners start")
	check(kitchen.start_cooking("bread") == -1
		and kitchen.pantry("flour") == 2,
		"full burners refuse, nothing spent")
	kitchen.advance(30.0)
	check(log == ["ready:0:salad",
		"collected:0:salad:perfect:perfect",
		"ready:0:bread", "burnt:0:bread",
		"collected:0:burnt_food:burnt",
		"ready:1:salad", "burnt:1:salad",
		"ready:0:pie"],
		"ready/burnt events in chronological order")
	check(kitchen.collect(0) == "pie:perfect"
		and kitchen.collect(1) == "burnt_food",
		"collect both burners")

	# Save / load round-trip, corrupt, missing.
	var path := "user://cooking_engine_test.cfg"
	check(kitchen.save_kitchen(path) == OK,
		"save kitchen")
	var other = load("res://cooking.gd").new()
	check(other.load_kitchen(path) == OK
		and other.gold() == kitchen.gold()
		and other.dish_count("pie:perfect") == 1
		and other.cooked_total() \
			== kitchen.cooked_total(),
		"load round-trip")
	var bad := ConfigFile.new()
	bad.load(path)
	bad.set_value("kitchen", "satiety", 101)
	bad.save(path)
	check(other.load_kitchen(path) == ERR_INVALID_DATA
		and other.gold() == kitchen.gold(),
		"corrupt kitchen refused untouched")
	check(other.load_kitchen(
		"user://cooking_missing_xyz.cfg")
		== ERR_FILE_NOT_FOUND, "missing kitchen")

	# Demo scene: 2 cooks salad, Space collects it
	# once ready.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	scene._kitchen.reset()
	var press := InputEventKey.new()
	press.physical_keycode = KEY_2
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene._kitchen.burner_state(0) == "cooking"
		and scene._kitchen.burner_recipe(0) == "salad",
		"2 starts salad in demo")
	scene._kitchen.advance(5.0)
	var space := InputEventKey.new()
	space.physical_keycode = KEY_SPACE
	space.pressed = true
	Input.parse_input_event(space)
	await process_frame
	await process_frame
	check(scene._kitchen.dish_count("salad:perfect")
		== 1, "Space collects ready dish in demo")

	if failures.is_empty():
		print("SAMPLE_COOKING_PASS")
		quit(0)
	else:
		print("SAMPLE_COOKING_FAIL: ",
			failures.size(), " failures")
		quit(1)
