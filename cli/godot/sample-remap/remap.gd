extends Node
## Input remapping autoload. PROTOTYPE — NOT SHIPPED.
##
## One physical key per action. Remap replaces the action's
## events in the live InputMap and persists to
## user://remap.cfg (ConfigFile, section "input",
## action -> physical_keycode int). project.godot is never
## edited; reset_defaults() restores DEFAULTS and saves.
##
## Rules (mirrored by tests/test_sample_remap.py):
## - Unknown action, KEY_NONE, or Escape -> ERR_INVALID_PARAMETER
##   (Escape is reserved as the capture-cancel key, so it can
##   never be bound through this template).
## - Key already bound to a *different* action ->
##   ERR_ALREADY_EXISTS, nothing changes (no silent steal/swap).
## - Same key on the same action -> OK, no-op.
## - Load: missing file -> defaults, OK. Unknown key in file,
##   non-int / non-positive code, Escape in file, or duplicate
##   codes across actions (after merging over defaults) ->
##   ERR_INVALID_DATA and the live InputMap is left unchanged.

const SAVE_PATH := "user://remap.cfg"
const SECTION := "input"
const DEFAULTS := {
	"jump": KEY_SPACE,
	"move_left": KEY_A,
	"move_right": KEY_D,
}

signal bindings_changed


func _ready() -> void:
	var err := load_bindings()
	if err != OK:
		push_warning("remap.cfg invalid (%d); keeping defaults" % err)


func actions() -> Array:
	var names := DEFAULTS.keys()
	names.sort()
	return names


func bound_key(action: String) -> int:
	for ev in InputMap.action_get_events(action):
		if ev is InputEventKey:
			return ev.physical_keycode
	return KEY_NONE


func _apply(action: String, physical_keycode: int) -> void:
	InputMap.action_erase_events(action)
	var ev := InputEventKey.new()
	ev.physical_keycode = physical_keycode
	InputMap.action_add_event(action, ev)


func remap(action: String, physical_keycode: int) -> Error:
	if not DEFAULTS.has(action):
		return ERR_INVALID_PARAMETER
	if physical_keycode == KEY_NONE or physical_keycode == KEY_ESCAPE:
		return ERR_INVALID_PARAMETER
	if bound_key(action) == physical_keycode:
		return OK
	for other in DEFAULTS:
		if other != action and bound_key(other) == physical_keycode:
			return ERR_ALREADY_EXISTS
	_apply(action, physical_keycode)
	bindings_changed.emit()
	return save_bindings()


func reset_defaults() -> Error:
	for action in DEFAULTS:
		_apply(action, DEFAULTS[action])
	bindings_changed.emit()
	return save_bindings()


func save_bindings() -> Error:
	var cfg := ConfigFile.new()
	for action in DEFAULTS:
		cfg.set_value(SECTION, action, bound_key(action))
	return cfg.save(SAVE_PATH)


func load_bindings() -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(SAVE_PATH)
	if err == ERR_FILE_NOT_FOUND:
		return OK  # first run: project.godot defaults stand
	if err != OK:
		return err
	if not cfg.has_section(SECTION):
		return ERR_INVALID_DATA
	# Validate everything before touching the live InputMap.
	var merged := DEFAULTS.duplicate()
	for key in cfg.get_section_keys(SECTION):
		if not DEFAULTS.has(key):
			return ERR_INVALID_DATA
		var value: Variant = cfg.get_value(SECTION, key)
		if typeof(value) != TYPE_INT:
			return ERR_INVALID_DATA
		if value <= 0 or value == KEY_ESCAPE:
			return ERR_INVALID_DATA
		merged[key] = value
	var seen := {}
	for action in merged:
		if seen.has(merged[action]):
			return ERR_INVALID_DATA
		seen[merged[action]] = action
	for action in merged:
		_apply(action, merged[action])
	bindings_changed.emit()
	return OK
