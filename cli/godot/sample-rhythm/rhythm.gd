extends RefCounted
## Rhythm-game logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload, no RNG,
## no audio: charts are data (pattern strings over
## four lanes, plus hold notes), the game feeds
## advance(delta) / press(lane) / release(lane)
## and draws from notes(). Timing windows,
## combo multiplier, health, grades, calibration
## offset, and per-chart records. Refused calls
## change and emit nothing. Records and the
## calibration offset persist via ConfigFile,
## whole-file validated.

signal song_started(chart_id: String)
signal note_judged(lane: int, judgement: String,
	combo: int)
signal note_missed(lane: int)
signal hold_completed(lane: int)
signal hold_broken(lane: int)
signal stray_press(lane: int)
signal song_finished(chart_id: String,
	grade: String, score: int)
signal song_failed(chart_id: String)
signal state_changed

const LANES := 4
const COUNTDOWN_SECONDS := 1.5
const LEAD_IN_BEATS := 4.0
const WINDOW_PERFECT := 0.045
const WINDOW_GREAT := 0.09
const WINDOW_GOOD := 0.14
const SCORE_PERFECT := 300
const SCORE_GREAT := 200
const SCORE_GOOD := 100
const SCORE_HOLD := 150
const MAX_MULTIPLIER := 4
const START_HEALTH := 100
const MISS_HEALTH := 10
const BREAK_HEALTH := 6
const STRAY_HEALTH := 2
const PERFECT_HEALTH := 2
const GREAT_HEALTH := 1
const MAX_DELTA := 5.0
const STEP := 0.01
const MIN_CALIBRATION_MS := -100
const MAX_CALIBRATION_MS := 100
const CHART_ORDER := ["first_steps", "neon_run",
	"final_encore"]
# Pattern chars, one per step of step_beats:
# '0'..'3' tap in that lane, 'x' chord lanes
# 0+3, 'y' chord lanes 1+2, '-' rest. Holds are
# [start_beat, lane, duration_beats]; the head
# is judged like a tap, then the lane must stay
# held until near the tail.
const CHARTS := {
	"first_steps": {"title": "First Steps",
		"bpm": 100, "step_beats": 0.5,
		"length_beats": 32.0,
		"pattern": "0-1-2-3-3-2-1-0-0-2-1-3-2-0-3-1-0-1-2-3-3-2-1-0-1-3-0-2-",
		"holds": [[28.0, 1, 2.0]]},
	"neon_run": {"title": "Neon Run",
		"bpm": 132, "step_beats": 0.25,
		"length_beats": 32.0,
		"pattern": "0--1--2--3--2--1--2--3--0--1--2--3--0--1--2--3--2--1--0--3--0--1--2--3--2--1--2--3--0--1--2--3--0--1--2--",
		"holds": [[28.0, 2, 2.0]]},
	"final_encore": {"title": "Final Encore",
		"bpm": 150, "step_beats": 0.25,
		"length_beats": 32.0,
		"pattern": "x--1-y--2--3---y--0-x--3--2---x--2-y--1--0---3--y-2--x--1---x--1-y--2--3---y--0-x--3--2---x--2-y--1--0---",
		"holds": [[28.0, 0, 3.0]]},
}

var _state = "idle"
var _paused_from = ""
var _chart_id = ""
var _countdown = 0.0
var _song_time = 0.0
var _notes: Array = []
var _score = 0
var _combo = 0
var _max_combo = 0
var _health = START_HEALTH
var _counts = {"perfect": 0, "great": 0,
	"good": 0, "miss": 0}
var _strays = 0
var _holds_completed = 0
var _holds_broken = 0
var _last_judgement = ""
var _calibration_ms = 0
var _records = {}


static func grade_for_accuracy_bp(bp: int) -> String:
	if bp >= 9500:
		return "S"
	if bp >= 9000:
		return "A"
	if bp >= 8000:
		return "B"
	if bp >= 6500:
		return "C"
	if bp >= 5000:
		return "D"
	return "F"


static func chart_ids() -> Array:
	return CHART_ORDER.duplicate()


static func _chart_notes(chart: Dictionary) -> Array:
	var spb = 60.0 / float(chart["bpm"])
	var step = float(chart["step_beats"])
	var pattern = String(chart["pattern"])
	var notes: Array = []
	for i in pattern.length():
		var beat = LEAD_IN_BEATS + i * step
		var lanes: Array = []
		var ch = pattern[i]
		if ch >= "0" and ch <= "3":
			lanes = [int(ch)]
		elif ch == "x":
			lanes = [0, 3]
		elif ch == "y":
			lanes = [1, 2]
		for lane in lanes:
			notes.append({"time": beat * spb,
				"lane": lane, "hold_end": -1.0,
				"state": "pending"})
	for hold in chart["holds"]:
		var start_beat = LEAD_IN_BEATS \
			+ float(hold[0])
		notes.append({"time": start_beat * spb,
			"lane": int(hold[1]),
			"hold_end": (start_beat
				+ float(hold[2])) * spb,
			"state": "pending"})
	notes.sort_custom(func(a: Dictionary,
			b: Dictionary) -> bool:
		if a["time"] != b["time"]:
			return a["time"] < b["time"]
		return a["lane"] < b["lane"])
	return notes


