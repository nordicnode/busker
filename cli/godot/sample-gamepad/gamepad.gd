extends RefCounted
## Controller-support core — PROTOTYPE, NOT SHIPPED.
## Device registry with active-device fallback, radial stick
## deadzone, look sensitivity / invert-Y, rumble scaling and
## per-family button prompts. Pure logic: the game feeds it
## Input.get_connected_joypads() / get_joy_name() results and
## raw axis values, so everything here is testable headless.
## Every setter validates first: a refused change alters
## nothing and emits nothing. `changed` fires only on a real
## change; same-value setters are silent no-ops.

signal changed(setting: String)
signal active_device_changed(device_id: int)

const FAMILIES: Array[String] = [
	"auto", "xbox", "playstation", "nintendo", "generic"]
const SAVE_SECTION := "gamepad"
const MAX_DEADZONE_HUNDREDTHS := 50
const MIN_SENSITIVITY_TENTHS := 5
const MAX_SENSITIVITY_TENTHS := 30

# Prompt labels per pad family, keyed by game action. Text
# names, not glyphs, so no icon font is required; swap the
# strings for textures in a real game. Generic uses Godot
# JoyButton indices (A=0, B=1, X=2, Start=6, R shoulder=10).
const PROMPTS := {
	"xbox": {
		"jump": "A", "confirm": "A", "cancel": "B",
		"interact": "X", "pause": "Menu", "dash": "RB",
	},
	"playstation": {
		"jump": "Cross", "confirm": "Cross",
		"cancel": "Circle", "interact": "Square",
		"pause": "Options", "dash": "R1",
	},
	"nintendo": {
		"jump": "B", "confirm": "A", "cancel": "B",
		"interact": "Y", "pause": "+", "dash": "R",
	},
	"generic": {
		"jump": "Btn 0", "confirm": "Btn 0",
		"cancel": "Btn 1", "interact": "Btn 2",
		"pause": "Btn 6", "dash": "Btn 10",
	},
}

var _devices = {}  # device id (int) -> name (String)
var _active_id = -1
var _deadzone_hundredths = 20
var _sensitivity_tenths = 10
var _invert_y = false
var _rumble_percent = 100
var _prompt_override = "auto"


func deadzone() -> float:
	return _deadzone_hundredths / 100.0


func sensitivity() -> float:
	return _sensitivity_tenths / 10.0


func invert_y() -> bool:
	return _invert_y


func rumble_percent() -> int:
	return _rumble_percent


func prompt_override() -> String:
	return _prompt_override


func active_device() -> int:
	return _active_id


func device_count() -> int:
	return _devices.size()


func device_name(device_id: int) -> String:
	return _devices.get(device_id, "")


func set_deadzone(value: float) -> Error:
	if not is_finite(value):
		return ERR_INVALID_PARAMETER
	var hundredths = int(round(value * 100.0))
	if hundredths < 0 \
			or hundredths > MAX_DEADZONE_HUNDREDTHS:
		return ERR_INVALID_PARAMETER
	if not is_equal_approx(value, hundredths / 100.0):
		return ERR_INVALID_PARAMETER
	if hundredths == _deadzone_hundredths:
		return OK
	_deadzone_hundredths = hundredths
	changed.emit("deadzone")
	return OK


func adjust_deadzone(steps: int) -> Error:
	var hundredths = clampi(_deadzone_hundredths + steps,
		0, MAX_DEADZONE_HUNDREDTHS)
	if hundredths == _deadzone_hundredths:
		return OK
	_deadzone_hundredths = hundredths
	changed.emit("deadzone")
	return OK


func set_sensitivity(value: float) -> Error:
	if not is_finite(value):
		return ERR_INVALID_PARAMETER
	var tenths = int(round(value * 10.0))
	if tenths < MIN_SENSITIVITY_TENTHS \
			or tenths > MAX_SENSITIVITY_TENTHS:
		return ERR_INVALID_PARAMETER
	if not is_equal_approx(value, tenths / 10.0):
		return ERR_INVALID_PARAMETER
	if tenths == _sensitivity_tenths:
		return OK
	_sensitivity_tenths = tenths
	changed.emit("sensitivity")
	return OK


