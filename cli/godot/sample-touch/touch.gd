extends RefCounted
## Touch-controls core — PROTOTYPE, NOT SHIPPED.
## Pure logic, no autoload, no Input calls: the demo feeds it
## InputEventScreenTouch / InputEventScreenDrag data (index,
## position, time in seconds) and reads back a joystick
## vector, button states and tap/swipe gestures. That keeps
## every rule testable headless without a touchscreen.
##
## Layout (1152x648 design space): joystick claims the first
## touch on the left half in dynamic mode (base where the
## finger lands) or near the fixed base in fixed mode.
## Buttons are circles on the right; a button is held only
## while its owning touch stays inside its radius, so
## sliding off releases and sliding back re-presses.

signal changed(setting: String)
signal button_pressed(name: String)
signal button_released(name: String)
signal gesture(kind: String, direction: String,
		position: Vector2)

const MODES: Array[String] = ["dynamic", "fixed"]
const FIXED_BASE := Vector2(180, 468)
const JOYSTICK_RADIUS := 90.0
const FIXED_CLAIM_RADIUS := 135.0
const LEFT_HALF_X := 576.0
const BUTTONS := {
	"jump": {"center": Vector2(972, 468), "radius": 70.0},
	"dash": {"center": Vector2(842, 538), "radius": 55.0},
	"pause": {"center": Vector2(1072, 80), "radius": 45.0},
}
const TAP_MAX_DISTANCE := 24.0
const TAP_MAX_SECONDS := 0.35
const SWIPE_MIN_DISTANCE := 80.0

var _mode = "dynamic"
var _deadzone_hundredths = 15
var _opacity_percent = 60
var _show_controls = true
# index -> {pos, start_pos, start_time, role}
# role is "joystick", a button name, or "" (tracked only).
var _touches = {}
var _joystick_index = -1
var _joystick_base = FIXED_BASE
var _held = {}  # button name -> owning touch index


func mode() -> String:
	return _mode


func deadzone() -> float:
	return _deadzone_hundredths / 100.0


func opacity_percent() -> int:
	return _opacity_percent


func show_controls() -> bool:
	return _show_controls


func set_mode(value: String) -> int:
	if value not in MODES:
		return ERR_INVALID_PARAMETER
	if value == _mode:
		return OK
	_mode = value
	changed.emit("mode")
	return OK


func cycle_mode() -> String:
	set_mode(MODES[(MODES.find(_mode) + 1) % MODES.size()])
	return _mode


func set_deadzone(value: float) -> int:
	if not is_finite(value):
		return ERR_INVALID_PARAMETER
	var hundredths = int(round(value * 100.0))
	if hundredths < 0 or hundredths > 50:
		return ERR_INVALID_PARAMETER
	if absf(value - hundredths / 100.0) > 0.000000001:
		return ERR_INVALID_PARAMETER
	if hundredths == _deadzone_hundredths:
		return OK
	_deadzone_hundredths = hundredths
	changed.emit("deadzone")
	return OK


func set_opacity_percent(value: int) -> int:
	if value < 20 or value > 100 or value % 10 != 0:
		return ERR_INVALID_PARAMETER
	if value == _opacity_percent:
		return OK
	_opacity_percent = value
	changed.emit("opacity")
	return OK


func set_show_controls(value: bool) -> int:
	if value == _show_controls:
		return OK
	_show_controls = value
	changed.emit("show_controls")
	return OK


func reset_defaults() -> void:
	cancel_all()
	_mode = "dynamic"
	_deadzone_hundredths = 15
	_opacity_percent = 60
	_show_controls = true
	changed.emit("reset")


func active_touch_count() -> int:
	return _touches.size()


func joystick_active() -> bool:
	return _joystick_index >= 0


func joystick_base() -> Vector2:
	if joystick_active():
		return _joystick_base
	return FIXED_BASE


func knob_position() -> Vector2:
	if not joystick_active():
		return FIXED_BASE
	var offset: Vector2 = _touches[_joystick_index]["pos"] \
		- _joystick_base
	if offset.length() > JOYSTICK_RADIUS:
		offset = offset.normalized() * JOYSTICK_RADIUS
	return _joystick_base + offset


## Joystick output: radial deadzone with rescaling, so the
## edge of the deadzone is exactly zero and full deflection
## is exactly magnitude 1. Idle joystick is Vector2.ZERO.
func vector() -> Vector2:
	if not joystick_active():
		return Vector2.ZERO
	var offset: Vector2 = (_touches[_joystick_index]["pos"]
		- _joystick_base) / JOYSTICK_RADIUS
	var magnitude = offset.length()
	if magnitude <= deadzone() or magnitude == 0.0:
		return Vector2.ZERO
	var scaled = minf(
		(magnitude - deadzone()) / (1.0 - deadzone()), 1.0)
	return offset.normalized() * scaled


func is_button_pressed(name: String) -> bool:
	return _held.has(name)


func pressed_buttons() -> Array:
	var names = _held.keys()
	names.sort()
	return names


func button_at(position: Vector2) -> String:
	for name in BUTTONS:
		var spec: Dictionary = BUTTONS[name]
		if position.distance_to(spec["center"]) \
				<= spec["radius"]:
			return name
	return ""


func _claims_joystick(position: Vector2) -> bool:
	if joystick_active():
		return false
	if _mode == "dynamic":
		return position.x < LEFT_HALF_X
	return position.distance_to(FIXED_BASE) \
		<= FIXED_CLAIM_RADIUS