static func validate_charts() -> bool:
	for chart_id in CHART_ORDER:
		var chart: Dictionary = CHARTS[chart_id]
		if int(chart["bpm"]) <= 0 \
				or float(chart["step_beats"]) <= 0.0:
			return false
		var pattern = String(chart["pattern"])
		for i in pattern.length():
			if not "0123xy-".contains(pattern[i]):
				return false
		if pattern.length() \
				* float(chart["step_beats"]) \
				> float(chart["length_beats"]):
			return false
		var notes = _chart_notes(chart)
		if notes.is_empty():
			return false
		for i in notes.size():
			var note: Dictionary = notes[i]
			if note["lane"] < 0 or note["lane"] >= LANES:
				return false
			for j in range(i + 1, notes.size()):
				var other: Dictionary = notes[j]
				if other["lane"] != note["lane"]:
					continue
				if is_equal_approx(other["time"],
						note["time"]):
					return false
				# No same-lane note inside a hold.
				if note["hold_end"] > 0.0 \
						and other["time"] \
							> note["time"] \
						and other["time"] \
							< note["hold_end"]:
					return false
				if other["hold_end"] > 0.0 \
						and note["time"] \
							> other["time"] \
						and note["time"] \
							< other["hold_end"]:
					return false
		for hold in chart["holds"]:
			if float(hold[0]) < 0.0 \
					or float(hold[2]) <= 0.0 \
					or float(hold[0]) \
						+ float(hold[2]) \
						> float(chart[
							"length_beats"]):
				return false
	return true


static func max_score(chart_id: String) -> int:
	if not CHARTS.has(chart_id):
		return -1
	var notes = _chart_notes(CHARTS[chart_id])
	var holds = 0
	for note in notes:
		if note["hold_end"] > 0.0:
			holds += 1
	return (notes.size() * SCORE_PERFECT
		+ holds * SCORE_HOLD) * MAX_MULTIPLIER


func state() -> String:
	return _state


func chart_id() -> String:
	return _chart_id


func chart_title(chart: String) -> String:
	if not CHARTS.has(chart):
		return ""
	return String(CHARTS[chart]["title"])


func song_time() -> float:
	return _song_time


func countdown() -> float:
	return _countdown


func song_length() -> float:
	if _chart_id == "":
		return 0.0
	var chart: Dictionary = CHARTS[_chart_id]
	return (LEAD_IN_BEATS
		+ float(chart["length_beats"])) \
		* 60.0 / float(chart["bpm"])


func notes() -> Array:
	var out: Array = []
	for note in _notes:
		out.append(note.duplicate())
	return out


func note_count() -> int:
	return _notes.size()


func score() -> int:
	return _score


func combo() -> int:
	return _combo


func max_combo() -> int:
	return _max_combo


func multiplier() -> int:
	return mini(1 + _combo / 10, MAX_MULTIPLIER)


func health() -> int:
	return _health


func counts() -> Dictionary:
	return _counts.duplicate()


func strays() -> int:
	return _strays


func holds_completed() -> int:
	return _holds_completed


func holds_broken() -> int:
	return _holds_broken


func last_judgement() -> String:
	return _last_judgement


func calibration_ms() -> int:
	return _calibration_ms


func records() -> Dictionary:
	return _records.duplicate(true)


func accuracy_bp() -> int:
	var total = _notes.size()
	var holds = 0
	for note in _notes:
		if note["hold_end"] > 0.0:
			holds += 1
	var denom = total + holds
	if denom == 0:
		return 0
	var points = float(_counts["perfect"]) \
		+ 0.8 * float(_counts["great"]) \
		+ 0.5 * float(_counts["good"]) \
		+ float(_holds_completed)
	return int(round(10000.0 * points / denom))


func grade() -> String:
	return grade_for_accuracy_bp(accuracy_bp())


func is_full_combo() -> bool:
	return _state == "finished" \
		and _counts["miss"] == 0 \
		and _holds_broken == 0 and _strays == 0


func start(chart: String) -> int:
	if not CHARTS.has(chart):
		return ERR_INVALID_PARAMETER
	if _state in ["playing", "countdown"]:
		return ERR_UNAVAILABLE
	_begin(chart)
	return OK


