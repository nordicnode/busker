extends SceneTree
## Headless engine test — run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_WAVE_PASS, exit 0.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _clear_active(wave) -> void:
	var guard = 0
	while wave.state() == "active":
		guard += 1
		if guard > 1000:
			check(false, "clear guard")
			return
		if wave.queue_remaining() > 0:
			wave.advance(30.0)
		while wave.alive() > 0:
			wave.notify_death()


func _run() -> void:
	check(InputMap.has_action("start_wave"),
		"start_wave exists")
	var bound = false
	for event in InputMap.action_get_events(
			"start_wave"):
		if event is InputEventKey \
				and event.physical_keycode \
					== KEY_SPACE:
			bound = true
	check(bound, "start_wave bound to Space")

	var wave = load("res://wave.gd").new()
	check(wave.validate_waves() == OK,
		"waves valid")
	check(wave.composition(1) == {"grunt": 6}
		and wave.composition(2) \
			== {"grunt": 6, "runner": 4}
		and wave.composition(5) \
			== {"grunt": 6, "runner": 6,
				"spitter": 6, "brute": 5},
		"budget composition exact")
	check(wave.composition_cost(3) == 200
		and wave.composition(0).is_empty()
		and wave.composition(6).is_empty(),
		"composition bounds")
	wave.spawn_requested.connect(
		func(enemy_id: String, point: int,
				n: int) -> void:
			log.append("spawn:%d:%s:%d"
				% [n, enemy_id, point]))
	wave.wave_cleared.connect(
		func(n: int) -> void:
			log.append("cleared:%d" % n))
	wave.all_cleared.connect(
		func(score: int) -> void:
			log.append("all:%d" % score))
	wave.early_called.connect(
		func(bonus: int) -> void:
			log.append("early:%d" % bonus))

	check(wave.state() == "idle"
		and wave.notify_death()
			== ERR_UNAVAILABLE
		and wave.call_early()
			== ERR_UNAVAILABLE,
		"idle refusals")
	check(wave.start() == OK, "start")
	check(wave.state() == "active"
		and wave.current_wave() == 1
		and wave.alive() == 1
		and wave.queue_remaining() == 5
		and log.has("spawn:1:grunt:0"),
		"first spawn immediate")
	check(wave.start() == ERR_UNAVAILABLE
		and wave.call_early()
			== ERR_UNAVAILABLE,
		"running refusals")
	wave.advance(1.0)
	check(wave.alive() == 2
		and log.has("spawn:1:grunt:1"),
		"interval + point round-robin")
	wave.advance(10.0)
	check(wave.alive() == 6
		and wave.queue_remaining() == 0,
		"queue drained")
	for i in 5:
		wave.notify_death()
	check(wave.state() == "active"
		and wave.alive() == 1,
		"no clear while alive")
	wave.notify_death()
	check(wave.state() == "intermission"
		and absf(wave.intermission_remaining()
			- 5.0) < 0.000001
		and log.has("cleared:1"),
		"clear to intermission")

	# Early call: 3s left = 30 bonus.
	wave.advance(2.0)
	check(wave.call_early() == OK
		and wave.score() == 30
		and log.has("early:30")
		and wave.current_wave() == 2
		and wave.alive() == 1
		and wave.queue_remaining() == 9,
		"early call bonus + wave 2")

	# Summon must die too.
	_clear_active(wave)
	check(wave.state() == "intermission",
		"wave 2 cleared")
	wave.advance(5.0)
	check(wave.current_wave() == 3
		and wave.state() == "active",
		"intermission auto-start")
	check(wave.notify_spawned() == OK,
		"summon registered")
	var alive_before: int = wave.alive()
	wave.advance(30.0)
	while wave.alive() > 1:
		wave.notify_death()
	check(wave.state() == "active"
		and alive_before >= 2,
		"summon blocks clear")
	wave.notify_death()
	check(wave.state() == "intermission",
		"wave 3 cleared after summon")

	# Finish the run; all-clear exactly once.
	var guard = 0
	while wave.state() != "finished":
		guard += 1
		if guard > 100:
			check(false, "finish guard")
			break
		if wave.state() == "intermission":
			wave.advance(30.0)
		elif wave.state() == "active":
			_clear_active(wave)
	check(log.count("all:30") == 1
		and wave.best_wave() == 5
		and wave.best_score() == 30
		and wave.spawned_total() == 67
		and wave.killed_total() == 67,
		"all cleared once, records")
	check(wave.advance(0.0)
		== ERR_INVALID_PARAMETER
		and wave.advance(30.1)
			== ERR_INVALID_PARAMETER,
		"delta refusals")

	# Persistence round-trip + corrupt refused.
	var path = "user://wave_engine_test.cfg"
	DirAccess.remove_absolute(path)
	check(wave.load_wave(path)
		== ERR_FILE_NOT_FOUND, "missing save")
	check(wave.save_wave(path) == OK, "save")
	var fresh = load("res://wave.gd").new()
	check(fresh.load_wave(path) == OK
		and fresh.best_wave() == 5
		and fresh.best_score() == 30,
		"load round-trip")
	var bad := ConfigFile.new()
	bad.set_value("wave", "best_wave", 99)
	bad.set_value("wave", "best_score", 30)
	bad.save(path)
	check(fresh.load_wave(path)
		== ERR_INVALID_DATA
		and fresh.best_wave() == 5,
		"corrupt refused unchanged")
	DirAccess.remove_absolute(path)

	# Demo scene loads idle.
	DirAccess.remove_absolute("user://wave.cfg")
	var scene = load("res://main.tscn") \
		.instantiate()
	root.add_child(scene)
	await process_frame
	check(scene._wave.state() == "idle",
		"demo idle")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_WAVE_PASS")
		quit(0)
	else:
		print("SAMPLE_WAVE_FAIL ",
			failures.size())
		quit(1)
