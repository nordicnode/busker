extends Node
## Cutscene sequencer. PROTOTYPE — NOT SHIPPED.
## Steps are data (Array of Dictionaries), validated whole before
## anything plays; a bad step list changes nothing:
##   {"type": "wait", "seconds": 0.5}
##   {"type": "say", "speaker": "Ada", "text": "..."}  # seconds optional
##   {"type": "move", "actor": "Hero", "to": Vector2(500, 536),
##    "seconds": 1.2}
##   {"type": "fade", "to_alpha": 0.6, "seconds": 0.8}
## advance(delta) is the deterministic core (_process just calls
## it), so headless tests step time manually. skip_step() applies
## the current step's end state instantly; skip_all() applies every
## remaining end state. cutscene_finished(skipped) fires once.
## The game owns locking player input while is_playing().

signal step_started(index: int, step_type: String)
signal step_finished(index: int)
signal cutscene_finished(skipped: bool)

const SAY_MIN_SECONDS := 1.2
const SAY_SECONDS_PER_CHAR := 0.05

var _steps: Array = []
var _actors: Dictionary = {}
var _fade_rect: ColorRect = null
var _caption: Label = null
var _state := "idle"  # idle / playing / paused / done
var _index := -1
var _elapsed := 0.0
var _duration := 0.0
var _from_pos := Vector2.ZERO
var _from_alpha := 0.0


func setup(actors: Dictionary, fade_rect: ColorRect,
		caption: Label) -> void:
	_actors = actors
	_fade_rect = fade_rect
	_caption = caption


func is_playing() -> bool:
	return _state == "playing" or _state == "paused"


func state() -> String:
	return _state


func current_index() -> int:
	return _index


func step_count() -> int:
	return _steps.size()


static func _positive_finite(value: Variant) -> bool:
	return (value is float or value is int) and is_finite(float(value)) \
			and float(value) > 0.0


func set_steps(steps: Array) -> Error:
	if is_playing():
		return ERR_BUSY
	if steps.is_empty():
		return ERR_INVALID_DATA
	for step in steps:
		if not step is Dictionary or not step.has("type"):
			return ERR_INVALID_DATA
		match String(step["type"]):
			"wait":
				if not _positive_finite(step.get("seconds")):
					return ERR_INVALID_DATA
			"say":
				if String(step.get("speaker", "")).is_empty() \
						or String(step.get("text", "")).is_empty():
					return ERR_INVALID_DATA
				if step.has("seconds") \
						and not _positive_finite(step["seconds"]):
					return ERR_INVALID_DATA
			"move":
				if not _actors.has(String(step.get("actor", ""))) \
						or not step.get("to") is Vector2 \
						or not is_finite(step["to"].x) \
						or not is_finite(step["to"].y) \
						or not _positive_finite(step.get("seconds")):
					return ERR_INVALID_DATA
			"fade":
				var a: Variant = step.get("to_alpha")
				if not (a is float or a is int) \
						or not is_finite(float(a)) \
						or float(a) < 0.0 or float(a) > 1.0 \
						or not _positive_finite(step.get("seconds")):
					return ERR_INVALID_DATA
			_:
				return ERR_INVALID_DATA
	_steps = steps.duplicate(true)
	_state = "idle"
	_index = -1
	return OK


func play() -> Error:
	if is_playing():
		return ERR_ALREADY_IN_USE
	if _steps.is_empty():
		return ERR_UNAVAILABLE
	_state = "playing"
	_start_step(0)
	return OK


func pause() -> Error:
	if _state != "playing":
		return ERR_UNAVAILABLE
	_state = "paused"
	return OK


func resume() -> Error:
	if _state != "paused":
		return ERR_UNAVAILABLE
	_state = "playing"
	return OK


func _duration_of(step: Dictionary) -> float:
	if step.has("seconds"):
		return float(step["seconds"])
	# say without explicit seconds: reading time from length.
	return maxf(SAY_MIN_SECONDS,
			String(step["text"]).length() * SAY_SECONDS_PER_CHAR)


func _start_step(index: int) -> void:
	_index = index
	_elapsed = 0.0
	var step: Dictionary = _steps[index]
	_duration = _duration_of(step)
	match String(step["type"]):
		"say":
			if _caption != null:
				_caption.text = "%s: %s" % [step["speaker"], step["text"]]
		"move":
			_from_pos = (_actors[step["actor"]] as Node2D).position
		"fade":
			_from_alpha = _fade_rect.color.a if _fade_rect != null else 0.0
	step_started.emit(index, String(step["type"]))


func _apply_at(step: Dictionary, t: float) -> void:
	match String(step["type"]):
		"move":
			var actor := _actors[step["actor"]] as Node2D
			actor.position = _from_pos.lerp(step["to"], t)
		"fade":
			if _fade_rect != null:
				var c := _fade_rect.color
				c.a = lerpf(_from_alpha, float(step["to_alpha"]), t)
				_fade_rect.color = c


func _finish_step() -> void:
	_apply_at(_steps[_index], 1.0)
	step_finished.emit(_index)
	if _index + 1 >= _steps.size():
		_state = "done"
		if _caption != null:
			_caption.text = ""
		cutscene_finished.emit(false)
	else:
		_start_step(_index + 1)


func advance(delta: float) -> void:
	if _state != "playing" or delta <= 0.0 or not is_finite(delta):
		return
	_elapsed += delta
	if _elapsed >= _duration - 0.000000001:
		var leftover := _elapsed - _duration
		_finish_step()
		if _state == "playing" and leftover > 0.0:
			advance(leftover)
	else:
		_apply_at(_steps[_index], _elapsed / _duration)


func skip_step() -> Error:
	if not is_playing():
		return ERR_UNAVAILABLE
	var was_paused := _state == "paused"
	_state = "playing"
	_finish_step()
	if was_paused and _state == "playing":
		_state = "paused"
	return OK


func skip_all() -> Error:
	if not is_playing():
		return ERR_UNAVAILABLE
	while _state == "playing" or _state == "paused":
		var last := _index + 1 >= _steps.size()
		_apply_at(_steps[_index], 1.0)
		step_finished.emit(_index)
		if last:
			_state = "done"
			if _caption != null:
				_caption.text = ""
			cutscene_finished.emit(true)
		else:
			_start_step(_index + 1)
	return OK


func _process(delta: float) -> void:
	advance(delta)