func set_invert_y(value: bool) -> Error:
	if value == _invert_y:
		return OK
	_invert_y = value
	changed.emit("invert_y")
	return OK


func set_rumble_percent(value: int) -> Error:
	if value < 0 or value > 100 or value % 10 != 0:
		return ERR_INVALID_PARAMETER
	if value == _rumble_percent:
		return OK
	_rumble_percent = value
	changed.emit("rumble")
	return OK


func set_prompt_override(family: String) -> Error:
	if family not in FAMILIES:
		return ERR_INVALID_PARAMETER
	if family == _prompt_override:
		return OK
	_prompt_override = family
	changed.emit("prompt_override")
	return OK


func cycle_prompt_override() -> String:
	var i = FAMILIES.find(_prompt_override)
	set_prompt_override(FAMILIES[(i + 1) % FAMILIES.size()])
	return _prompt_override


func reset_defaults() -> void:
	_deadzone_hundredths = 20
	_sensitivity_tenths = 10
	_invert_y = false
	_rumble_percent = 100
	_prompt_override = "auto"
	changed.emit("reset")


## Register a connected pad. The first pad becomes active.
## Re-registering the same id+name is a silent no-op; a new
## name for a known id updates the stored name.
func register_device(device_id: int, name: String) -> Error:
	if device_id < 0 or name.strip_edges().is_empty():
		return ERR_INVALID_PARAMETER
	if _devices.get(device_id, "") == name:
		return OK
	_devices[device_id] = name
	if _active_id == -1:
		_active_id = device_id
		active_device_changed.emit(_active_id)
	return OK


## Remove a pad. If it was active, the lowest remaining id
## takes over (or none, -1), so prompts never point at a
## disconnected pad.
func unregister_device(device_id: int) -> Error:
	if device_id not in _devices:
		return ERR_INVALID_PARAMETER
	_devices.erase(device_id)
	if device_id == _active_id:
		_active_id = -1
		for id in _devices:
			if _active_id == -1 or id < _active_id:
				_active_id = id
		active_device_changed.emit(_active_id)
	return OK


func set_active_device(device_id: int) -> Error:
	if device_id not in _devices:
		return ERR_INVALID_PARAMETER
	if device_id == _active_id:
		return OK
	_active_id = device_id
	active_device_changed.emit(_active_id)
	return OK


## Last-used pad wins: call when a pad produces real input.
func note_input_from(device_id: int) -> Error:
	return set_active_device(device_id)


## Family from a device name as Input.get_joy_name reports
## it. Unknown names are generic, never guessed further.
func detect_family(name: String) -> String:
	var n = name.to_lower()
	if "xbox" in n or "xinput" in n:
		return "xbox"
	if "dualsense" in n or "dualshock" in n \
			or "playstation" in n or "sony" in n:
		return "playstation"
	if "nintendo" in n or "switch" in n \
			or "pro controller" in n or "joy-con" in n:
		return "nintendo"
	return "generic"


## Family whose prompts should be shown: the override if set,
## else the active pad's detected family, else generic.
func active_family() -> String:
	if _prompt_override != "auto":
		return _prompt_override
	if _active_id == -1:
		return "generic"
	return detect_family(device_name(_active_id))


## Prompt label for an action. Unknown actions return "?"
## so the mistake is visible, never silently blank.
func prompt_for(action: String) -> String:
	var table: Dictionary = PROMPTS[active_family()]
	return table.get(action, "?")


func prompt_actions() -> Array:
	return ["jump", "confirm", "cancel", "interact",
		"pause", "dash"]


## Radial deadzone: inside the zone is exactly zero; outside
## it rescales so full deflection is still magnitude 1.
## Non-finite input is zero, never propagated.
func process_stick(x: float, y: float) -> Vector2:
	if not is_finite(x) or not is_finite(y):
		return Vector2.ZERO
	var v = Vector2(x, y)
	var mag = v.length()
	var dz = deadzone()
	if mag <= dz + 0.000001 or mag == 0.0:
		return Vector2.ZERO
	var scaled = (minf(mag, 1.0) - dz) / (1.0 - dz)
	return v / mag * scaled


