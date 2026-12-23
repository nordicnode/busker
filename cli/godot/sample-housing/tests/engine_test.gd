extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_HOUSING_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("place_furniture"),
		"place_furniture exists")
	var bound = false
	for event in InputMap.action_get_events(
			"place_furniture"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound,
		"place_furniture bound to physical Space")

	var house = load("res://housing.gd").new()
	house.placed.connect(
		func(item: String, x: int, y: int,
				rotated: bool) -> void:
			log.append("placed:%s:%d,%d:%s"
				% [item, x, y, rotated]))
	house.removed.connect(
		func(item: String, x: int, y: int) -> void:
			log.append("removed:%s:%d,%d"
				% [item, x, y]))
	check(house.gold() == 300
		and house.owned("rug") == 1
		and house.owned("chair") == 2
		and house.comfort() == 0
		and house.rating() == "bare"
		and house.free_tiles() == 68,
		"starts bare with starter inventory")

	# Refusals change nothing.
	check(house.buy("piano") \
		== ERR_INVALID_PARAMETER, "unknown buy")
	check(house.buy("bed", 3) == ERR_UNAVAILABLE,
		"cannot afford three beds")
	check(house.place("sofa", 0, 0) \
		== ERR_UNAVAILABLE, "place unowned sofa")
	check(house.place("rug", 8, 0) \
		== ERR_UNAVAILABLE, "rug out of bounds")
	check(house.place("chair", 4, 6) \
		== ERR_UNAVAILABLE, "door tile blocked")
	check(house.gold() == 300
		and house.placed_count() == 0,
		"refusals unchanged")

	# Decorate: rug, table, chairs, lamp, plant.
	check(house.place("rug", 1, 2) == OK, "rug")
	check(house.place("table", 2, 2) \
		== ERR_UNAVAILABLE, "overlap refused")
	check(house.place("table", 5, 1) == OK, "table")
	check(house.place("chair", 5, 2) == OK, "chair")
	check(house.place("chair", 6, 2) == OK, "chair2")
	check(house.place("lamp", 0, 0) == OK, "lamp")
	check(house.place("plant", 9, 0) == OK, "plant")
	# comfort 5+6+4+4+8+7=34 + 4 categories*5=54
	check(house.comfort() == 54
		and house.rating() == "comfy",
		"comfort 54 comfy")
	check(house.placement_at(2, 3)["item"] == "rug",
		"placement_at finds rug body")

	# Buy + rotated placement, move, remove.
	check(house.buy("bookshelf") == OK
		and house.gold() == 220, "buy bookshelf")
	check(house.place("bookshelf", 9, 2, true) == OK,
		"rotated bookshelf fits wall")
	check(house.move_at(9, 3, 0, 4, false) == OK,
		"move bookshelf")
	check(house.move_at(0, 4, 1, 2, false) \
		== ERR_UNAVAILABLE, "move onto rug refused")
	check(house.remove_at(5, 2) == "chair"
		and house.owned("chair") == 1, "remove chair")
	check(house.remove_at(5, 2) == "",
		"remove empty refused")
	check(house.sell("chair") == OK
		and house.gold() == 230, "sell chair half")

	# Save / load round-trip, corrupt, missing.
	var path = "user://housing_test.cfg"
	check(house.save_house(path) == OK, "save")
	var other = load("res://housing.gd").new()
	check(other.load_house(path) == OK
		and other.gold() == house.gold()
		and other.comfort() == house.comfort()
		and other.placed_count()
			== house.placed_count(), "load round-trip")
	var bad = ConfigFile.new()
	bad.set_value("house", "gold", -5)
	bad.save(path)
	check(other.load_house(path) \
		== ERR_INVALID_DATA
		and other.gold() == house.gold(),
		"corrupt refused untouched")
	check(other.load_house(
		"user://housing_missing.cfg") \
		== ERR_FILE_NOT_FOUND, "missing save")
	check(log.has("placed:rug:1,2:false")
		and log.has("removed:chair:5,2"),
		"signals logged")

	# Real Space press places through the demo.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var press = InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene._house.placed_count() >= 1,
		"demo Space places furniture")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_HOUSING_PASS")
		quit(0)
	else:
		print("SAMPLE_HOUSING_FAIL ", failures.size())
		quit(1)