func restart() -> int:
	if _chart_id == "":
		return ERR_UNAVAILABLE
	_begin(_chart_id)
	return OK


func _begin(chart: String) -> void:
	_chart_id = chart
	_notes = _chart_notes(CHARTS[chart])
	_state = "countdown"
	_paused_from = ""
	_countdown = COUNTDOWN_SECONDS
	_song_time = 0.0
	_score = 0
	_combo = 0
	_max_combo = 0
	_health = START_HEALTH
	_counts = {"perfect": 0, "great": 0,
		"good": 0, "miss": 0}
	_strays = 0
	_holds_completed = 0
	_holds_broken = 0
	_last_judgement = ""
	song_started.emit(chart)
	state_changed.emit()


func quit_song() -> int:
	if _state == "idle":
		return ERR_UNAVAILABLE
	_state = "idle"
	_paused_from = ""
	state_changed.emit()
	return OK


func pause() -> int:
	if _state not in ["playing", "countdown"]:
		return ERR_UNAVAILABLE
	_paused_from = _state
	_state = "paused"
	state_changed.emit()
	return OK


func resume() -> int:
	if _state != "paused":
		return ERR_UNAVAILABLE
	_state = _paused_from
	_paused_from = ""
	state_changed.emit()
	return OK


func set_calibration_ms(value: int) -> int:
	if value < MIN_CALIBRATION_MS \
			or value > MAX_CALIBRATION_MS:
		return ERR_INVALID_PARAMETER
	if _state in ["playing", "countdown", "paused"]:
		return ERR_UNAVAILABLE
	_calibration_ms = value
	state_changed.emit()
	return OK


func reset() -> void:
	_records = {}
	_calibration_ms = 0
	_state = "idle"
	_paused_from = ""
	_chart_id = ""
	_notes = []
	_song_time = 0.0
	_score = 0
	_combo = 0
	_max_combo = 0
	_health = START_HEALTH
	_counts = {"perfect": 0, "great": 0,
		"good": 0, "miss": 0}
	_strays = 0
	_holds_completed = 0
	_holds_broken = 0
	_last_judgement = ""
	state_changed.emit()


func advance(delta: float) -> int:
	if not is_finite(delta) or delta <= 0.0 \
			or delta > MAX_DELTA:
		return ERR_INVALID_PARAMETER
	if _state not in ["countdown", "playing"]:
		return ERR_UNAVAILABLE
	var remaining = delta
	if _state == "countdown":
		var used = minf(remaining, _countdown)
		_countdown -= used
		remaining -= used
		if _countdown <= 0.0:
			_countdown = 0.0
			_state = "playing"
			state_changed.emit()
	if _state == "playing" and remaining > 0.0:
		while remaining > 0.0 \
				and _state == "playing":
			var step = minf(STEP, remaining)
			remaining -= step
			_song_time += step
			_process_time()
	return OK


func _process_time() -> void:
	# Holds complete before misses are judged.
	for note in _notes:
		if note["state"] == "holding" \
				and _song_time >= note["hold_end"]:
			_complete_hold(note)
	for note in _notes:
		if note["state"] == "pending" \
				and _song_time \
					> note["time"] + WINDOW_GOOD:
			note["state"] = "missed"
			_counts["miss"] += 1
			_combo = 0
			_health = maxi(0,
				_health - MISS_HEALTH)
			_last_judgement = "miss"
			note_missed.emit(note["lane"])
			if _health <= 0:
				_fail()
				return
	if _song_time >= song_length():
		_finish()


func press(lane: int) -> int:
	if lane < 0 or lane >= LANES:
		return ERR_INVALID_PARAMETER
	if _state != "playing":
		return ERR_UNAVAILABLE
	var at = _song_time \
		+ _calibration_ms / 1000.0
	var best: Dictionary = {}
	var best_diff = WINDOW_GOOD + 1.0
	for note in _notes:
		if note["state"] != "pending" \
				or note["lane"] != lane:
			continue
		var diff = absf(at - note["time"])
		if diff <= WINDOW_GOOD and diff < best_diff:
			best = note
			best_diff = diff
	if best.is_empty():
		_strays += 1
		_combo = 0
		_health = maxi(0, _health - STRAY_HEALTH)
		_last_judgement = "stray"
		stray_press.emit(lane)
		state_changed.emit()
		if _health <= 0:
			_fail()
		return OK
	var judgement = "good"
	var base = SCORE_GOOD
	if best_diff <= WINDOW_PERFECT:
		judgement = "perfect"
		base = SCORE_PERFECT
		_health = mini(START_HEALTH,
			_health + PERFECT_HEALTH)
	elif best_diff <= WINDOW_GREAT:
		judgement = "great"
		base = SCORE_GREAT
		_health = mini(START_HEALTH,
			_health + GREAT_HEALTH)
	_score += base * multiplier()
	_counts[judgement] += 1
	_combo += 1
	_max_combo = maxi(_max_combo, _combo)
	_last_judgement = judgement
	best["state"] = "holding" \
		if best["hold_end"] > 0.0 else "hit"
	note_judged.emit(lane, judgement, _combo)
	state_changed.emit()
	return OK


