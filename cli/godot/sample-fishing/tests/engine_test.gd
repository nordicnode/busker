extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_FISHING_PASS, exit 0. Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func wait_bite(rod: RefCounted) -> void:
	var guard = 0
	while rod.state() == "waiting" and guard < 400:
		rod.advance(0.05)
		guard += 1


func play(rod: RefCounted, mode: String) -> void:
	var guard = 0
	while rod.state() == "reeling" and guard < 2400:
		var reel = false
		if mode == "smart":
			reel = not rod.is_struggling()
		elif mode == "hold":
			reel = true
		rod.advance(0.05, reel)
		guard += 1


func _init() -> void:
	_run()


func _run() -> void:
	check(InputMap.has_action("cast_hook"),
		"cast_hook exists")
	var bound = false
	for event in InputMap.action_get_events("cast_hook"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "cast_hook bound to physical Space")

	var rod = load("res://fishing.gd").new()
	rod.bite.connect(func() -> void:
		log.append("bite"))
	rod.caught.connect(
		func(species: String, _w: float,
				_v: int) -> void:
			log.append("caught:" + species))
	rod.escaped.connect(func(reason: String) -> void:
		log.append("escaped:" + reason))
	rod.missed.connect(func() -> void:
		log.append("missed"))
	check(rod.state() == "idle"
		and rod.bait() == "worm"
		and rod.caught_count() == 0,
		"starts idle with worm")
	check(rod.cast(-0.1) == ERR_INVALID_PARAMETER,
		"negative power refused")
	check(rod.cast(1.1) == ERR_INVALID_PARAMETER,
		"over power refused")
	check(rod.hook() == ERR_UNAVAILABLE,
		"hook while idle refused")
	check(rod.set_bait("cheese")
		== ERR_INVALID_PARAMETER,
		"unknown bait refused")
	check(rod.state() == "idle" and rod.casts() == 0,
		"refusals changed nothing")

	# Default seed, mid cast: trout, bite ~2.85 s.
	check(rod.cast(0.5) == OK
		and rod.zone() == "mid"
		and absf(rod.cast_distance_m() - 30.0) < 0.01,
		"mid cast 30 m")
	check(rod.cast(0.5) == ERR_UNAVAILABLE,
		"second cast refused")
	check(rod.hook() == ERR_UNAVAILABLE,
		"early hook refused")
	wait_bite(rod)
	check(rod.state() == "bite" and log.has("bite"),
		"bite arrives")
	check(rod.hook() == OK and rod.tension() == 10.0,
		"perfect hook, tension 10")
	play(rod, "smart")
	check(rod.state() == "idle"
		and rod.caught_count() == 1
		and rod.biggest_species() == "trout"
		and rod.total_value() == 18
		and log.has("caught:trout"),
		"smart reeling lands the trout")

	# Holding through struggles snaps a deep bass.
	var deep = load("res://fishing.gd").new()
	deep.escaped.connect(func(reason: String) -> void:
		log.append("deep:" + reason))
	deep.cast(1.0)
	check(deep.zone() == "deep", "deep cast zone")
	wait_bite(deep)
	deep.hook()
	play(deep, "hold")
	check(deep.caught_count() == 0
		and deep.escaped_count() == 1
		and log.has("deep:snapped"),
		"holding snaps the line")

	# Never reeling spools out; missing the window
	# counts a miss; late hook starts hotter.
	var lazy = load("res://fishing.gd").new()
	lazy.cast(0.1)
	wait_bite(lazy)
	lazy.advance(0.5)
	check(lazy.state() == "bite"
		and lazy.hook() == OK
		and lazy.tension() == 25.0,
		"late hook, tension 25")
	play(lazy, "never")
	check(lazy.escaped_count() == 1,
		"never reeling spools out")
	var slow = load("res://fishing.gd").new()
	slow.cast(0.5)
	wait_bite(slow)
	slow.advance(1.0)
	check(slow.state() == "idle"
		and slow.missed_count() == 1,
		"missed window counted")

	# Bait cycle + known rare roll.
	var rare = load("res://fishing.gd").new()
	check(rare.cycle_bait() == "lure"
		and rare.cycle_bait() == "fly"
		and rare.cycle_bait() == "worm",
		"bait cycles worm/lure/fly")
	check(rare.reseed(1929) == OK, "reseed ok")
	rare.cast(1.0)
	wait_bite(rare)
	rare.hook()
	play(rare, "smart")
	check(rare.biggest_species() == "koi",
		"seed 1929 deep lands the koi")

	# Records save/load round-trip, corrupt, missing.
	var path = "user://fishing_engine_test.cfg"
	check(rod.save_records(path) == OK, "records save")
	var other = load("res://fishing.gd").new()
	check(other.load_records(path) == OK
		and other.caught_count() == 1
		and other.biggest_species() == "trout",
		"records load round-trip")
	var bad = ConfigFile.new()
	bad.set_value("records", "caught_count", 1)
	bad.set_value("records", "total_weight_kg", 1.0)
	bad.set_value("records", "biggest_species",
		"shark")
	bad.set_value("records", "biggest_weight_kg", 1.0)
	bad.set_value("records", "total_value", 10)
	bad.save(path)
	check(other.load_records(path) == ERR_INVALID_DATA
		and other.biggest_species() == "trout",
		"corrupt records refused untouched")
	check(other.load_records(
		"user://fishing_missing_xyz.cfg")
		== ERR_FILE_NOT_FOUND, "missing records")

	# Demo scene: real Space press casts.
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	check(scene.rod.state() == "idle",
		"demo starts idle")
	var press = InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene.rod.state() == "waiting",
		"Space press casts in demo")

	if failures.is_empty():
		print("SAMPLE_FISHING_PASS")
		quit(0)
	else:
		print("SAMPLE_FISHING_FAIL: ",
			failures.size(), " failures")
		quit(1)
