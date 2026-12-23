extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_FARMING_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("water_plot"),
		"water_plot exists")
	var bound := false
	for event in InputMap.action_get_events("water_plot"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "water_plot bound to physical Space")

	var farm = load("res://farming.gd").new()
	farm.crop_mature.connect(
		func(index: int, crop: String) -> void:
			log.append("mature:%d:%s" % [index, crop]))
	farm.crop_withered.connect(
		func(index: int, crop: String) -> void:
			log.append("withered:%d:%s" % [index, crop]))
	farm.harvested.connect(
		func(index: int, crop: String, count: int) -> void:
			log.append("harvested:%d:%s:%d"
				% [index, crop, count]))
	check(farm.day() == 1 and farm.season() == "spring"
		and farm.gold() == 100
		and farm.seeds("wheat") == 6,
		"starts day 1 spring, 100 gold")
	check(farm.till(-1) == ERR_INVALID_PARAMETER,
		"negative index refused")
	check(farm.till(12) == ERR_INVALID_PARAMETER,
		"index past field refused")
	check(farm.plant(0, "wheat") == ERR_UNAVAILABLE,
		"plant untilled refused")
	check(farm.water(0) == ERR_UNAVAILABLE,
		"water untilled refused")
	check(farm.harvest(0) == ERR_UNAVAILABLE,
		"harvest empty refused")
	check(farm.buy_seed("rice") == ERR_INVALID_PARAMETER,
		"unknown seed refused")
	check(farm.buy_seed("wheat", 0)
		== ERR_INVALID_PARAMETER, "zero count refused")
	check(farm.sell_all() == -1, "nothing to sell")
	check(farm.gold() == 100 and farm.day() == 1,
		"refusals changed nothing")

	# Wheat: till, plant, water two days, harvest, sell.
	check(farm.till(0) == OK, "till ok")
	check(farm.till(0) == ERR_UNAVAILABLE,
		"re-till refused")
	check(farm.plant(0, "tomato") == ERR_UNAVAILABLE,
		"tomato out of season in spring")
	check(farm.plant(0, "wheat") == OK, "plant wheat")
	check(farm.seeds("wheat") == 5, "seed consumed")
	check(farm.water(0) == OK, "water ok")
	check(farm.water(0) == ERR_UNAVAILABLE,
		"double water refused")
	farm.advance_day()
	check(farm.day() == 2
		and farm.plot_state(0) == "growing"
		and farm.growth(0) == 1
		and not farm.is_watered(0),
		"one watered day grows once, dries overnight")
	farm.water(0)
	farm.advance_day()
	check(farm.plot_state(0) == "mature"
		and log.has("mature:0:wheat"),
		"wheat mature on day 3")
	check(farm.harvest(0) == OK
		and farm.produce("wheat") == 3
		and farm.plot_state(0) == "tilled"
		and log.has("harvested:0:wheat:3"),
		"harvest yields 3, plot tilled again")
	check(farm.sell_all() == 27 and farm.gold() == 127
		and farm.total_earned() == 27,
		"sell all for 27")

	# Dry days wither; rain waters everything.
	var dry = load("res://farming.gd").new()
	dry.crop_withered.connect(
		func(index: int, crop: String) -> void:
			log.append("dry:%d:%s" % [index, crop]))
	dry.till(0)
	dry.plant(0, "carrot")
	dry.advance_day()
	dry.advance_day()
	check(dry.plot_state(0) == "growing",
		"two dry days still growing")
	dry.advance_day()
	check(dry.plot_state(0) == "withered"
		and log.has("dry:0:carrot"),
		"third dry day withers")
	check(dry.clear(0) == OK
		and dry.plot_state(0) == "tilled",
		"clear withered back to tilled")
	for i in 3:
		dry.till(i)
		dry.plant(i, "wheat")
	dry.advance_day(true)
	dry.advance_day(true)
	check(dry.plot_state(0) == "mature"
		and dry.plot_state(1) == "mature"
		and dry.plot_state(2) == "mature",
		"rain grows the whole field")

	# Overripe mature crop withers after the limit.
	var ripe = load("res://farming.gd").new()
	ripe.till(0)
	ripe.plant(0, "wheat")
	ripe.water(0)
	ripe.advance_day()
	ripe.water(0)
	ripe.advance_day()
	for i in 3:
		ripe.advance_day()
	check(ripe.plot_state(0) == "mature",
		"mature holds through ripe limit")
	ripe.advance_day()
	check(ripe.plot_state(0) == "withered",
		"overripe withers")

	# Seasons gate planting; winter plants nothing.
	var year = load("res://farming.gd").new()
	for i in 7:
		year.advance_day()
	check(year.day() == 8 and year.season() == "summer",
		"summer starts day 8")
	year.till(0)
	year.till(1)
	check(year.plant(0, "tomato") == OK,
		"tomato plants in summer")
	check(year.plant(1, "carrot") == ERR_UNAVAILABLE,
		"carrot refused in summer")
	for i in 14:
		year.advance_day()
	check(year.season() == "winter", "winter day 22")
	year.till(2)
	check(year.plant(2, "wheat") == ERR_UNAVAILABLE,
		"nothing plants in winter")

	# Economy refusals.
	var poor = load("res://farming.gd").new()
	check(poor.buy_seed("pumpkin", 4)
		== ERR_UNAVAILABLE, "cannot afford 4 pumpkin")
	check(poor.gold() == 100, "gold untouched")
	check(poor.buy_seed("wheat", 2) == OK
		and poor.gold() == 90
		and poor.seeds("wheat") == 8,
		"buy two wheat seeds")

	# Save/load round-trip, corrupt, missing.
	var path := "user://farming_engine_test.cfg"
	check(farm.save_farm(path) == OK, "farm save")
	var other = load("res://farming.gd").new()
	check(other.load_farm(path) == OK
		and other.day() == farm.day()
		and other.gold() == 127
		and other.plot_state(0) == "tilled",
		"farm load round-trip")
	var bad := ConfigFile.new()
	bad.set_value("farm", "day", 0)
	bad.set_value("farm", "gold", 50)
	bad.set_value("farm", "harvested_total", 0)
	bad.set_value("farm", "total_earned", 0)
	for crop in ["wheat", "carrot", "tomato",
			"pumpkin"]:
		bad.set_value("seeds", crop, 1)
		bad.set_value("produce", crop, 0)
	bad.set_value("plots", "states",
		["untilled", "untilled", "untilled",
			"untilled", "untilled", "untilled",
			"untilled", "untilled", "untilled",
			"untilled", "untilled", "untilled"])
	bad.set_value("plots", "crops",
		["", "", "", "", "", "", "", "", "", "",
			"", ""])
	bad.set_value("plots", "growths",
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
	bad.set_value("plots", "watered",
		[false, false, false, false, false, false,
			false, false, false, false, false,
			false])
	bad.set_value("plots", "drys",
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
	bad.set_value("plots", "ripes",
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
	bad.save(path)
	check(other.load_farm(path) == ERR_INVALID_DATA
		and other.gold() == 127,
		"corrupt farm refused untouched")
	check(other.load_farm(
		"user://farming_missing_xyz.cfg")
		== ERR_FILE_NOT_FOUND, "missing farm")

	# Demo scene: T tills, 1 plants, Space waters.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	scene.farm.reset()
	scene.cursor = 0
	for code in [KEY_T, KEY_1, KEY_SPACE]:
		var press := InputEventKey.new()
		press.physical_keycode = code
		press.pressed = true
		Input.parse_input_event(press)
		await process_frame
		await process_frame
	check(scene.farm.plot_state(0) == "growing"
		and scene.farm.plot_crop(0) == "wheat"
		and scene.farm.is_watered(0),
		"T/1/Space till, plant and water in demo")

	if failures.is_empty():
		print("SAMPLE_FARMING_PASS")
		quit(0)
	else:
		print("SAMPLE_FARMING_FAIL: ",
			failures.size(), " failures")
		quit(1)
