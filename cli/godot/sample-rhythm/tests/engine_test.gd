extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on
## authoring VM; E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> \
##       --script res://tests/engine_test.gd
## Expect SAMPLE_RHYTHM_PASS, exit 0.
## Verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run()


func _play_perfect(rhythm) -> void:
	var guard = 0
	while rhythm.state() in ["countdown", "playing"]:
		guard += 1
		if guard > 10000:
			check(false, "perfect play guard")
			return
		if rhythm.state() == "countdown":
			rhythm.advance(rhythm.countdown())
			continue
		var targets: Array = []
		for note in rhythm.notes():
			if note["state"] == "pending":
				targets.append(note["time"])
			elif note["state"] == "holding":
				targets.append(note["hold_end"])
		if targets.is_empty():
			rhythm.advance(minf(5.0,
				rhythm.song_length()
					- rhythm.song_time() + 0.01))
			continue
		var wait = float(targets.min()) \
			- rhythm.song_time()
		if wait > 0.0:
			rhythm.advance(minf(wait, 5.0))
			continue
		for note in rhythm.notes():
			if note["state"] == "holding" \
					and rhythm.song_time() \
						>= note["hold_end"] - 0.001:
				rhythm.release(note["lane"])
		for note in rhythm.notes():
			if note["state"] == "pending" \
					and absf(note["time"]
						- rhythm.song_time()) \
						< 0.001:
				rhythm.press(note["lane"])


