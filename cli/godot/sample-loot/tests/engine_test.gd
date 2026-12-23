extends SceneTree
## Headless engine test — run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_LOOT_PASS, exit 0.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _craft_save(path: String, pity: int,
		rng: int, owned: Array) -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("loot", "pity", pity)
	cfg.set_value("loot", "total_rolls", 0)
	cfg.set_value("loot", "rng_state", rng)
	cfg.set_value("loot", "owned", owned)
	cfg.set_value("loot", "dup_protection", true)
	cfg.save(path)


func _run() -> void:
	check(InputMap.has_action("roll_loot"),
		"roll_loot exists")
	var bound = false
	for event in InputMap.action_get_events(
			"roll_loot"):
		if event is InputEventKey \
				and event.physical_keycode \
					== KEY_SPACE:
			bound = true
	check(bound, "roll_loot bound to Space")

	var loot = load("res://loot.gd").new(42)
	check(loot.validate_table() == OK
		and loot.total_weight() == 190,
		"table valid, weight 190")

	# Seeded sequence exact (protection off so
	# the pool never changes).
	loot.set_duplicate_protection(false)
	var ids: Array = []
	var counts: Array = []
	for i in 6:
		var result: Dictionary = loot.roll()
		ids.append(result["item_id"])
		counts.append(result["count"])
	check(ids == ["chainmail", "rusty_sword",
			"dragon_armor", "wooden_shield",
			"health_potion", "wooden_shield"]
		and counts == [1, 1, 1, 1, 3, 1],
		"seed 42 sequence exact")
	check(loot.total_rolls() == 6
		and loot.pity_counter() == 6,
		"counters after sequence")

	# Distribution over a fixed seed: exact
	# counts, not statistical.
	loot.reset(42)
	loot.set_duplicate_protection(false)
	var tiers: Dictionary = {}
	var triggers: int = 0
	for i in 1000:
		var result2: Dictionary = loot.roll()
		tiers[result2["tier"]] = int(
			tiers.get(result2["tier"], 0)) + 1
		if bool(result2["pity_triggered"]):
			triggers += 1
	check(tiers == {"common": 536,
			"uncommon": 308, "rare": 98,
			"epic": 31, "legendary": 27}
		and triggers == 16
		and loot.pity_counter() == 15,
		"1000-roll distribution exact")

	# Pity triggers at the cap and resets.
	var path = "user://loot_engine_test.cfg"
	_craft_save(path, 49, 7, [])
	var pity_loot = load("res://loot.gd").new(1)
	pity_loot.pity_triggered.connect(
		func(item_id: String) -> void:
			log.append("pity:" + item_id))
	check(pity_loot.load_loot(path) == OK,
		"crafted pity save loads")
	var pity_result: Dictionary = \
		pity_loot.roll()
	check(bool(pity_result["pity_triggered"])
		and pity_result["item_id"] == "excalibur"
		and pity_result["tier"] == "legendary"
		and pity_loot.pity_counter() == 0
		and log.has("pity:excalibur"),
		"pity forces legendary, resets")

	# Pity due but legendaries owned under
	# protection: normal roll, stays due.
	_craft_save(path, 49, 7,
		["excalibur", "aegis"])
	var blocked = load("res://loot.gd").new(1)
	blocked.load_loot(path)
	var blocked_result: Dictionary = \
		blocked.roll()
	check(bool(blocked_result["ok"])
		and not bool(
			blocked_result["pity_triggered"])
		and blocked_result["tier"] \
			!= "legendary"
		and blocked.pity_counter() == 49,
		"pity stays due when top owned")

	# Duplicate protection excludes owned
	# uniques; consumables still drop.
	loot.reset(42)
	check(loot.duplicate_protection(),
		"protection on by default")
	loot.mark_owned("chainmail")
	var first: Dictionary = loot.roll()
	check(first["item_id"] != "chainmail",
		"owned unique excluded")
	check(loot.mark_owned("health_potion")
		== ERR_INVALID_PARAMETER
		and loot.mark_owned("nope")
			== ERR_INVALID_PARAMETER,
		"mark_owned refusals")

	# Invalid tables refused whole.
	var before: int = loot.total_weight()
	check(loot.set_table([{"id": "x",
			"title": "X", "tier": "common",
			"weight": 0, "count_min": 1,
			"count_max": 1, "unique": true}])
		== ERR_INVALID_DATA
		and loot.total_weight() == before,
		"zero weight / no legendary refused")

	# Empty pool refusal advances nothing.
	var solo = load("res://loot.gd").new(3)
	check(solo.set_table([{"id": "only",
			"title": "Only",
			"tier": "legendary", "weight": 5,
			"count_min": 2, "count_max": 2,
			"unique": true}]) == OK,
		"custom table accepted")
	var solo_first: Dictionary = solo.roll()
	check(bool(solo_first["ok"])
		and solo_first["count"] == 2,
		"solo roll")
	var rng_before: int = solo.rng_state()
	var solo_second: Dictionary = solo.roll()
	check(not bool(solo_second["ok"])
		and int(solo_second["error"]) \
			== ERR_UNAVAILABLE
		and solo.total_rolls() == 1
		and solo.rng_state() == rng_before,
		"empty pool refused, RNG untouched")
	check(solo.roll_many(0).is_empty()
		and solo.roll_many(21).is_empty(),
		"roll_many bounds")

	# Persistence round-trip + corrupt refused.
	loot.reset(42)
	loot.roll()
	loot.roll()
	check(loot.save_loot(path) == OK, "save")
	var fresh = load("res://loot.gd").new(9)
	check(fresh.load_loot(path) == OK
		and fresh.total_rolls() == 2
		and fresh.rng_state() \
			== loot.rng_state()
		and fresh.owned_ids() \
			== loot.owned_ids(),
		"load round-trip")
	var bad := ConfigFile.new()
	bad.set_value("loot", "pity", 50)
	bad.set_value("loot", "total_rolls", 2)
	bad.set_value("loot", "rng_state", 1)
	bad.set_value("loot", "owned", [])
	bad.set_value("loot", "dup_protection", true)
	bad.save(path)
	check(fresh.load_loot(path)
		== ERR_INVALID_DATA
		and fresh.total_rolls() == 2,
		"corrupt refused unchanged")
	DirAccess.remove_absolute(path)
	check(fresh.load_loot(path)
		== ERR_FILE_NOT_FOUND, "missing save")

	# Demo scene loads.
	DirAccess.remove_absolute("user://loot.cfg")
	var scene = load("res://main.tscn") \
		.instantiate()
	root.add_child(scene)
	await process_frame
	check(scene._loot.total_rolls() == 0,
		"demo fresh")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_LOOT_PASS")
		quit(0)
	else:
		print("SAMPLE_LOOT_FAIL ",
			failures.size())
		quit(1)
