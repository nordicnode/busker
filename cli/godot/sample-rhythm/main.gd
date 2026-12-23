extends Node2D
## Rhythm demo — PROTOTYPE, NOT SHIPPED.
## D/F/J/K hit lanes (hold for hold notes),
## Space (start_pause) starts/pauses/resumes,
## 1-3 select chart, [ ] calibration, R reset
## records. No audio: notes fall to the hit line
## on the chart clock alone.

const Rhythm := preload("res://rhythm.gd")
const SAVE_PATH := "user://rhythm.cfg"
const LANE_KEYS := [KEY_D, KEY_F, KEY_J, KEY_K]
const LANE_COLORS := [Color(0.4, 0.8, 1.0),
	Color(0.5, 1.0, 0.6), Color(1.0, 0.85, 0.4),
	Color(1.0, 0.55, 0.7)]
const LANE_X := 376.0
const LANE_W := 100.0
const HIT_Y := 540.0
const FALL_PX_PER_SEC := 220.0

var _rhythm = Rhythm.new()
var _selected = "first_steps"
var _message = "Pick a chart (1-3), Space to play."


func _ready() -> void:
	_rhythm.load_rhythm(SAVE_PATH)
	_rhythm.song_finished.connect(
		func(chart_id: String, grade: String,
				score: int) -> void:
			_message = "%s finished: grade %s, %d%s" \
				% [_rhythm.chart_title(chart_id),
					grade, score,
					" FULL COMBO" if _rhythm \
						.is_full_combo() else ""]
			_rhythm.save_rhythm(SAVE_PATH))
	_rhythm.song_failed.connect(
		func(chart_id: String) -> void:
			_message = "%s failed — health empty." \
				% _rhythm.chart_title(chart_id)
			_rhythm.save_rhythm(SAVE_PATH))
	_refresh()


func _process(delta: float) -> void:
	if _rhythm.state() in ["countdown", "playing"]:
		_rhythm.advance(minf(delta, 0.05))
		_refresh()
		queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("start_pause"):
		match _rhythm.state():
			"playing", "countdown":
				_rhythm.pause()
				_message = "Paused. Space resumes."
			"paused":
				_rhythm.resume()
				_message = "Playing."
			_:
				_rhythm.start(_selected)
				_message = "Get ready..."
		_refresh()
		queue_redraw()
		return
	if not event is InputEventKey or event.echo:
		return
	var key = event as InputEventKey
	var lane = LANE_KEYS.find(key.physical_keycode)
	if lane >= 0:
		if key.pressed:
			_rhythm.press(lane)
		else:
			_rhythm.release(lane)
		_refresh()
		queue_redraw()
		return
	if not key.pressed:
		return
	match key.physical_keycode:
		KEY_1, KEY_2, KEY_3:
			if _rhythm.state() not in \
					["playing", "countdown",
						"paused"]:
				_selected = Rhythm.chart_ids()[
					key.physical_keycode - KEY_1]
				_message = "Selected %s." \
					% _rhythm.chart_title(_selected)
		KEY_BRACKETLEFT:
			_rhythm.set_calibration_ms(
				_rhythm.calibration_ms() - 5)
			_rhythm.save_rhythm(SAVE_PATH)
		KEY_BRACKETRIGHT:
			_rhythm.set_calibration_ms(
				_rhythm.calibration_ms() + 5)
			_rhythm.save_rhythm(SAVE_PATH)
		KEY_R:
			if _rhythm.state() not in \
					["playing", "countdown",
						"paused"]:
				_rhythm.reset()
				_rhythm.save_rhythm(SAVE_PATH)
				_message = "Records reset."
	_refresh()
	queue_redraw()


func _draw() -> void:
	for lane in 4:
		var x = LANE_X + lane * LANE_W
		draw_rect(Rect2(x, 110, LANE_W - 6,
			HIT_Y - 110), Color(1, 1, 1, 0.05))
		draw_rect(Rect2(x, HIT_Y, LANE_W - 6, 4),
			LANE_COLORS[lane])
	if _rhythm.state() == "idle":
		return
	var now = _rhythm.song_time()
	for note in _rhythm.notes():
		if note["state"] in ["hit", "held",
				"missed", "broken"]:
			continue
		var y = HIT_Y - (note["time"] - now) \
			* FALL_PX_PER_SEC
		if y < 90.0 or y > HIT_Y + 40.0:
			continue
		var x = LANE_X + note["lane"] * LANE_W
		var color: Color = LANE_COLORS[note["lane"]]
		if note["hold_end"] > 0.0:
			var tail_y = HIT_Y \
				- (note["hold_end"] - now) \
				* FALL_PX_PER_SEC
			draw_rect(Rect2(x + 28,
				maxf(tail_y, 110.0), 38,
				y - maxf(tail_y, 110.0)),
				Color(color, 0.45))
		draw_rect(Rect2(x + 8, y - 9, LANE_W - 22,
			18), color)


func _refresh() -> void:
	$Message.text = _message
	$Judgement.text = _rhythm.last_judgement() \
		.to_upper()
	var record: Dictionary = _rhythm.records() \
		.get(_selected, {})
	$Status.text = "%s | state %s | score %d" \
		% [_rhythm.chart_title(_selected),
			_rhythm.state(), _rhythm.score()] \
		+ " | combo %d x%d | health %d" \
		% [_rhythm.combo(), _rhythm.multiplier(),
			_rhythm.health()] \
		+ " | accuracy %.2f%% | calib %dms" \
		% [_rhythm.accuracy_bp() / 100.0,
			_rhythm.calibration_ms()] \
		+ (" | best %d (%s)" % [record["best_score"],
			record["best_grade"]]
			if not record.is_empty() else "")
