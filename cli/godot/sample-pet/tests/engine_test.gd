extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_PET_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func near(a: float, b: float) -> bool:
	return absf(a - b) < 0.001


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("pet_pet"),
		"pet_pet exists")
	var bound = false
	for event in InputMap.action_get_events(
			"pet_pet"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "pet_pet bound to physical Space")

	var pet = load("res://pet.gd").new()
	pet.fed.connect(
		func(food: String, favourite: bool) -> void:
			log.append("fed:%s:%s"
				% [food, favourite]))
	pet.became_sick.connect(
		func() -> void: log.append("sick"))
	pet.level_up.connect(
		func(level: int) -> void:
			log.append("level_up:%d" % level))
	check(pet.species() == "cat"
		and pet.pet_name() == "Mochi"
		and near(pet.satiety(), 70.0)
		and near(pet.happiness(), 60.0)
		and pet.gold() == 60 and pet.level() == 1
		and pet.day() == 1
		and pet.mood() == "content",
		"starts as Mochi the cat")

	# Refusals change nothing.
	check(pet.feed("pizza") \
		== ERR_INVALID_PARAMETER, "unknown food")
	check(pet.feed("cake") == ERR_UNAVAILABLE,
		"unowned cake")
	check(pet.play("feather") == ERR_UNAVAILABLE,
		"unowned feather")
	check(pet.train("spin") == ERR_UNAVAILABLE,
		"spin before sit/bond")
	check(pet.advance(0.0) \
		== ERR_INVALID_PARAMETER, "zero advance")
	check(pet.advance(25.0) \
		== ERR_INVALID_PARAMETER, "advance cap")
	check(pet.vet() == ERR_UNAVAILABLE,
		"healthy pet needs no vet")
	check(pet.bond_xp() == 0
		and near(pet.satiety(), 70.0),
		"refusals unchanged")

	# Favourite food, play, groom, stroke.
	check(pet.feed("fish") == OK, "feed fish")
	check(near(pet.satiety(), 100.0)
		and near(pet.happiness(), 70.0)
		and pet.bond_xp() == 3, "favourite delights")
	check(pet.feed("kibble") == ERR_UNAVAILABLE,
		"full pet refuses food")
	check(pet.play("yarn") == OK, "play yarn")
	check(near(pet.happiness(), 86.0)
		and near(pet.energy(), 70.0)
		and pet.bond_xp() == 7, "favourite toy")
	check(pet.groom() == OK
		and near(pet.cleanliness(), 95.0), "groom")
	check(pet.groom() == ERR_UNAVAILABLE,
		"already clean")
	check(pet.stroke() == OK
		and pet.bond_xp() == 10, "stroke")

	# Tricks in order, bond-gated.
	check(pet.train("sit") == OK, "learn sit")
	check(pet.perform_trick("sit") == OK,
		"perform sit")
	check(pet.train("spin") == ERR_UNAVAILABLE,
		"spin needs 20 bond")
	for i in 2:
		pet.stroke()
	check(pet.bond_xp() == 20 and pet.level() == 2,
		"level 2 at 20 bond")
	check(pet.train("spin") == OK, "learn spin")
	check(pet.tricks() == ["sit", "spin"],
		"tricks in order")

	# Buy, sleep, decay.
	check(pet.buy("cake") == OK
		and pet.gold() == 48, "buy cake")
	check(pet.sleep() == OK
		and pet.mood() == "sleepy", "sleep")
	check(pet.feed("cake") == ERR_UNAVAILABLE,
		"asleep refuses food")
	var energy_before: float = pet.energy()
	check(pet.advance(4.0) == OK
		and pet.energy() > energy_before,
		"sleep restores energy")
	check(pet.wake() == OK, "wake")
	check(pet.wake() == ERR_UNAVAILABLE,
		"double wake refused")

	# Neglect: sick, then vet.
	var neglected = load("res://pet.gd").new()
	neglected.became_sick.connect(
		func() -> void: log.append("sick"))
	check(neglected.advance(24.0) == OK
		and neglected.day() == 2
		and neglected.gold() == 80
		and near(neglected.health(), 67.0),
		"day 2 allowance, health slipping")
	check(neglected.advance(12.0) == OK
		and neglected.is_sick()
		and near(neglected.health(), 31.0),
		"neglect makes pet sick")
	check(neglected.vet() == OK
		and neglected.gold() == 50
		and near(neglected.health(), 60.0)
		and not neglected.is_sick(), "vet cures")

	# Adoption picks species before any care.
	var dog = load("res://pet.gd").new()
	check(dog.adopt("dog", "Rex") == OK
		and dog.feed("kibble") == OK
		and near(dog.satiety(), 95.0)
		and near(dog.happiness(), 70.0),
		"adopt dog, favourite kibble")
	check(dog.adopt("cat", "Mochi") \
		== ERR_UNAVAILABLE, "no re-adopt after care")

	# Save / load round-trip, corrupt, missing.
	var path = "user://pet_test.cfg"
	check(pet.save_pet(path) == OK, "save")
	var other = load("res://pet.gd").new()
	check(other.load_pet(path) == OK
		and other.pet_name() == pet.pet_name()
		and other.bond_xp() == pet.bond_xp()
		and other.tricks() == pet.tricks()
		and other.gold() == pet.gold(),
		"load round-trip")
	var bad = ConfigFile.new()
	bad.set_value("pet", "species", "dragon")
	bad.save(path)
	check(other.load_pet(path) \
		== ERR_INVALID_DATA
		and other.species() == "cat",
		"corrupt refused untouched")
	check(other.load_pet("user://pet_missing.cfg") \
		== ERR_FILE_NOT_FOUND, "missing save")
	check(log.has("fed:fish:true")
		and log.has("level_up:2")
		and log.has("sick"), "signals logged")

	# Real Space press strokes through the demo.
	DirAccess.remove_absolute("user://pet.cfg")
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	var bond_before: int = scene._pet.bond_xp()
	var press = InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene._pet.bond_xp() == bond_before + 1,
		"demo Space strokes pet")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_PET_PASS")
		quit(0)
	else:
		print("SAMPLE_PET_FAIL ", failures.size())
		quit(1)
