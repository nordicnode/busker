extends Node
## Committed settings store: ConfigFile at user://menu_settings.cfg.
## Keys: audio/volume_db (float, clamped -60..0), audio/muted (bool),
## display/fullscreen (bool). Missing file -> defaults, OK.
## Wrong types / non-finite volume -> ERR_INVALID_DATA, state unchanged.
## The menu stages edits in its controls; only Apply writes here.
## PROTOTYPE — NOT SHIPPED.

const SETTINGS_PATH := "user://menu_settings.cfg"
const MIN_VOLUME_DB := -60.0
const MAX_VOLUME_DB := 0.0
const DEFAULT_VOLUME_DB := 0.0
const DEFAULT_MUTED := false
const DEFAULT_FULLSCREEN := false

var volume_db := DEFAULT_VOLUME_DB
var muted := DEFAULT_MUTED
var fullscreen := DEFAULT_FULLSCREEN


func reset_defaults() -> void:
	volume_db = DEFAULT_VOLUME_DB
	muted = DEFAULT_MUTED
	fullscreen = DEFAULT_FULLSCREEN


func save_settings() -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("audio", "volume_db", clampf(volume_db, MIN_VOLUME_DB, MAX_VOLUME_DB))
	cfg.set_value("audio", "muted", muted)
	cfg.set_value("display", "fullscreen", fullscreen)
	return cfg.save(SETTINGS_PATH)


func load_settings() -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(SETTINGS_PATH)
	if err == ERR_FILE_NOT_FOUND:
		reset_defaults()
		return OK
	if err != OK:
		return err
	var vol: Variant = cfg.get_value("audio", "volume_db", DEFAULT_VOLUME_DB)
	var mute: Variant = cfg.get_value("audio", "muted", DEFAULT_MUTED)
	var full: Variant = cfg.get_value("display", "fullscreen", DEFAULT_FULLSCREEN)
	if typeof(vol) != TYPE_INT and typeof(vol) != TYPE_FLOAT:
		return ERR_INVALID_DATA
	if typeof(vol) == TYPE_FLOAT and not is_finite(vol):
		return ERR_INVALID_DATA
	if typeof(mute) != TYPE_BOOL or typeof(full) != TYPE_BOOL:
		return ERR_INVALID_DATA
	volume_db = clampf(float(vol), MIN_VOLUME_DB, MAX_VOLUME_DB)
	muted = mute
	fullscreen = full
	return OK


func apply_settings() -> void:
	AudioServer.set_bus_volume_db(0, clampf(volume_db, MIN_VOLUME_DB, MAX_VOLUME_DB))
	AudioServer.set_bus_mute(0, muted)
	var mode: DisplayServer.WindowMode = DisplayServer.WINDOW_MODE_FULLSCREEN if fullscreen else DisplayServer.WINDOW_MODE_WINDOWED
	DisplayServer.window_set_mode(mode)


func delete_settings() -> Error:
	if not FileAccess.file_exists(SETTINGS_PATH):
		return OK
	return DirAccess.remove_absolute(SETTINGS_PATH)
