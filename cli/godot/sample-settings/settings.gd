extends Node
## Settings autoload: ConfigFile at user://settings.cfg.
## Keys: audio/volume_db (float, clamped -60..0), audio/muted (bool),
## display/fullscreen (bool). Missing file -> defaults, OK.
## Wrong types / non-finite volume -> ERR_INVALID_DATA, state unchanged.
## PROTOTYPE — NOT SHIPPED.

const SETTINGS_PATH := "user://settings.cfg"
const MIN_VOLUME_DB := -60.0
const MAX_VOLUME_DB := 0.0

var volume_db := 0.0
var muted := false
var fullscreen := false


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
		volume_db = 0.0
		muted = false
		fullscreen = false
		return OK
	if err != OK:
		return err
	var vol: Variant = cfg.get_value("audio", "volume_db", 0.0)
	var mute: Variant = cfg.get_value("audio", "muted", false)
	var full: Variant = cfg.get_value("display", "fullscreen", false)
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
	var mode := DisplayServer.WINDOW_MODE_FULLSCREEN if fullscreen else DisplayServer.WINDOW_MODE_WINDOWED
	DisplayServer.window_set_mode(mode)


func delete_settings() -> Error:
	if not FileAccess.file_exists(SETTINGS_PATH):
		return OK
	return DirAccess.remove_absolute(SETTINGS_PATH)
