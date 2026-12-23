extends Node2D
## Wave demo — PROTOTYPE, NOT SHIPPED.
## Space (start_wave) starts / calls the next
## wave early, K kills one alive enemy,
## R resets the run and records. Spawn
## requests are logged; no enemy scenes.

const Wave := preload("res://wave.gd")
const SAVE_PATH := "user://wave.cfg"

var _wave = Wave.new()
var _message = "Space to start wave 1."
var _recent: Array[String] = []


func _ready() -> void:
	_wave.load_wave(SAVE_PATH)
	_wave.spawn_requested.connect(
		func(enemy_id: String, point: int,
				wave: int) -> void:
			_recent.append("w%d %s @%d"
				% [wave, enemy_id, point])
			if _recent.size() > 8:
				_recent.remove_at(0)
			_refresh())
	_wave.wave_cleared.connect(
		func(wave: int) -> void:
			_message = "Wave %d cleared." % wave
			_wave.save_wave(SAVE_PATH)
			_refresh())
	_wave.all_cleared.connect(
		func(score: int) -> void:
			_message = "All waves cleared! " \
				+ "Bonus score %d." % score
			_wave.save_wave(SAVE_PATH)
			_refresh())
	_refresh()


func _process(delta: float) -> void:
	if _wave.state() in ["active",
			"intermission"]:
		_wave.advance(minf(delta, 0.05))
		_refresh()
		queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("start_wave"):
		if _wave.state() == "idle":
			_wave.start()
			_message = "Wave 1 incoming."
		elif _wave.state() == "intermission":
			_wave.call_early()
			_message = "Called early! " \
				+ "Bonus score %d." \
				% _wave.score()
		_refresh()
		queue_redraw()
		return
	if not event is InputEventKey or event.echo:
		return
	var key = event as InputEventKey
	if not key.pressed:
		return
	match key.physical_keycode:
		KEY_K:
			if _wave.notify_death() == OK:
				_message = "Enemy down, %d " \
					% _wave.alive() \
					+ "alive."
		KEY_R:
			_wave.reset()
			_wave.reset_records()
			_wave.save_wave(SAVE_PATH)
			_recent.clear()
			_message = "Reset. Space to start."
	_refresh()
	queue_redraw()


func _draw() -> void:
	for i in _wave.alive():
		draw_rect(Rect2(120.0 + (i % 16) * 52.0,
			220.0 + (i / 16) * 52.0, 40, 40),
			Color(0.9, 0.45, 0.4))
	for i in _wave.queue_remaining():
		draw_rect(Rect2(120.0 + (i % 16) * 52.0,
			420.0 + (i / 16) * 34.0, 40, 22),
			Color(1, 1, 1, 0.18))


func _refresh() -> void:
	$Message.text = _message
	$Recent.text = "\n".join(_recent)
	$Status.text = "state %s | wave %d/%d" % [
		_wave.state(), _wave.current_wave(),
		Wave.waves_total()] \
		+ " | alive %d | queued %d" % [
			_wave.alive(),
			_wave.queue_remaining()] \
		+ " | score %d | best wave %d" % [
			_wave.score(), _wave.best_wave()] \
		+ (" | next in %.1fs"
			% _wave.intermission_remaining()
			if _wave.state() == "intermission"
			else "")