## Single-axis deadzone with the same rescaling.
func process_axis(value: float) -> float:
	if not is_finite(value):
		return 0.0
	var dz = deadzone()
	var mag = absf(value)
	if mag <= dz + 0.000001:
		return 0.0
	return signf(value) * (minf(mag, 1.0) - dz) / (1.0 - dz)


## Look vector: stick processing, sensitivity, invert-Y.
func process_look(x: float, y: float) -> Vector2:
	var v = process_stick(x, y) * sensitivity()
	if _invert_y:
		v.y = -v.y
	return v


## Effective rumble strength for a requested 0..1 base:
## clamped, then scaled by the rumble percent (0 = off).
func rumble_strength(base: float) -> float:
	if not is_finite(base) or base <= 0.0:
		return 0.0
	return minf(base, 1.0) * _rumble_percent / 100.0


func summary() -> String:
	return "pad %s  family %s  deadzone %.2f  sens %.1fx  invertY %s  rumble %d%%" % [
		str(_active_id) if _active_id != -1 else "none",
		active_family(),
		deadzone(),
		sensitivity(),
		"on" if _invert_y else "off",
		_rumble_percent,
	]


func save_to(path: String) -> Error:
	var cfg = ConfigFile.new()
	cfg.set_value(SAVE_SECTION, "deadzone_hundredths",
		_deadzone_hundredths)
	cfg.set_value(SAVE_SECTION, "sensitivity_tenths",
		_sensitivity_tenths)
	cfg.set_value(SAVE_SECTION, "invert_y", _invert_y)
	cfg.set_value(SAVE_SECTION, "rumble_percent",
		_rumble_percent)
	cfg.set_value(SAVE_SECTION, "prompt_override",
		_prompt_override)
	return cfg.save(path)


## Whole-file validated: any unknown section/key, wrong type
## or out-of-range value refuses the load untouched.
func load_from(path: String) -> Error:
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err != OK:
		return err
	var known = ["deadzone_hundredths", "sensitivity_tenths",
		"invert_y", "rumble_percent", "prompt_override"]
	for section in cfg.get_sections():
		if section != SAVE_SECTION:
			return ERR_INVALID_DATA
		for key in cfg.get_section_keys(section):
			if key not in known:
				return ERR_INVALID_DATA
	var dz: Variant = cfg.get_value(
		SAVE_SECTION, "deadzone_hundredths", 20)
	var sens: Variant = cfg.get_value(
		SAVE_SECTION, "sensitivity_tenths", 10)
	var invert: Variant = cfg.get_value(
		SAVE_SECTION, "invert_y", false)
	var rumble: Variant = cfg.get_value(
		SAVE_SECTION, "rumble_percent", 100)
	var override: Variant = cfg.get_value(
		SAVE_SECTION, "prompt_override", "auto")
	if typeof(dz) != TYPE_INT or dz < 0 \
			or dz > MAX_DEADZONE_HUNDREDTHS:
		return ERR_INVALID_DATA
	if typeof(sens) != TYPE_INT \
			or sens < MIN_SENSITIVITY_TENTHS \
			or sens > MAX_SENSITIVITY_TENTHS:
		return ERR_INVALID_DATA
	if typeof(invert) != TYPE_BOOL:
		return ERR_INVALID_DATA
	if typeof(rumble) != TYPE_INT or rumble < 0 \
			or rumble > 100 or rumble % 10 != 0:
		return ERR_INVALID_DATA
	if typeof(override) != TYPE_STRING \
			or override not in FAMILIES:
		return ERR_INVALID_DATA
	_deadzone_hundredths = dz
	_sensitivity_tenths = sens
	_invert_y = invert
	_rumble_percent = rumble
	_prompt_override = override
	changed.emit("load")
	return OK