## Register a new touch. Refusals (negative or duplicate
## index, non-finite position/time) change nothing.
func press(index: int, position: Vector2,
		time_seconds: float) -> int:
	if index < 0 or _touches.has(index):
		return ERR_INVALID_PARAMETER
	if not (is_finite(position.x) and is_finite(position.y)
			and is_finite(time_seconds)):
		return ERR_INVALID_PARAMETER
	var role = ""
	if _claims_joystick(position):
		role = "joystick"
		_joystick_index = index
		_joystick_base = position if _mode == "dynamic" \
			else FIXED_BASE
	else:
		role = button_at(position)
		if role != "" and not _held.has(role):
			_held[role] = index
			button_pressed.emit(role)
		elif role != "":
			role = ""  # already owned; tracked only
	_touches[index] = {
		"pos": position, "start_pos": position,
		"start_time": time_seconds, "role": role,
	}
	return OK


## Move a tracked touch. A button touch sliding outside its
## radius releases the button; sliding back inside while no
## other touch owns it re-presses. Joystick touches just move.
func move(index: int, position: Vector2) -> int:
	if not _touches.has(index):
		return ERR_UNAVAILABLE
	if not (is_finite(position.x) and is_finite(position.y)):
		return ERR_INVALID_PARAMETER
	_touches[index]["pos"] = position
	var role: String = _touches[index]["role"]
	if role != "" and role != "joystick":
		var spec: Dictionary = BUTTONS[role]
		var inside: bool = position.distance_to(
			spec["center"]) <= spec["radius"]
		if inside and not _held.has(role):
			_held[role] = index
			button_pressed.emit(role)
		elif not inside and _held.get(role, -1) == index:
			_held.erase(role)
			button_released.emit(role)
	return OK


## End a touch and classify the gesture from its start:
## tap (short, still), swipe (long, dominant-axis direction)
## or drag (everything else). Buttons/joystick release first.
func release(index: int, position: Vector2,
		time_seconds: float) -> int:
	if not _touches.has(index):
		return ERR_UNAVAILABLE
	if not (is_finite(position.x) and is_finite(position.y)
			and is_finite(time_seconds)):
		return ERR_INVALID_PARAMETER
	var touch: Dictionary = _touches[index]
	_touches.erase(index)
	var role: String = touch["role"]
	if role == "joystick":
		_joystick_index = -1
		_joystick_base = FIXED_BASE
	elif role != "" and _held.get(role, -1) == index:
		_held.erase(role)
		button_released.emit(role)
	var delta: Vector2 = position - touch["start_pos"]
	var seconds: float = time_seconds - touch["start_time"]
	var kind = "drag"
	var direction = ""
	if delta.length() <= TAP_MAX_DISTANCE \
			and seconds >= 0.0 \
			and seconds <= TAP_MAX_SECONDS:
		kind = "tap"
	elif delta.length() >= SWIPE_MIN_DISTANCE:
		kind = "swipe"
		if absf(delta.x) >= absf(delta.y):
			direction = "right" if delta.x > 0.0 else "left"
		else:
			direction = "down" if delta.y > 0.0 else "up"
	gesture.emit(kind, direction, position)
	return OK


## Drop every touch without gestures (focus loss, reset).
## Held buttons emit button_released; joystick goes idle.
func cancel_all() -> void:
	var names = pressed_buttons()
	_touches.clear()
	_held.clear()
	_joystick_index = -1
	_joystick_base = FIXED_BASE
	for name in names:
		button_released.emit(name)


func summary() -> String:
	return "mode %s  deadzone %.2f  opacity %d%%  shown %s" \
		% [_mode, deadzone(), _opacity_percent,
			str(_show_controls)]


func save_to(path: String) -> int:
	var cfg = ConfigFile.new()
	cfg.set_value("touch", "mode", _mode)
	cfg.set_value("touch", "deadzone_hundredths",
		_deadzone_hundredths)
	cfg.set_value("touch", "opacity_percent",
		_opacity_percent)
	cfg.set_value("touch", "show_controls", _show_controls)
	return cfg.save(path)


## Whole-file validated load: unknown section/key, wrong
## type or out-of-range value refuses with state untouched;
## missing file is ERR_FILE_NOT_FOUND. Touches not persisted.
func load_from(path: String) -> int:
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	for section in cfg.get_sections():
		if section != "touch":
			return ERR_INVALID_DATA
	var known = ["mode", "deadzone_hundredths",
		"opacity_percent", "show_controls"]
	if cfg.has_section("touch"):
		for key in cfg.get_section_keys("touch"):
			if key not in known:
				return ERR_INVALID_DATA
	var mode_value = cfg.get_value("touch", "mode", "dynamic")
	var hundredths = cfg.get_value(
		"touch", "deadzone_hundredths", 15)
	var opacity = cfg.get_value("touch", "opacity_percent", 60)
	var shown = cfg.get_value("touch", "show_controls", true)
	if typeof(mode_value) != TYPE_STRING \
			or mode_value not in MODES:
		return ERR_INVALID_DATA
	if typeof(hundredths) != TYPE_INT \
			or hundredths < 0 or hundredths > 50:
		return ERR_INVALID_DATA
	if typeof(opacity) != TYPE_INT or opacity < 20 \
			or opacity > 100 or opacity % 10 != 0:
		return ERR_INVALID_DATA
	if typeof(shown) != TYPE_BOOL:
		return ERR_INVALID_DATA
	_mode = mode_value
	_deadzone_hundredths = hundredths
	_opacity_percent = opacity
	_show_controls = shown
	changed.emit("load")
	return OK