func _run() -> void:
	check(InputMap.has_action("start_pause"),
		"start_pause exists")
	var bound = false
	for event in InputMap.action_get_events(
			"start_pause"):
		if event is InputEventKey \
				and event.physical_keycode == KEY_SPACE:
			bound = true
	check(bound, "start_pause bound to Space")

	var rhythm = load("res://rhythm.gd").new()
	rhythm.song_finished.connect(
		func(chart_id: String, grade: String,
				score: int) -> void:
			log.append("finished:%s:%s:%d"
				% [chart_id, grade, score]))
	rhythm.song_failed.connect(
		func(chart_id: String) -> void:
			log.append("failed:" + chart_id))
	check(rhythm.validate_charts(), "charts valid")
	check(rhythm.state() == "idle"
		and rhythm.press(0) == ERR_UNAVAILABLE
		and rhythm.start("nope")
			== ERR_INVALID_PARAMETER,
		"idle refusals")

	# Countdown, then judgement windows.
	check(rhythm.start("first_steps") == OK
		and rhythm.state() == "countdown"
		and rhythm.note_count() == 29,
		"start first_steps")
	check(rhythm.press(0) == ERR_UNAVAILABLE,
		"press during countdown refused")
	rhythm.advance(1.5)
	check(rhythm.state() == "playing"
		and is_equal_approx(rhythm.song_time(), 0.0),
		"countdown ends at song time 0")
	rhythm.advance(2.4)
	check(rhythm.press(0) == OK
		and rhythm.last_judgement() == "perfect"
		and rhythm.score() == 300
		and rhythm.combo() == 1, "perfect hit")
	rhythm.advance(0.67)
	rhythm.press(1)
	check(rhythm.last_judgement() == "great",
		"great hit at +70ms")
	# Stray press breaks combo, costs health.
	var health = rhythm.health()
	rhythm.press(0)
	check(rhythm.last_judgement() == "stray"
		and rhythm.combo() == 0
		and rhythm.strays() == 1
		and rhythm.health() == health - 2,
		"stray breaks combo")
	# Pause freezes everything.
	check(rhythm.pause() == OK
		and rhythm.advance(0.1) == ERR_UNAVAILABLE
		and rhythm.press(2) == ERR_UNAVAILABLE
		and rhythm.resume() == OK
		and rhythm.state() == "playing",
		"pause/resume")
	# Refusals change nothing.
	var score = rhythm.score()
	check(rhythm.press(4) == ERR_INVALID_PARAMETER
		and rhythm.advance(0.0)
			== ERR_INVALID_PARAMETER
		and rhythm.advance(5.1)
			== ERR_INVALID_PARAMETER
		and rhythm.score() == score,
		"refusals unchanged")
	check(rhythm.quit_song() == OK
		and rhythm.state() == "idle"
		and rhythm.records().is_empty(),
		"quit records nothing")

	# Perfect full combo on every chart.
	for chart_id in ["first_steps", "neon_run",
			"final_encore"]:
		check(rhythm.start(chart_id) == OK,
			"start " + chart_id)
		_play_perfect(rhythm)
		check(rhythm.state() == "finished"
			and rhythm.grade() == "S"
			and rhythm.accuracy_bp() == 10000
			and rhythm.is_full_combo()
			and rhythm.counts()["miss"] == 0
			and rhythm.holds_completed() == 1,
			"perfect " + chart_id)
		var record: Dictionary = \
			rhythm.records()[chart_id]
		check(record["plays"] == 1
			and record["full_combos"] == 1
			and record["best_grade"] == "S"
			and record["best_score"] == rhythm.score(),
			"record " + chart_id)

	# Hold break: release early on first_steps.
	check(rhythm.restart() == ERR_UNAVAILABLE
		or rhythm.state() == "countdown",
		"restart after finish")
	# restart() replays final_encore; quit and use
	# first_steps for the hold checks instead.
	rhythm.quit_song()
	rhythm.start("first_steps")
	rhythm.advance(1.5)
	var hold: Dictionary = {}
	for note in rhythm.notes():
		if note["hold_end"] > 0.0:
			hold = note
	for note in rhythm.notes():
		if note["time"] < hold["time"]:
			rhythm.advance(note["time"]
				- rhythm.song_time())
			rhythm.press(note["lane"])
	rhythm.advance(hold["time"] - rhythm.song_time())
	rhythm.press(hold["lane"])
	rhythm.advance(0.2)
	check(rhythm.release(hold["lane"]) == OK
		and rhythm.holds_broken() == 1
		and rhythm.combo() == 0
		and rhythm.last_judgement() == "hold_break",
		"early release breaks hold")
	rhythm.quit_song()

	# Calibration shifts judgement.
	check(rhythm.set_calibration_ms(100) == OK
		and rhythm.set_calibration_ms(101)
			== ERR_INVALID_PARAMETER,
		"calibration bounds")
	rhythm.start("first_steps")
	check(rhythm.set_calibration_ms(0)
		== ERR_UNAVAILABLE,
		"no calibration mid-song")
	rhythm.advance(1.5)
	rhythm.advance(2.3)
	rhythm.press(0)
	check(rhythm.last_judgement() == "perfect",
		"+100ms calibration lands early press")
	rhythm.quit_song()
	rhythm.set_calibration_ms(0)

	# Never pressing fails the song.
	rhythm.start("first_steps")
	rhythm.advance(1.5)
	while rhythm.state() == "playing":
		rhythm.advance(1.0)
	check(rhythm.state() == "failed"
		and rhythm.counts()["miss"] == 10
		and rhythm.health() == 0
		and rhythm.records()["first_steps"]["plays"]
			== 2,
		"ten misses fail, play recorded")

	# Save / load round-trip, corrupt, missing.
	var path = "user://rhythm_test.cfg"
	check(rhythm.save_rhythm(path) == OK, "save")
	var other = load("res://rhythm.gd").new()
	check(other.load_rhythm(path) == OK
		and other.records() == rhythm.records()
		and other.calibration_ms()
			== rhythm.calibration_ms(),
		"load round-trip")
	var bad = ConfigFile.new()
	bad.set_value("rhythm", "calibration_ms", 0)
	bad.set_value("rhythm", "records",
		{"first_steps": {"best_score": 0,
			"best_accuracy_bp": 9000,
			"best_grade": "S", "plays": 1,
			"full_combos": 0}})
	bad.save(path)
	check(other.load_rhythm(path) == ERR_INVALID_DATA
		and other.records() == rhythm.records(),
		"corrupt refused untouched")
	check(other.load_rhythm(
		"user://rhythm_missing.cfg")
		== ERR_FILE_NOT_FOUND, "missing save")
	check(log.has("failed:first_steps")
		and log.size() >= 4, "signals logged")

	# Real Space press starts through the demo.
	DirAccess.remove_absolute("user://rhythm.cfg")
	var scene = load("res://main.tscn").instantiate()
	root.add_child(scene)
	await process_frame
	check(scene._rhythm.state() == "idle",
		"demo idle")
	var press = InputEventKey.new()
	press.physical_keycode = KEY_SPACE
	press.pressed = true
	Input.parse_input_event(press)
	await process_frame
	await process_frame
	check(scene._rhythm.state() in
		["countdown", "playing"]
		and scene._rhythm.chart_id()
			== "first_steps",
		"demo Space starts")
	scene.queue_free()

	if failures.is_empty():
		print("SAMPLE_RHYTHM_PASS")
		quit(0)
	else:
		print("SAMPLE_RHYTHM_FAIL ", failures.size())
		quit(1)
