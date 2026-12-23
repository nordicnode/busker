extends CanvasLayer
## Fade scene transition autoload: fade to black, swap scene,
## fade back in. Manual _process alpha state machine (no Tween)
## so timing is deterministic and headless-testable.
## States: idle -> fading_out -> switching -> fading_in -> idle.
## PROTOTYPE — NOT SHIPPED.

signal transition_finished

var fade_duration := 0.25
var last_error := OK

var _state := "idle"
var _alpha := 0.0
var _pending_path := ""
var _switch_wait := 0
var _rect: ColorRect


func _ready() -> void:
	layer = 128
	_rect = ColorRect.new()
	_rect.color = Color(0, 0, 0, 0)
	_rect.set_anchors_preset(Control.PRESET_FULL_RECT)
	_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(_rect)


func is_busy() -> bool:
	return _state != "idle"


func get_alpha() -> float:
	return _alpha


## Returns OK if the transition started, ERR_BUSY if one is
## already running (re-entry is refused, never queued), or
## ERR_FILE_NOT_FOUND for a missing scene (state stays idle).
func change_scene(path: String) -> Error:
	if is_busy():
		return ERR_BUSY
	if not ResourceLoader.exists(path):
		return ERR_FILE_NOT_FOUND
	_pending_path = path
	_state = "fading_out"
	_rect.mouse_filter = Control.MOUSE_FILTER_STOP
	return OK


func _apply_alpha() -> void:
	_rect.color = Color(0, 0, 0, _alpha)


func _process(delta: float) -> void:
	match _state:
		"fading_out":
			_alpha = minf(_alpha + delta / fade_duration, 1.0)
			_apply_alpha()
			if _alpha >= 1.0:
				_state = "switching"
				_switch_wait = 0
				last_error = get_tree().change_scene_to_file(_pending_path)
				_pending_path = ""
		"switching":
			# change_scene_to_file is deferred; give the new scene
			# two frames to enter the tree before fading back in.
			# On error this still fades back to the old scene.
			_switch_wait += 1
			if _switch_wait >= 2:
				_state = "fading_in"
		"fading_in":
			_alpha = maxf(_alpha - delta / fade_duration, 0.0)
			_apply_alpha()
			if _alpha <= 0.0:
				_state = "idle"
				_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
				transition_finished.emit()