func release(lane: int) -> int:
	if lane < 0 or lane >= LANES:
		return ERR_INVALID_PARAMETER
	for note in _notes:
		if note["state"] == "holding" \
				and note["lane"] == lane:
			if _state == "playing" \
					and _song_time \
						>= note["hold_end"] \
							- WINDOW_GOOD:
				_complete_hold(note)
			elif _state == "playing":
				note["state"] = "broken"
				_holds_broken += 1
				_combo = 0
				_health = maxi(0,
					_health - BREAK_HEALTH)
				_last_judgement = "hold_break"
				hold_broken.emit(lane)
				state_changed.emit()
				if _health <= 0:
					_fail()
			return OK
	return OK


func _complete_hold(note: Dictionary) -> void:
	note["state"] = "held"
	_holds_completed += 1
	_score += SCORE_HOLD * multiplier()
	_combo += 1
	_max_combo = maxi(_max_combo, _combo)
	hold_completed.emit(note["lane"])
	state_changed.emit()


func _record_play(finished: bool) -> void:
	var record: Dictionary = _records.get(
		_chart_id, {"best_score": 0,
			"best_accuracy_bp": 0,
			"best_grade": "F", "plays": 0,
			"full_combos": 0})
	record["plays"] = int(record["plays"]) + 1
	if finished:
		if _score > int(record["best_score"]):
			record["best_score"] = _score
		if accuracy_bp() \
				> int(record["best_accuracy_bp"]):
			record["best_accuracy_bp"] = accuracy_bp()
			record["best_grade"] = grade()
		if is_full_combo():
			record["full_combos"] = \
				int(record["full_combos"]) + 1
	_records[_chart_id] = record


func _finish() -> void:
	_state = "finished"
	_record_play(true)
	song_finished.emit(_chart_id, grade(), _score)
	state_changed.emit()


func _fail() -> void:
	if _state != "playing":
		return
	_state = "failed"
	_record_play(false)
	song_failed.emit(_chart_id)
	state_changed.emit()


func save_rhythm(path: String) -> int:
	var cfg = ConfigFile.new()
	cfg.set_value("rhythm", "calibration_ms",
		_calibration_ms)
	cfg.set_value("rhythm", "records", _records)
	return cfg.save(path)


func load_rhythm(path: String) -> int:
	if _state in ["playing", "countdown", "paused"]:
		return ERR_UNAVAILABLE
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	if not cfg.has_section_key("rhythm",
			"calibration_ms") \
			or not cfg.has_section_key("rhythm",
				"records"):
		return ERR_INVALID_DATA
	var calibration = cfg.get_value("rhythm",
		"calibration_ms")
	var records = cfg.get_value("rhythm", "records")
	if typeof(calibration) != TYPE_INT \
			or calibration < MIN_CALIBRATION_MS \
			or calibration > MAX_CALIBRATION_MS \
			or typeof(records) != TYPE_DICTIONARY:
		return ERR_INVALID_DATA
	for chart_id in records:
		if typeof(chart_id) != TYPE_STRING \
				or not CHARTS.has(chart_id):
			return ERR_INVALID_DATA
		var record = records[chart_id]
		if typeof(record) != TYPE_DICTIONARY \
				or record.size() != 5:
			return ERR_INVALID_DATA
		for key in ["best_score",
				"best_accuracy_bp", "plays",
				"full_combos"]:
			if not record.has(key) \
					or typeof(record[key]) \
						!= TYPE_INT \
					or record[key] < 0:
				return ERR_INVALID_DATA
		if not record.has("best_grade") \
				or typeof(record["best_grade"]) \
					!= TYPE_STRING:
			return ERR_INVALID_DATA
		if record["plays"] < 1 \
				or record["full_combos"] \
					> record["plays"] \
				or record["best_accuracy_bp"] \
					> 10000 \
				or record["best_score"] \
					> max_score(chart_id) \
				or record["best_grade"] \
					!= grade_for_accuracy_bp(
						record[
							"best_accuracy_bp"]) \
				or (record["full_combos"] > 0 \
					and record[
						"best_accuracy_bp"]
						!= 10000):
			return ERR_INVALID_DATA
	_calibration_ms = calibration
	_records = records.duplicate(true)
	state_changed.emit()
	return OK
